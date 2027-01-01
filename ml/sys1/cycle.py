"""The cycle: adapters -> generalist -> adapters -> ...

Two phases, one recipe each, in `ml/cycle/hyperparameters.json`, so a run is
what that file says and not what a night's script happened to pass.

  adapters    One LoRA per Leader that has a ranked deck and no adapter yet:
              that Leader's top list against the whole pool, the current
              specialists as the other seats. Gated on whole games, confirmed
              on a fresh seed; only a confirmed gain joins the map.

  generalist  The base model, continued from the last one for the same budget
              every time, with the specialists both seated across the table
              (`--opponent-adapters`) and distilled via an annealed teacher
              kickstart (`--teacher`, `--kick` -> 0) so the trunk absorbs
              specialist gains without drifting early, then plays past them.

  variants    Two-stage meta-weighted tournament over every Leader's deck
              variants using the current base checkpoint; promotes clear
              winners into `packages/decks/src/leaders/defaults.json` and
              refreshes `dist/compact-assets.json` and `ranked-meta-decks.txt`.

State lives in `checkpoints/cycle/`:

    state.json          generation, base checkpoint, adapters {Leader: checkpoint}, history
    base/round-<N>/     the generalist of round N (its own dir, resumable)
    adapters/<Leader>/  that Leader's working dir: adapter/, gates, best-list.txt
    variants/round-<N>/ best-variants JSON/markdown report for round N
    pack/               the exported browser pack and adapter JSONs
    cycle.log, run.log

Every step is skipped when its output exists, so the cycle can be stopped and
restarted at any point.

    python -m sys1.cycle status
    python -m sys1.cycle adapters [LEADER ...]
    python -m sys1.cycle generalist
    python -m sys1.cycle variants [--force]
    python -m sys1.cycle loop --rounds 1

`--dry-run` prints the commands instead of running them.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

try:
    from . import meta
    from .rebase_adapter import rebase_lora, same_architecture
except ImportError:  # run as a script: `python ml/sys1/cycle.py status`
    import meta
    from rebase_adapter import rebase_lora, same_architecture

ML = Path(__file__).resolve().parents[1]
ROOT = ML / "checkpoints" / "cycle"
PY = sys.executable
RECIPES_PATH = ML / "cycle" / "hyperparameters.json"

# The hyperparameters: every key is a `sys1.compact_ppo` flag, checked on load
# against that command's parser. A flag left out runs at compact_ppo's default
# (`cycle.py flags` prints the ones this recipe inherits).
RECIPES = json.loads(RECIPES_PATH.read_text())
ADAPTER = RECIPES["adapter"]
GENERALIST = RECIPES["generalist"]
VARIANTS = RECIPES.get("variants", {})
DEFAULTS_JSON = ML.parent / "packages" / "decks" / "src" / "leaders" / "defaults.json"
GATE_PAIRS = RECIPES["gates"]["gate_pairs"]
CONFIRM_PAIRS = RECIPES["gates"]["confirm_pairs"]
GENERALIST_CONFIRM_GAMES = RECIPES["gates"]["generalist_confirm_games"]
# The adapter queue: the most played Leaders of the meta table
# (`python -m sys1.meta` refreshes it), not every Leader that owns a deck.
TOP_LEADERS = int(RECIPES.get("cycle", {}).get("top_leaders", 20))
COHORT_SIZE = int(RECIPES.get("cycle", {}).get("cohort_size", 10))
PILOT_LISTS = int(RECIPES.get("cycle", {}).get("pilot_lists", 1))
ADAPTER_WAVES = [int(x) for x in RECIPES.get("cycle", {}).get("adapter_waves", [])]
REBASE_DAMPING = float(RECIPES.get("cycle", {}).get("rebase_damping", 0.95))
REBASED_LR = RECIPES.get("cycle", {}).get("rebased_lr")
REBASED_LR_FINAL = RECIPES.get("cycle", {}).get("rebased_lr_final")
ADAPTER_TEACHER_KICK = float(RECIPES.get("cycle", {}).get("adapter_teacher_kick", 0.25))
ADAPTER_TEACHER_HORIZON = float(RECIPES.get("cycle", {}).get("adapter_teacher_horizon", 0.35))
_P = RECIPES["paths"]
META = ML / _P["meta"]
META_STATS = ML / _P["meta_stats"]
PARITY_SAMPLES = ML / _P["parity_samples"]

# Flags the cycle splices itself, so a recipe that names them would be a
# collision rather than a setting.
SPLICED = {
    "init", "out", "leader", "meta-weights", "opponent-adapters",
    "league-seed", "guard-decks", "teacher", "pause-after",
}
VARIANTS_SPLICED = {"meta-weights", "write-defaults", "seed", "out", "report"}


def check_recipes() -> None:
    """Every recipe key is a flag its runner accepts, and none of them is a
    flag the cycle passes itself."""
    try:
        from .best_variants import build_parser as build_variants_parser
        from .compact_ppo import build_parser
    except ImportError:  # run as a script: `python ml/sys1/cycle.py status`
        from best_variants import build_parser as build_variants_parser
        from compact_ppo import build_parser

    known = set().union(*(a.option_strings for a in build_parser()._actions))
    for name, recipe in (("adapter", ADAPTER), ("generalist", GENERALIST)):
        unknown = sorted(f"--{k}" for k in recipe if f"--{k}" not in known)
        if unknown:
            raise SystemExit(f"{RECIPES_PATH}: {name} has flags compact_ppo does not take: {unknown}")
        clash = sorted(k for k in recipe if k in SPLICED)
        if clash:
            raise SystemExit(f"{RECIPES_PATH}: {name} sets flags the cycle passes itself: {clash}")
    if VARIANTS:
        vknown = set().union(*(a.option_strings for a in build_variants_parser()._actions))
        vunknown = sorted(f"--{k}" for k in VARIANTS if f"--{k}" not in vknown)
        if vunknown:
            raise SystemExit(f"{RECIPES_PATH}: variants has flags best_variants does not take: {vunknown}")
        vclash = sorted(k for k in VARIANTS if k in VARIANTS_SPLICED)
        if vclash:
            raise SystemExit(f"{RECIPES_PATH}: variants sets flags the cycle passes itself: {vclash}")
    for key in ("gate_pairs", "confirm_pairs", "generalist_confirm_games"):
        if key not in RECIPES.get("gates", {}):
            raise SystemExit(f"{RECIPES_PATH}: gates.{key} is missing")


check_recipes()


# ----------------------------------------------------------------------- plumbing
def log(message: str) -> None:
    line = f"[{time.strftime('%Y-%m-%dT%H:%M:%S')}] {message}"
    print(line, flush=True)
    ROOT.mkdir(parents=True, exist_ok=True)
    with open(ROOT / "cycle.log", "a") as f:
        f.write(line + "\n")


def run(command: list, dry_run: bool = False) -> None:
    printable = " ".join(str(c) for c in command)
    if dry_run:
        print("DRY RUN " + printable)
        return
    log("$ " + printable)
    ROOT.mkdir(parents=True, exist_ok=True)
    with open(ROOT / "run.log", "a") as f:
        f.write(f"\n[{time.strftime('%Y-%m-%dT%H:%M:%S')}] $ {printable}\n")
        f.flush()
        subprocess.run(command, check=True, stdout=f, stderr=subprocess.STDOUT, cwd=ML)


def py(module: str, *args) -> list:
    return [str(PY), "-u", "-m", module, *[str(a) for a in args]]


def flags(recipe: dict) -> list:
    out: list = []
    for key, value in recipe.items():
        if value is True:
            out.append(f"--{key}")
        elif value is not False and value is not None:
            out += [f"--{key}", str(value)]
    return out


def load_state() -> dict:
    path = ROOT / "state.json"
    if path.exists():
        return json.loads(path.read_text())
    return {"generation": 0, "base": None, "adapters": {}, "history": []}


def save_state(state: dict) -> None:
    ROOT.mkdir(parents=True, exist_ok=True)
    (ROOT / "state.json").write_text(json.dumps(state, indent=1) + "\n")


# -------------------------------------------------------------------------- decks
def meta_decks() -> list:
    return [line.strip() for line in META.read_text().splitlines()
            if line.strip() and not line.startswith("#")]


def leader_of(deck: str) -> str:
    return deck.split("#", 1)[0]


def leaders_with_ranked_deck() -> list:
    seen: list = []
    for deck in meta_decks():
        leader = leader_of(deck)
        if leader and leader not in seen:
            seen.append(leader)
    return seen


def top_list(leader: str) -> str:
    hits = [deck for deck in meta_decks() if leader_of(deck) == leader]
    if not hits:
        raise SystemExit(f"{leader}: no deck in {META.name}")
    return hits[0]


def top_lists(leader: str) -> list:
    return [top_list(leader)]


def adapters_map(state: dict) -> dict:
    return {leader: info["checkpoint"] for leader, info in state["adapters"].items()}


def all_known_specialists(state: dict) -> dict:
    """Every known specialist checkpoint (active + archived prior-architecture),
    with active `state['adapters']` taking precedence. Python PPO/eval loads each
    checkpoint with its own trunk, while browser pack export uses `state['adapters']`."""
    archived = {ldr: info["checkpoint"] for ldr, info in state.get("archived_adapters", {}).items()}
    return {**archived, **adapters_map(state)}


def compatible_adapters_map(state: dict, base: Path) -> dict:
    """Adapters in `state` whose trunk architecture matches `base` (the only
    ones that can ship alongside `base`'s browser pack)."""
    base_cfg = json.loads((base / "config.json").read_text())
    out: dict = {}
    for leader, info in state["adapters"].items():
        ckpt = Path(info["checkpoint"])
        if not (ckpt / "config.json").exists():
            continue
        acfg = json.loads((ckpt / "config.json").read_text())
        if same_architecture(acfg, base_cfg):
            out[leader] = info["checkpoint"]
    return out


def write_map(mapping: dict, path: Path) -> Path:
    path.write_text(json.dumps(mapping, indent=1) + "\n")
    return path


# -------------------------------------------------------------------------- gates
def verdict(found: dict, confirm: dict) -> tuple:
    """A gain must be positive on the gate and on the fresh seed: the seed
    change is what caught adapters the gate liked and the model did not."""
    ok = found["gain"] > 0 and found["weakest_quarter_gain"] >= 0 and confirm["gain"] > 0
    text = (f"gate {found['gain']:+.1%} ± {found['se']:.1%}, weakest quarter "
            f"{found['weakest_quarter_gain']:+.1%}; fresh seed {confirm['gain']:+.1%} ± "
            f"{confirm['se']:.1%} -> {'SHIP' if ok else 'HOLD'}")
    return ok, text


def gate(candidate: Path, baseline: Path, reference: Path, ref_adapters: dict,
         out: Path, pairs: int, seed: str, dry_run: bool, map_name: str = "gate-adapters.json") -> None:
    """Paired whole games: the candidate pilots the Leader's list, the baseline
    the same list, every other seat the reference model (`reference` + `ref_adapters`)."""
    out.parent.mkdir(parents=True, exist_ok=True)
    run(py("sys1.piloting", candidate, "--baseline", baseline, "--reference", reference,
           "--reference-adapters", write_map(ref_adapters, out.parent / map_name),
           "--decks", out.parent / "best-list.txt", "--against-decks", META,
           "--pairs", pairs, "--seed", seed, "--workers", 10, "--out", out), dry_run)


# ------------------------------------------------------------------------ adapters
def adapter_dir(leader: str, state: dict, subdir: str | None = None) -> Path:
    if subdir:
        return ROOT / "adapters" / subdir / leader
    return (ROOT / "adapters" / f"round-{state['generation']}" / leader
            if state["generation"] > 0 else ROOT / "adapters" / leader)


def reached_iteration(out: Path) -> int:
    for name in ("resume", "resume.old"):
        path = out / "adapter" / name / "state.json"
        if path.exists():
            return int(json.loads(path.read_text()).get("iteration", 0))
    return int(ADAPTER.get("iterations", 24)) if (out / "adapter" / "final").exists() else 0


def prepare_adapter_plan(leader: str, state: dict, base: Path, out: Path, dry_run: bool) -> dict:
    """Resolve and persist `--init` and any warm-start flags so wave resumptions
    always pass identical `RESUME_ARGS` to `compact_ppo`.

    Note: `--league-seed` is intentionally NOT passed with the single-Leader
    adapter -- `League` is the fallback pilot for uncovered opponent Leaders,
    where a single-Leader LoRA would play out-of-distribution decks. Instead,
    `leader`'s specialist stays in `rival-adapters.json` so mirror matches face it.
    """
    plan_path = out / "plan.json"
    if plan_path.exists():
        return json.loads(plan_path.read_text())

    init_path = base
    extra_flags: list = []
    rebased = False
    prev_entry = state["adapters"].get(leader) or state.get("archived_adapters", {}).get(leader)
    if prev_entry:
        prev_ckpt = Path(prev_entry["checkpoint"])
        if prev_ckpt.exists():
            rebased_dir = out / "rebased"
            if dry_run:
                old_cfg = json.loads((prev_ckpt / "config.json").read_text())
                base_cfg = json.loads((base / "config.json").read_text())
                old_base_p = Path(old_cfg.get("lora", {}).get("base", old_cfg.get("init", "")))
                if not old_base_p.is_absolute():
                    old_base_p = (ML / old_base_p).resolve()
                old_base_cfg = json.loads((old_base_p / "config.json").read_text()) if old_base_p.exists() else old_cfg
                can_rebase = same_architecture(old_base_cfg, base_cfg)
            else:
                can_rebase = rebase_lora(
                    prev_ckpt, base, rebased_dir,
                    rank=ADAPTER.get("lora"), alpha=ADAPTER.get("lora-alpha"),
                    damping=REBASE_DAMPING,
                )
            if can_rebase:
                init_path = rebased_dir
                rebased = True
                if not dry_run:
                    log(f"{leader}: warm-rebased LoRA residual onto {base.name}")
            elif ADAPTER_TEACHER_KICK > 0 and "kick" not in ADAPTER:
                extra_flags += [
                    "--teacher", f"{leader}={prev_ckpt}",
                    "--kick", str(ADAPTER_TEACHER_KICK),
                    "--kick-final", "0.0",
                    "--kick-horizon", str(ADAPTER_TEACHER_HORIZON),
                ]
    plan = {"init": str(init_path), "extra_flags": extra_flags, "rebased": rebased}
    if not dry_run:
        out.mkdir(parents=True, exist_ok=True)
        plan_path.write_text(json.dumps(plan, indent=1) + "\n")
    return plan


def freeze_wave_snapshot(out: Path, wave_end: int) -> Path:
    """Save an immutable snapshot at `wave-NNNN` so every rival in the next wave
    faces the exact synchronous end-of-wave policy rather than a live mutating dir."""
    dst = out / f"wave-{wave_end:04d}"
    if (dst / "weights.safetensors").exists() and (dst / "config.json").exists():
        return dst
    iter_dir = out / "adapter" / f"iter-{wave_end:04d}"
    src = iter_dir if (iter_dir / "weights.safetensors").exists() else (out / "adapter")
    dst.mkdir(parents=True, exist_ok=True)
    for fname in ("config.json", "weights.safetensors", "card_text_ids.npy", "card_vectors.npy"):
        if (src / fname).exists():
            shutil.copy2(src / fname, dst / fname)
    return dst


def run_adapter_wave(leader: str, state: dict, base: Path, opponents_map: dict,
                     pause_after: int | None, dry_run: bool, subdir: str | None = None) -> None:
    """Advance one Leader's adapter up to `pause_after` (or `iterations` if None)."""
    out = adapter_dir(leader, state, subdir=subdir)
    if not dry_run:
        out.mkdir(parents=True, exist_ok=True)
    best = out / "best-list.txt"
    if not best.exists() and not dry_run:
        best.write_text("\n".join(top_lists(leader)) + "\n")
    if (out / "train.ok").exists():
        return

    total_iters = int(ADAPTER.get("iterations", 24))
    target = pause_after if (pause_after and pause_after < total_iters) else total_iters
    if not dry_run and reached_iteration(out) >= target:
        if pause_after and pause_after < total_iters:
            freeze_wave_snapshot(out, pause_after)
        elif target >= total_iters and (out / "adapter" / "final").exists():
            (out / "train.ok").touch()
        return

    # Keep `leader` in `rival-adapters.json` when available so mirror league games
    # face `leader`'s specialist/previous-wave checkpoint while `League` stays pure `base`.
    opponents = out / "rival-adapters.json" if dry_run else write_map(dict(opponents_map), out / "rival-adapters.json")
    plan = prepare_adapter_plan(leader, state, base, out, dry_run)

    command = py("sys1.compact_ppo", "--init", plan["init"], "--out", out / "adapter",
                 "--leader", leader, "--meta-weights", META_STATS,
                 "--opponent-adapters", opponents)
    command += plan["extra_flags"]
    adapter_recipe = dict(ADAPTER)
    is_rebased = plan.get("rebased", Path(plan["init"]).name == "rebased")
    if is_rebased and REBASED_LR is not None:
        adapter_recipe["lr"] = float(REBASED_LR)
    if is_rebased and REBASED_LR_FINAL is not None:
        adapter_recipe["lr-final"] = float(REBASED_LR_FINAL)
    command += flags(adapter_recipe)
    if pause_after and pause_after < total_iters:
        command += ["--pause-after", str(pause_after)]
    run(command, dry_run)
    if not dry_run:
        if pause_after and pause_after < total_iters:
            freeze_wave_snapshot(out, pause_after)
        elif target >= total_iters and (out / "adapter" / "final").exists():
            (out / "train.ok").touch()


def baseline_for_adapter(leader: str, state: dict, base: Path) -> Path:
    existing = state["adapters"].get(leader)
    same_gen = existing and existing.get("generation") == state["generation"]
    return Path(existing["checkpoint"]) if same_gen else base


def gate_adapter(leader: str, state: dict, base: Path, dry_run: bool,
                 gate_field: dict | None = None, confirm_field: dict | None = None,
                 subdir: str | None = None) -> bool:
    """Gate, confirm on a fresh seed, and accept one trained Leader adapter."""
    out = adapter_dir(leader, state, subdir=subdir)
    if dry_run or not (out / "adapter" / "final").exists():
        return False
    best = out / "best-list.txt"
    baseline = baseline_for_adapter(leader, state, base)
    tag = f"{subdir or ('g' + str(state['generation']))}-{leader}"
    g_map = {k: v for k, v in (gate_field if gate_field is not None else compatible_adapters_map(state, base)).items()
             if k != leader}
    c_map = {k: v for k, v in (confirm_field if confirm_field is not None else g_map).items()
             if k != leader}
    found, confirm = out / "games-final.json", out / "games-confirm.json"
    if not found.exists():
        gate(out / "adapter" / "final", baseline, base, g_map, found, GATE_PAIRS, f"cycle-gate-{tag}", False,
             map_name="gate-adapters.json")
    if not confirm.exists():
        gate(out / "adapter" / "final", baseline, base, c_map, confirm, CONFIRM_PAIRS, f"cycle-confirm-{tag}", False,
             map_name="confirm-adapters.json")
    ok, text = verdict(json.loads(found.read_text()), json.loads(confirm.read_text()))
    log(f"{leader}: {text}")
    if ok:
        piloted = [line.strip() for line in best.read_text().splitlines() if line.strip()]
        state["adapters"][leader] = {"checkpoint": str((out / "adapter" / "final").resolve()),
                                     "deck": piloted[0], "decks": piloted, "generation": state["generation"]}
        save_state(state)
        (out / "ship.ok").touch()
    return ok


def train_adapter(leader: str, state: dict, dry_run: bool) -> bool:
    """Train, gate and -- only when confirmed -- accept one Leader's adapter."""
    base = Path(state["base"]) if state["base"] else None
    if base is None or not base.exists():
        raise SystemExit("cycle: no base yet -- run `generalist` first")
    run_adapter_wave(leader, state, base, adapters_map(state), None, dry_run)
    return gate_adapter(leader, state, base, dry_run)


def adapter_candidates(state: dict, wanted: list) -> list:
    """The Leaders to cover for the current base generation, most played first:
    the meta table's top `TOP_LEADERS`, limited to the ones the engine has a
    ranked deck for and that do not yet have an adapter at `state['generation']`."""
    if wanted:
        return wanted
    have = leaders_with_ranked_deck()
    queue = [leader for leader in meta.top_leaders(TOP_LEADERS) if leader in have]
    return [
        leader for leader in queue
        if state["adapters"].get(leader, {}).get("generation") != state["generation"]
    ]


# ---------------------------------------------------------------------- generalist
def next_generalist_round(state: dict) -> int:
    past_rounds = [
        int(entry.get("round", entry.get("generation", 0)))
        for entry in state.get("history", [])
        if entry.get("kind") == "generalist"
    ]
    return max([state["generation"], *past_rounds]) + 1


def train_generalist(
    state: dict,
    dry_run: bool,
    init_override: str | None = None,
) -> bool:
    """Continue the base for one more round, facing the specialists."""
    prev_base = Path(state["base"]) if state["base"] else None
    if prev_base is None or not prev_base.exists():
        raise SystemExit("cycle: no base to continue from")
    init = Path(init_override).resolve() if init_override else prev_base
    if not init.exists():
        raise SystemExit(f"cycle: --init checkpoint does not exist: {init}")
    round_num = next_generalist_round(state)
    out = ROOT / "base" / f"round-{round_num}"
    if not dry_run:
        out.mkdir(parents=True, exist_ok=True)

    specialists = all_known_specialists(state)
    opponents_file = out / "opponent-adapters.json" if dry_run else write_map(specialists, out / "opponent-adapters.json")
    if not (out / "train.ok").exists():
        command = py("sys1.compact_ppo", "--init", init, "--out", out,
                     "--league-seed", prev_base, "--meta-weights", META_STATS,
                     "--opponent-adapters", opponents_file,
                     "--guard-decks", META)
        if specialists:
            command += ["--teacher", *[f"{ldr}={ckpt}" for ldr, ckpt in sorted(specialists.items())]]
        command += flags(GENERALIST)
        run(command, dry_run)
        if not dry_run:
            (out / "train.ok").touch()
    if dry_run:
        return True

    final = out / "final"
    confirm = out / "confirm-vs-prev.json"
    if not confirm.exists():
        run(py("sys1.evaluate", final, "--against", prev_base, "--games", GENERALIST_CONFIRM_GAMES,
               "--workers", 10, "--seed", f"cycle-v{round_num}", "--only-decks", META,
               "--both-decks",
               "--out", confirm))
    piloting_confirm = out / "piloting-vs-prev.json"
    if not piloting_confirm.exists():
        pairs = max(20, GENERALIST_CONFIRM_GAMES // (2 * max(len(meta_decks()), 1)))
        run(py("sys1.piloting", final, "--baseline", prev_base, "--reference", prev_base,
               "--reference-adapters", opponents_file,
               "--decks", META, "--against-decks", META, "--against-weights", META_STATS,
               "--pairs", pairs, "--seed", f"cycle-pilot-v{round_num}",
               "--workers", 10, "--out", piloting_confirm))
    result = json.loads(confirm.read_text())
    pilot_res = json.loads(piloting_confirm.read_text())
    win_rate = float(result["win_rate"])
    ci95 = float(result["ci95"])
    p_gain = float(pilot_res["gain"])
    p_se = float(pilot_res["se"])
    # Promote when either base-vs-base meta H2H clears CI, or paired piloting
    # against the shipped specialist field clears CI without losing base H2H.
    promoted = (win_rate - ci95 > 0.5) or (p_gain - 1.96 * p_se > 0.0 and win_rate + ci95 >= 0.5 and win_rate >= 0.5)
    log(f"generalist round {round_num}: h2h {win_rate:.4f} ± {ci95:.4f}, "
        f"piloting vs specialists {p_gain:+.2%} ± {1.96 * p_se:.2%} -> {'PROMOTE' if promoted else 'HOLD'}")
    state["history"].append({"kind": "generalist", "round": round_num,
                             "checkpoint": str(final.resolve()),
                             "win_rate": win_rate, "ci95": ci95,
                             "piloting_gain": p_gain, "piloting_se": p_se,
                             "promoted": promoted})
    if promoted:
        state["generation"], state["base"] = round_num, str(final.resolve())
        save_state(state)
        export_base(state, dry_run)
    else:
        save_state(state)
    return promoted


def pack_dir(state: dict) -> Path:
    return ROOT / "pack" / f"round-{state['generation']}" if state["generation"] > 0 else ROOT / "pack"


def export_base(state: dict, dry_run: bool) -> None:
    """The browser pack of the current base, for the adapters to export over."""
    pdir = pack_dir(state)
    pack = pdir / f"scorer-model-round-{state['generation']}.json"
    parity = pdir / "base-parity.json"
    pdir.mkdir(parents=True, exist_ok=True)
    if not pack.exists():
        run(py("sys1.export_compact", state["base"], pack,
               "--samples", PARITY_SAMPLES, "--parity", parity,
               "--standings-games", 0), dry_run)
        run(["pnpm", "--dir", str(ML.parent), "exec", "tsx",
             str(ML / "bridge" / "parity-compact.ts"), str(pack), str(parity)], dry_run)
    state["pack"] = str(pack)
    save_state(state)


def export_adapter(leader: str, state: dict, dry_run: bool, overwrite: bool = False) -> None:
    info = state["adapters"][leader]
    out = Path(info["checkpoint"]).parents[1]
    pdir = pack_dir(state)
    target = pdir / f"scorer-adapter-{leader}.json"
    parity = out / "adapter-parity.json"
    pdir.mkdir(parents=True, exist_ok=True)
    if (target.exists() and not overwrite) or not state.get("pack"):
        return
    first_deck = str(info["deck"]).splitlines()[0].strip()
    run(py("sys1.export_adapter", info["checkpoint"], target,
           "--deck", first_deck, "--base", state["pack"],
           "--samples", PARITY_SAMPLES, "--parity", parity), dry_run)
    run(["pnpm", "--dir", str(ML.parent), "exec", "tsx",
         str(ML / "bridge" / "parity-compact.ts"), str(state["pack"]), str(parity), str(target)], dry_run)


# ----------------------------------------------------------------------- commands
def cmd_status(_: argparse.Namespace) -> None:
    state = load_state()
    gen = state["generation"]
    print(f"generation {gen}  base {state['base']}")
    for leader, info in sorted(state["adapters"].items()):
        agen = info.get("generation", 0)
        print(f"  {leader}  [gen {agen}]  {info['checkpoint']}")
    queue = adapter_candidates(state, [])
    print(f"adapter queue for gen {gen} ({len(queue)}, top {TOP_LEADERS} not yet on gen {gen}): "
          f"{' '.join(queue)}")
    rest = [leader for leader in leaders_with_ranked_deck()
            if state["adapters"].get(leader, {}).get("generation") != gen and leader not in queue]
    print(f"off-queue ({len(rest)}): {' '.join(rest)}")



def cmd_flags(_: argparse.Namespace) -> None:
    """The recipe as `compact_ppo` will read it: every flag with its value,
    including the ones this file leaves out (they run at compact_ppo's
    default). `--flag` means a boolean set by the recipe, `(default ...)` a
    flag the recipe inherits."""
    from .compact_ppo import build_parser

    actions = {s.lstrip("-"): a for a in build_parser()._actions for s in a.option_strings}
    # Flags that only do something alongside another flag the recipe never sets.
    inert = {"kick": "--teacher", "kick-final": "--teacher", "kick-horizon": "--teacher"}
    for name, recipe in (("adapter", ADAPTER), ("generalist", GENERALIST)):
        print(f"[{name}]")
        for key in sorted(actions):
            action = actions[key]
            if key in recipe:
                value = recipe[key]
                shown = "" if value is True else f" {value}"
                print(f"  --{key}{shown}")
            elif key in SPLICED:
                print(f"  --{key}  (from the state)")
            elif key in inert:
                print(f"  --{key}  (unused: needs {inert[key]})")
            elif action.option_strings[0].startswith("--") and action.default is not None and action.default is not False:
                print(f"  --{key} {action.default}  (default)")
        print()
    if VARIANTS:
        from .best_variants import build_parser as build_variants_parser

        vactions = {s.lstrip("-"): a for a in build_variants_parser()._actions for s in a.option_strings}
        print("[variants]")
        for key in sorted(vactions):
            action = vactions[key]
            if key in VARIANTS:
                value = VARIANTS[key]
                shown = "" if value is True else f" {value}"
                print(f"  --{key}{shown}")
            elif key in VARIANTS_SPLICED:
                print(f"  --{key}  (from the state)")
            elif action.option_strings[0].startswith("--") and action.default is not None and action.default is not False:
                print(f"  --{key} {action.default}  (default)")
        print()


def run_adapter_cohort(cohort: list, state: dict, base: Path, dry_run: bool,
                       subdir: str | None = None) -> None:
    """Co-evolve one cohort of Leaders across `ADAPTER_WAVES`, then gate, confirm,
    and export every winner in order-independent two-stage fashion."""
    total_iters = int(ADAPTER.get("iterations", 24))
    waves = (sorted({w for w in ADAPTER_WAVES if 0 < w < total_iters} | {total_iters})
             if (len(cohort) > 1 and ADAPTER_WAVES) else [total_iters])
    failed: set[str] = set()
    for wave_idx, wave_end in enumerate(waves, 1):
        opponents_map = all_known_specialists(state)
        if wave_idx >= 2:
            prev_end = waves[wave_idx - 2]
            gen_dir = adapter_dir(cohort[0], state, subdir=subdir).parent
            cand_dirs = sorted(gen_dir.iterdir()) if gen_dir.exists() else []
            for d in cand_dirs:
                if not d.is_dir():
                    continue
                for w in reversed(waves[: wave_idx - 1]):
                    if w <= prev_end:
                        snap = d / f"wave-{w:04d}"
                        if (snap / "weights.safetensors").exists() and (snap / "config.json").exists():
                            opponents_map[d.name] = str(snap.resolve())
                            break
        if len(waves) > 1 and not dry_run:
            log(f"adapter wave {wave_idx}/{len(waves)} (to iter {wave_end}/{total_iters}) across {len(cohort)} Leaders: {' '.join(cohort)}")
        for leader in cohort:
            if leader in failed:
                continue
            if not dry_run:
                log(f"adapter {leader} [wave {wave_idx}/{len(waves)} -> iter {wave_end}]")
            try:
                run_adapter_wave(leader, state, base, opponents_map,
                                 wave_end if wave_end < total_iters else None, dry_run,
                                 subdir=subdir)
            except subprocess.CalledProcessError as error:
                log(f"{leader}: FAILED ({error})")
                failed.add(leader)

    if dry_run:
        return

    ready = [leader for leader in cohort
             if leader not in failed and (adapter_dir(leader, state, subdir=subdir) / "adapter" / "final").exists()]
    if len(ready) <= 1:
        for leader in ready:
            try:
                if gate_adapter(leader, state, base, False, subdir=subdir):
                    export_adapter(leader, state, False, overwrite=True)
            except subprocess.CalledProcessError as error:
                log(f"{leader}: GATE FAILED ({error})")
        return

    # Order-independent two-stage gating for the co-evolved cohort:
    # Stage 1 (500 pairs): every candidate is scored against a symmetric cohort
    # field (compatible existing specialists + all Wave-3 `final` rivals).
    compat = compatible_adapters_map(state, base)
    cohort_field = {
        **compat,
        **{c: str((adapter_dir(c, state, subdir=subdir) / "adapter" / "final").resolve()) for c in ready},
    }
    provisional: list[str] = []
    for leader in ready:
        out = adapter_dir(leader, state, subdir=subdir)
        found = out / "games-final.json"
        tag = f"{subdir or ('g' + str(state['generation']))}-{leader}"
        try:
            if not found.exists():
                g_map = {k: v for k, v in cohort_field.items() if k != leader}
                gate(out / "adapter" / "final", baseline_for_adapter(leader, state, base),
                     base, g_map, found, GATE_PAIRS, f"cycle-gate-{tag}", False,
                     map_name="gate-adapters.json")
            res = json.loads(found.read_text())
            if res["gain"] > 0 and res["weakest_quarter_gain"] >= 0:
                provisional.append(leader)
            else:
                log(f"{leader}: gate {res['gain']:+.1%} ± {res['se']:.1%}, "
                    f"weakest quarter {res['weakest_quarter_gain']:+.1%} -> HOLD (stage 1)")
        except subprocess.CalledProcessError as error:
            log(f"{leader}: STAGE-1 GATE FAILED ({error})")

    # Stage 2 (1,000 pairs fresh seed): confirm against the exact compatible
    # bundle (`base` + Stage-1 passing adapters) that will ship together.
    confirm_field = {
        **compat,
        **{c: str((adapter_dir(c, state, subdir=subdir) / "adapter" / "final").resolve()) for c in provisional},
    }
    for leader in provisional:
        try:
            if gate_adapter(leader, state, base, False, gate_field=cohort_field, confirm_field=confirm_field, subdir=subdir):
                export_adapter(leader, state, False, overwrite=True)
        except subprocess.CalledProcessError as error:
            log(f"{leader}: STAGE-2 CONFIRM FAILED ({error})")


def cmd_adapters(args: argparse.Namespace) -> None:
    state = load_state()
    base = Path(state["base"]) if state["base"] else None
    if base is None or not base.exists():
        raise SystemExit("cycle: no base yet -- run `generalist` first")
    candidates = adapter_candidates(state, args.leaders)
    if not candidates:
        log(f"adapters: all top-{TOP_LEADERS} Leaders already covered at gen {state['generation']}")
        return

    subdir = getattr(args, "subdir", None)
    size = COHORT_SIZE if (COHORT_SIZE > 0 and not args.leaders) else len(candidates)
    cohorts = [candidates[i : i + size] for i in range(0, len(candidates), size)]
    for idx, cohort in enumerate(cohorts, 1):
        if len(cohorts) > 1 and not args.dry_run:
            log(f"adapter cohort {idx}/{len(cohorts)} ({len(cohort)} Leaders): {' '.join(cohort)}")
        run_adapter_cohort(cohort, state, base, args.dry_run, subdir=subdir)

    if args.dry_run:
        return

    # Archive any leftover prior-architecture adapters that cannot load over `base`
    # once all cohorts have finished using them for warm teacher distillation.
    stale = [ldr for ldr in list(state["adapters"]) if ldr not in compatible_adapters_map(state, base)]
    if stale:
        archived = state.setdefault("archived_adapters", {})
        for ldr in stale:
            archived[ldr] = state["adapters"].pop(ldr)
        save_state(state)
        log(f"archived {len(stale)} prior-architecture adapters unable to load over {base.name}: {stale}")


def cmd_generalist(args: argparse.Namespace) -> bool:
    state = load_state()
    if not args.dry_run:
        log(f"generalist round {next_generalist_round(state)}")
    return train_generalist(
        state,
        args.dry_run,
        init_override=getattr(args, "init", None),
    )


def _meta_needs_refresh() -> bool:
    if not META.exists():
        return True
    return any("#" not in deck for deck in meta_decks())


def refresh_assets_and_meta(dry_run: bool) -> None:
    """Rebuild `dist/compact-assets.json` and rewrite `ranked-meta-decks.txt`
    so the engine bundle and meta list reflect the updated `defaults.json`."""
    run(["pnpm", "--dir", str(ML.parent), "exec", "tsx", "tools/export-compact-assets.ts"], dry_run)
    if dry_run:
        print(f"DRY RUN meta.write_deck_list({META}, top={TOP_LEADERS})")
    else:
        count = meta.write_deck_list(META, top=TOP_LEADERS)
        log(f"refreshed {META.name}: {count} decks (top {TOP_LEADERS} first)")


def select_best_variants(state: dict, dry_run: bool, force: bool = False) -> dict:
    """Run the 2-stage meta-weighted variant tournament on `state['base']`."""
    base = Path(state["base"]) if state["base"] else None
    if base is None or not base.exists():
        raise SystemExit("cycle: no base yet -- run `generalist` first")
    gen = state["generation"]
    out = ROOT / "variants" / f"round-{gen}"
    marker = out / "variants.ok"
    if marker.exists() and not force:
        log(f"variants: round {gen} already complete ({marker}); skipping")
        return {}
    if not dry_run:
        out.mkdir(parents=True, exist_ok=True)
    before = json.loads(DEFAULTS_JSON.read_text()) if DEFAULTS_JSON.exists() else {}
    command = py(
        "sys1.best_variants", base,
        "--meta-weights", META_STATS,
        "--write-defaults", DEFAULTS_JSON,
        "--seed", f"cycle-variants-v{gen}",
        "--out", out / "best-variants.json",
        "--report", out / "best-variants.md",
    ) + flags(VARIANTS)
    run(command, dry_run)
    if dry_run:
        refresh_assets_and_meta(dry_run=True)
        return {}
    after = json.loads(DEFAULTS_JSON.read_text()) if DEFAULTS_JSON.exists() else {}
    changed = {k: [before.get(k), v] for k, v in after.items() if before.get(k) != v}
    if changed or _meta_needs_refresh():
        refresh_assets_and_meta(dry_run=False)
    state["history"].append({
        "kind": "variants",
        "generation": gen,
        "checkpoint": str(base.resolve()),
        "changed": changed,
        "report": str((out / "best-variants.md").resolve()),
    })
    save_state(state)
    marker.touch()
    if changed:
        summary = ", ".join(f"{k}: #{old}->#{new}" for k, (old, new) in sorted(changed.items()))
        log(f"variants round {gen}: promoted {len(changed)} Leaders ({summary})")
    else:
        log(f"variants round {gen}: no changes to {DEFAULTS_JSON.name}")
    return changed


def cmd_variants(args: argparse.Namespace) -> dict:
    state = load_state()
    return select_best_variants(state, args.dry_run, force=getattr(args, "force", False))


def cmd_loop(args: argparse.Namespace) -> None:
    skip_variants = getattr(args, "skip_variants", False)
    for _ in range(args.rounds):
        if getattr(args, "generalist_first", False):
            promoted = cmd_generalist(argparse.Namespace(dry_run=args.dry_run))
            if not promoted:
                log("generalist held; stopping loop before adapter wave")
                break
            if not skip_variants:
                cmd_variants(argparse.Namespace(dry_run=args.dry_run, force=False))
            cmd_adapters(argparse.Namespace(leaders=None, dry_run=args.dry_run))
            if args.dry_run:
                break
        else:
            cmd_adapters(argparse.Namespace(leaders=None, dry_run=args.dry_run))
            if args.dry_run:
                break
            if not cmd_generalist(argparse.Namespace(dry_run=args.dry_run)):
                log("generalist held; stopping loop")
                break
            if not skip_variants:
                cmd_variants(argparse.Namespace(dry_run=args.dry_run, force=False))


def main() -> None:
    parser = argparse.ArgumentParser(description="the cycle: adapters <-> generalist")
    sub = parser.add_subparsers(dest="command", required=True)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--dry-run", action="store_true", help="print the commands, do not run them")
    sub.add_parser("status", parents=[common])
    sub.add_parser("flags", parents=[common])
    adapters = sub.add_parser("adapters", parents=[common])
    adapters.add_argument("--subdir", default=None,
                          help="optional subdirectory under checkpoints/cycle/adapters/ (e.g. round-6b) for clean retries/refreshes")
    adapters.add_argument("leaders", nargs="*",
                          help="Leaders to train (default: every Leader with a ranked deck and no adapter)")
    generalist = sub.add_parser("generalist", parents=[common])
    generalist.add_argument("--init", default=None,
                            help="override starting base checkpoint (state.base remains the league seed and gate baseline)")
    variants = sub.add_parser("variants", parents=[common])
    variants.add_argument("--force", action="store_true",
                          help="re-run variant selection even if this generation's marker exists")
    loop = sub.add_parser("loop", parents=[common])
    loop.add_argument("--rounds", type=int, default=1)
    loop.add_argument("--generalist-first", action="store_true",
                      help="run generalist before adapters in each round (e.g. after growing the base trunk)")
    loop.add_argument("--skip-variants", action="store_true",
                      help="skip the best-variant tournament after generalist promotion")
    args = parser.parse_args()
    {"status": cmd_status, "flags": cmd_flags, "adapters": cmd_adapters,
     "generalist": cmd_generalist, "variants": cmd_variants, "loop": cmd_loop}[args.command](args)


if __name__ == "__main__":
    main()
