"""Evaluate any PyTorch CompactPolicy checkpoint directly on `eval-states/*.json`.

Zero contact with training: loads each state, rolls out the active turn greedily
with `prunedActions` enabled, and reports whether the puzzle seat found lethal
(or its turn objective) plus the exact decision trace.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
from pathlib import Path

import numpy as np

from .compact import CompactPolicy

REPO = Path(__file__).resolve().parents[2]


def _load_policy(ckpt: Path, device: str | None = None) -> CompactPolicy:
    return CompactPolicy(ckpt, device=device, compile=False)


def evaluate_states(
    p1_ckpt: Path,
    p2_ckpt: Path | None,
    state_files: list[Path],
    cards_json: Path | None = None,
    device: str | None = None,
    verbose: bool = True,
) -> list[dict]:
    p1_pol = _load_policy(p1_ckpt, device=device)
    p2_pol = _load_policy(p2_ckpt, device=device) if p2_ckpt else p1_pol

    env = dict(os.environ)
    env["SYS1_CARDS"] = str(cards_json or (REPO / "ml/data/cards.json"))
    env_vocab = tuple(sorted(json.loads(Path(env["SYS1_CARDS"]).read_text())))
    proc = subprocess.Popen(
        ["npx", "tsx", str(REPO / "ml/bridge/eval-state-step.ts")],
        cwd=str(REPO),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        env=env,
    )
    assert proc.stdin and proc.stdout

    def rpc(payload: dict) -> dict:
        proc.stdin.write(json.dumps(payload) + "\n")
        proc.stdin.flush()
        line = proc.stdout.readline()
        if not line:
            raise RuntimeError("eval-state-step worker exited unexpectedly")
        return json.loads(line)

    results = []
    try:
        for sf in state_files:
            meta = json.loads(sf.read_text())
            focus_seat = meta.get("seat", "p1")
            reply = rpc({"cmd": "load", "path": str(sf)})
            trace = []
            steps = 0
            while not reply["done"] and steps < 40:
                seat = reply["seat"]
                pol = p1_pol if seat == focus_seat else p2_pol
                probs_list, values = pol.score([{"compact": {**reply["compact"], "card_vocab": env_vocab}}])
                probs = np.asarray(probs_list[0], dtype=np.float64)
                val = float(values[0])
                best_idx = int(np.argmax(probs))
                chosen_id = reply["offered"][best_idx]
                ranked = sorted(
                    zip(reply["offered"], probs.tolist()), key=lambda x: -x[1]
                )
                trace.append({
                    "step": steps,
                    "seat": seat,
                    "wp": round((val + 1.0) / 2.0, 4),
                    "chosen": chosen_id,
                    "p": round(float(probs[best_idx]), 4),
                    "top3": [(aid, round(p, 4)) for aid, p in ranked[:3]],
                })
                reply = rpc({"cmd": "step", "actionId": chosen_id})
                steps += 1
            solved = reply.get("winner") == focus_seat
            res = {
                "id": meta.get("id", sf.stem),
                "file": str(sf),
                "solved": solved,
                "winner": reply.get("winner"),
                "endTurn": reply.get("turn"),
                "p2Life": reply.get("p2Life"),
                "p2Hand": reply.get("p2Hand"),
                "steps": len(trace),
                "trace": trace,
            }
            results.append(res)
            if verbose:
                status = (
                    "PASS (LETHAL)"
                    if solved
                    else f"FAIL (winner={res['winner']}, p2Life={res['p2Life']}, p2Hand={res['p2Hand']})"
                )
                print(f"[{res['id']}] {status} in {res['steps']} steps")
                for t in trace:
                    alts = ", ".join(f"{a}({p*100:.1f}%)" for a, p in t["top3"])
                    print(
                        f"  {t['step']:2d} ({t['seat']}) wp={t['wp']*100:5.1f}% -> {t['chosen']} ({t['p']*100:5.1f}%) | [{alts}]"
                    )
    finally:
        proc.terminate()
    return results


def evaluate_states_rust_mcts(
    p1_ckpt: Path,
    p2_ckpt: Path | None,
    state_files: list[Path],
    simulations: int = 32,
    determinizations: int = 4,
    device: str | None = None,
    verbose: bool = True,
) -> list[dict]:
    from .rust_env import RustVectorEnv
    from .turn_search import option_signature, search_turn_batch

    p1_pol = _load_policy(p1_ckpt, device=device)
    base_ckpt = p1_pol.config.get("lora", {}).get("base")
    opp_pol = _load_policy(Path(base_ckpt), device=device) if base_ckpt and Path(base_ckpt).exists() else p1_pol
    actual_p2 = _load_policy(p2_ckpt, device=device) if p2_ckpt else opp_pol
    env = RustVectorEnv(workers=4)
    results = []
    try:
        for sf in state_files:
            meta = json.loads(sf.read_text())
            focus_seat = meta.get("seat", "p1")
            cur = env.load_states([{"id": 0, "state": meta["state"]}])[0]
            seen_turn = int(cur["turn"])
            pv_queue: list[bytes] = []
            trace = []
            steps = 0
            while not cur["done"] and steps < 50:
                cur_turn = int(cur["turn"])
                seat = cur["seat"]
                if seat == focus_seat:
                    if cur_turn > seen_turn:
                        seen_turn = cur_turn
                elif cur_turn > seen_turn:
                    break
                k = len(cur["compact"]["options"])
                if seat == focus_seat:
                    if k <= 1:
                        best_idx, val, prob, src = 0, 0.0, 1.0, "forced"
                    else:
                        pv_hit = None
                        if pv_queue:
                            sig = pv_queue.pop(0)
                            for cand_i in range(k):
                                if option_signature(cur["compact"], cand_i) == sig:
                                    pv_hit = cand_i
                                    break
                            if pv_hit is None:
                                pv_queue.clear()
                        if pv_hit is not None:
                            _, vals = p1_pol.score([cur])
                            best_idx = pv_hit
                            val = float(vals[0])
                            prob = 1.0
                            src = "PV"
                        else:
                            sr = search_turn_batch(
                                env,
                                p1_pol,
                                [cur],
                                opponent_for=lambda sid, st: (
                                    opp_pol if st != focus_seat else p1_pol
                                ),
                                determinizations=determinizations,
                                simulations=simulations,
                                wave_size=max(8, simulations // 2),
                                seed_prefix=f"eval-{sf.stem}-s{steps}",
                            )[0]
                            best_idx = int(sr["action"])
                            val = float(sr["root_value"])
                            prob = float(sr["pi_target"][best_idx])
                            pv_queue = list(sr.get("pv_sigs", ()))
                            src = f"MCTS(qg={float(sr.get('q_gain', 0.0)):+.2f})"
                else:
                    probs_list, values = actual_p2.score([cur])
                    probs = np.asarray(probs_list[0], dtype=np.float64)
                    best_idx = int(np.argmax(probs))
                    val = float(values[0])
                    prob = float(probs[best_idx])
                    src = "opp"
                row = cur["compact"]["options"][best_idx]
                trace.append({
                    "step": steps,
                    "turn": cur_turn,
                    "seat": seat,
                    "src": src,
                    "wp": round((val + 1.0) / 2.0, 4),
                    "chosen": f"idx={best_idx}(kind={int(row[0])},p1={int(row[2])})",
                    "p": round(prob, 4),
                })
                cur = env.step({0: best_idx})[0]
                steps += 1
            solved = cur.get("winner") == focus_seat
            res = {
                "id": meta.get("id", sf.stem),
                "file": str(sf),
                "solved": solved,
                "winner": cur.get("winner"),
                "endTurn": cur.get("turn"),
                "steps": len(trace),
                "trace": trace,
            }
            results.append(res)
            if verbose:
                status = "PASS (LETHAL)" if solved else f"FAIL (winner={res['winner']}, endTurn={res['endTurn']})"
                print(
                    f"[{res['id']}] (Turn-End MCTS sims={simulations}, dets={determinizations}) {status} in {res['steps']} steps"
                )
                for t in trace:
                    print(
                        f"  {t['step']:2d} t={t['turn']} ({t['seat']}) {t['src']:15s} wp={t['wp']*100:5.1f}% -> {t['chosen']} ({t['p']*100:5.1f}%)"
                    )
    finally:
        env.close()
    return results


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("checkpoint", help="focus seat (p1) PyTorch checkpoint dir")
    parser.add_argument("--opponent", help="opponent seat (p2) PyTorch checkpoint dir")
    parser.add_argument("--states", nargs="+", default=["/Users/davidd/Desktop/open-optcg/eval-states"])
    parser.add_argument("--device", default=None, help="torch device: cuda, mps, or cpu (default: auto)")
    parser.add_argument(
        "--turn-search-sims",
        type=int,
        default=0,
        help=">0: evaluate with Rust Determinized Turn-End MCTS",
    )
    parser.add_argument("--turn-search-dets", type=int, default=4)
    parser.add_argument("--quiet", action="store_true")
    parser.add_argument("--out")
    args = parser.parse_args()

    files: list[Path] = []
    for s in args.states:
        p = Path(s)
        if p.is_dir():
            files.extend(sorted(p.glob("*.json")))
        elif p.exists():
            files.append(p)
    if not files:
        raise SystemExit(f"no eval-state json files found in {args.states}")

    if args.turn_search_sims > 0:
        res = evaluate_states_rust_mcts(
            Path(args.checkpoint),
            Path(args.opponent) if args.opponent else None,
            files,
            simulations=args.turn_search_sims,
            determinizations=args.turn_search_dets,
            device=args.device,
            verbose=not args.quiet,
        )
    else:
        res = evaluate_states(
            Path(args.checkpoint),
            Path(args.opponent) if args.opponent else None,
            files,
            device=args.device,
            verbose=not args.quiet,
        )
    if args.out:
        Path(args.out).write_text(json.dumps(res, indent=2) + "\n")


if __name__ == "__main__":
    main()
