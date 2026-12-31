"""Wave-batched Determinized Turn-End MCTS with Greedy-Spine Installation.

Searches active-player turn sequences up to the end of the current turn (or game
termination) across `determinizations` consistent hidden-information worlds
sampled in Rust (`optcg_env_fork` with `determinizeSeed`).

Key mechanisms (100% card-agnostic):
  1. Turn-end rollout evaluation: every simulation rolls out to the end of the
     current turn (`turn != root_turn` or `done`), crossing multi-step DON!! /
     card-cost value valleys on simulation #1.
  2. Principal-variation spine installation: instead of discarding intermediate
     states visited during a greedy rollout, each active-player multi-option
     state along the rollout is saved in the tree with `child_visits = 1` on the
     greedy edge. The very next visit to that branch immediately explores the
     best unvisited deviation along the spine rather than re-stepping `99%`
     forced follow-ups one ply per visit.
  3. Prior-agnostic UCB at the root + prior-mixed PUCT inside subtrees: root
     actions (`U <= 12`) are explored with UCB1 so collapsed `0.00%`-prior combo
     starters are never starved by a `98%`-prior greedy action, while internal
     deviations prioritize plausible alternatives first.
  4. Expectimax backup: leaf turn-end values are averaged across all `D` common
     determinizations before max-backing up over the active player's own
     intra-turn choices (zero clairvoyance across hidden worlds).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Callable

import numpy as np


def _group_unique_options(compact: dict) -> list[list[int]]:
    opts = np.asarray(compact["options"], dtype=np.float32)
    groups: dict[bytes, list[int]] = {}
    for idx in range(len(opts)):
        sig = _option_signature(compact, idx)
        groups.setdefault(sig, []).append(idx)
    return list(groups.values())


def _option_signature(compact: dict, action_idx: int) -> bytes:
    opts = np.asarray(compact["options"], dtype=np.float32)
    cards = np.asarray(compact["cards"], dtype=np.float32)
    n_cards = len(cards)
    row = opts[action_idx]
    p1 = int(row[2])
    p2 = int(row[3])
    sr = int(row[27]) if len(row) > 27 else -1
    p1_bytes = cards[p1].tobytes() if 0 <= p1 < n_cards else b""
    p2_bytes = cards[p2].tobytes() if 0 <= p2 < n_cards else b""
    sr_bytes = cards[sr].tobytes() if 0 <= sr < n_cards else b""
    # Exclude raw card-row indices (row[2], row[3], row[27]) so signatures remain
    # stable when unrelated cards shift indices between determinized and live worlds.
    if len(row) > 28:
        rest = row[4:27].tobytes() + row[28:].tobytes()
    else:
        rest = row[4:].tobytes()
    return row[:2].tobytes() + rest + b"|" + p1_bytes + b"|" + p2_bytes + b"|" + sr_bytes


option_signature = _option_signature


def _terminal_value(entry: dict, root_seat: str) -> float:
    winner = entry.get("winner")
    if winner is not None and not entry.get("truncated"):
        return 1.0 if winner == root_seat else -1.0
    capped = entry.get("capped")
    if capped is None:
        return 0.0
    return -1.0 if capped == root_seat else 1.0


@dataclass
class _SpineNode:
    parent: "_SpineNode | None"
    edge_idx: int
    world_entries: dict[int, dict]  # d_idx -> saved snapshot ResultEntry at this decision
    settled_values: dict[int, float]  # d_idx -> already-settled turn-end values
    groups: list[list[int]] = field(default_factory=list)
    rep_sigs: list[bytes] = field(default_factory=list)
    mix_priors: np.ndarray = field(default_factory=lambda: np.empty(0, dtype=np.float64))
    children: dict[int, "_SpineNode"] = field(default_factory=dict)
    child_visits: np.ndarray = field(default_factory=lambda: np.empty(0, dtype=np.int32))
    child_q: np.ndarray = field(default_factory=lambda: np.empty(0, dtype=np.float64))
    visits: int = 0
    best_q: float = -2.0


def _score_by_policy(
    entries: list[dict],
    root_seats: list[str],
    sids: list[int],
    policy,
    opponent_for: Callable[[int, str], object] | None,
) -> tuple[list[np.ndarray], np.ndarray]:
    if not entries:
        return [], np.empty(0, dtype=np.float32)
    if opponent_for is None:
        return policy.score(entries, chunk=512)
    by_pol: dict[int, tuple[object, list[int]]] = {}
    for idx, (entry, r_seat, sid) in enumerate(zip(entries, root_seats, sids)):
        chooser = (
            opponent_for(sid, entry["seat"])
            if entry["seat"] != r_seat
            else policy
        )
        if chooser is None:
            chooser = policy
        by_pol.setdefault(id(chooser), (chooser, []))[1].append(idx)

    if len(by_pol) == 1:
        only_chooser = next(iter(by_pol.values()))[0]
        return only_chooser.score(entries, chunk=512)

    from .compact import synchronize_device

    dispatched = [
        (chooser, idxs, chooser.dispatch([entries[i] for i in idxs], chunk=512))
        for chooser, idxs in by_pol.values()
    ]
    seen_devices = set()
    for chooser, _, _ in dispatched:
        if chooser.device not in seen_devices:
            synchronize_device(chooser.device)
            seen_devices.add(chooser.device)
    probs_out: list[np.ndarray] = [np.empty(0)] * len(entries)
    vals_out = np.zeros(len(entries), dtype=np.float32)
    for chooser, idxs, sc in dispatched:
        p_list, v_arr = chooser.finish(sc)
        for i, p, v in zip(idxs, p_list, v_arr):
            probs_out[i] = p
            vals_out[i] = v
    return probs_out, vals_out


def search_turn_batch(
    env,
    policy,
    root_decisions: list[dict],
    *,
    opponent_for: Callable[[int, str], object] | None = None,
    determinizations: int = 6,
    simulations: int = 24,
    wave_size: int = 24,
    c_root_ucb: float = 1.1,
    c_puct: float = 1.5,
    node_prior_eps: float = 0.65,
    max_turn_steps: int = 36,
    max_spine_depth: int = 20,
    q_beta: float = 12.0,
    prior_floor: float = 0.03,
    prior_weight: float = 0.35,
    seed_prefix: str = "tspine",
    slot_base: int = 1_000_000,
) -> list[dict]:
    """Run wave-batched Determinized Turn-End MCTS with Greedy-Spine Installation."""
    if not root_decisions:
        return []

    root_probs, root_vals = policy.score(root_decisions, chunk=512)
    next_tid = slot_base
    all_allocated_tids: list[int] = []

    def alloc_tid() -> int:
        nonlocal next_tid
        t = next_tid
        next_tid += 1
        all_allocated_tids.append(t)
        return t

    roots: list[_SpineNode | None] = []
    root_metas: list[dict] = []
    init_forks: list[dict] = []
    init_map: dict[int, tuple[int, int]] = {}

    for b_idx, (dec, probs, r_val) in enumerate(zip(root_decisions, root_probs, root_vals)):
        p64 = np.asarray(probs, dtype=np.float64)
        p64 = p64 / max(float(p64.sum()), 1e-12)
        groups = _group_unique_options(dec["compact"])
        if len(groups) <= 1:
            roots.append(None)
            root_metas.append({"trivial": True, "k": len(p64), "r_val": float(r_val)})
            continue

        sid = int(dec["id"])
        for d_i in range(determinizations):
            tid = alloc_tid()
            init_forks.append({
                "sourceId": sid,
                "targetId": tid,
                "action": None,
                "determinizeSeed": f"{seed_prefix}-{sid}-d{d_i}",
            })
            init_map[tid] = (b_idx, d_i)

        gp = np.array([float(p64[g].sum()) for g in groups], dtype=np.float64)
        rep_sigs = [_option_signature(dec["compact"], g[0]) for g in groups]
        node = _SpineNode(
            parent=None,
            edge_idx=-1,
            world_entries={},
            settled_values={},
            groups=groups,
            rep_sigs=rep_sigs,
            mix_priors=gp,
            child_visits=np.zeros(len(groups), dtype=np.int32),
            child_q=np.full(len(groups), -2.0, dtype=np.float64),
            best_q=float(r_val),
        )
        roots.append(node)
        root_metas.append({
            "trivial": False,
            "sid": sid,
            "root_seat": dec["seat"],
            "root_turn": int(dec["turn"]),
            "k": len(p64),
            "groups": groups,
            "group_priors": gp,
        })

    if not init_forks:
        return [
            {
                "action": 0,
                "pi_target": np.ones(m["k"], dtype=np.float32) / max(m["k"], 1),
                "q_values": np.full(m["k"], m["r_val"], dtype=np.float32),
                "root_value": m["r_val"],
                "q_gain": 0.0,
                "pv_sigs": [],
            }
            for m in root_metas
        ]

    try:
        for entry in env.fork(init_forks):
            b_idx, d_i = init_map[int(entry["id"])]
            node = roots[b_idx]
            assert node is not None
            node.world_entries[d_i] = entry

        def rollout_and_install_spines(
            rollout_branches: list[tuple[int, _SpineNode, dict[int, dict], dict[int, float], int]],
        ) -> None:
            """Roll a batch of newly forked branches `(b_idx, branch_root, live_worlds, settled, depth)`
            greedily to end-of-turn, snapshotting active-player multi-option states along each branch's
            greedy spine up to `max_spine_depth`, then backpropagating the `D`-world mean value."""
            # Per branch index `br_i`:
            #   current spine tip `_SpineNode`, current live runner `dict[d_i, entry]`,
            #   final values `dict[d_i, float]`, current depth `int`.
            tips: list[_SpineNode] = [br[1] for br in rollout_branches]
            runners: list[dict[int, dict]] = [dict(br[2]) for br in rollout_branches]
            finals: list[dict[int, float]] = [dict(br[3]) for br in rollout_branches]
            depths: list[int] = [br[4] for br in rollout_branches]
            spine_trails: list[list[_SpineNode]] = [[br[1]] for br in rollout_branches]
            # Track the latest turn owned by `root_seat` per `(br_i, d_i)` so
            # Extra Turn effects (which increment `turn` while keeping `seat == root_seat`)
            # are searched through instead of cutting off before the Extra Turn begins.
            last_own_turns: list[dict[int, int]] = [
                {d_i: int(root_metas[br[0]]["root_turn"]) for d_i in br[2]}
                for br in rollout_branches
            ]

            for ply in range(max_turn_steps):
                # 1. Check settled / turn-boundary runners across all branches.
                boundary: list[tuple[int, int, dict]] = []
                active: list[tuple[int, int, dict]] = []
                for br_i, r_map in enumerate(runners):
                    b_idx = rollout_branches[br_i][0]
                    m = root_metas[b_idx]
                    lot_map = last_own_turns[br_i]
                    for d_i, ent in list(r_map.items()):
                        if ent["done"]:
                            finals[br_i][d_i] = _terminal_value(ent, m["root_seat"])
                            del r_map[d_i]
                        else:
                            ent_turn = int(ent["turn"])
                            prev_own = lot_map.get(d_i, int(m["root_turn"]))
                            if ent["seat"] == m["root_seat"]:
                                if ent_turn > prev_own:
                                    lot_map[d_i] = ent_turn
                            elif ent_turn > prev_own:
                                boundary.append((br_i, d_i, ent))
                                del r_map[d_i]

                    # If some worlds in this branch are mid-battle on opponent responses
                    # (`seat != r_seat`) while others already returned to `r_seat`, advance
                    # only the `seat != r_seat` worlds first so all D worlds synchronize at
                    # `r_seat`'s post-battle Main Phase decision.
                    opp_ds = [d_i for d_i, ent in r_map.items() if ent["seat"] != m["root_seat"]]
                    if opp_ds:
                        for d_i in opp_ds:
                            active.append((br_i, d_i, r_map[d_i]))
                    else:
                        for d_i, ent in r_map.items():
                            active.append((br_i, d_i, ent))

                if boundary:
                    _, b_vals = _score_by_policy(
                        [x[2] for x in boundary],
                        [root_metas[rollout_branches[x[0]][0]]["root_seat"] for x in boundary],
                        [root_metas[rollout_branches[x[0]][0]]["sid"] for x in boundary],
                        policy,
                        opponent_for,
                    )
                    for (br_i, d_i, ent), v in zip(boundary, b_vals):
                        r_seat = root_metas[rollout_branches[br_i][0]]["root_seat"]
                        finals[br_i][d_i] = float(v) if ent["seat"] == r_seat else -float(v)

                if not active:
                    break

                if ply == max_turn_steps - 1:
                    _, a_vals = _score_by_policy(
                        [x[2] for x in active],
                        [root_metas[rollout_branches[x[0]][0]]["root_seat"] for x in active],
                        [root_metas[rollout_branches[x[0]][0]]["sid"] for x in active],
                        policy,
                        opponent_for,
                    )
                    for (br_i, d_i, ent), v in zip(active, a_vals):
                        r_seat = root_metas[rollout_branches[br_i][0]]["root_seat"]
                        finals[br_i][d_i] = float(v) if ent["seat"] == r_seat else -float(v)
                        runners[br_i].pop(d_i, None)
                    break

                # 2. Score all active runners in one batched GPU forward pass.
                a_probs, _ = _score_by_policy(
                    [x[2] for x in active],
                    [root_metas[rollout_branches[x[0]][0]]["root_seat"] for x in active],
                    [root_metas[rollout_branches[x[0]][0]]["sid"] for x in active],
                    policy,
                    opponent_for,
                )
                prob_by_runner: dict[tuple[int, int], np.ndarray] = {
                    (br_i, d_i): p for (br_i, d_i, _), p in zip(active, a_probs)
                }

                # 3. For each branch where the canonical world is at an active-player multi-group decision
                #    and `depth < max_spine_depth`, snapshot its `runners` into `tip.world_entries` and create
                #    the next greedy `_SpineNode` along the spine!
                snap_forks: list[dict] = []
                snap_owner: dict[int, tuple[_SpineNode, int]] = {}
                step_req: dict[int, int] = {}
                step_owner: dict[int, tuple[int, int]] = {}

                for br_i, r_map in enumerate(runners):
                    if not r_map:
                        continue
                    b_idx = rollout_branches[br_i][0]
                    r_seat = root_metas[b_idx]["root_seat"]
                    tip = tips[br_i]

                    # Can we install a decision node at `tip` right now?
                    # Only if `tip` does not yet have `groups` populated, and at least one world is at `r_seat` with >1 unique option.
                    r_seat_ds = [d_i for d_i, ent in r_map.items() if ent["seat"] == r_seat]
                    installed = False
                    if (
                        len(tip.groups) == 0
                        and depths[br_i] < max_spine_depth
                        and len(r_seat_ds) == len(r_map)
                    ):
                        canon_d = min(r_seat_ds)
                        canon_ent = r_map[canon_d]
                        grps = _group_unique_options(canon_ent["compact"])
                        if len(grps) > 1:
                            p64 = np.asarray(prob_by_runner[(br_i, canon_d)], dtype=np.float64)
                            p64 = p64 / max(float(p64.sum()), 1e-12)
                            gp = np.array([float(p64[g].sum()) for g in grps], dtype=np.float64)
                            tempered = np.maximum(gp, 1e-4) ** 0.20
                            t_max = float(tempered.max())
                            t_scaled = tempered / t_max if t_max > 0 else np.ones_like(gp)
                            # Keep [0, 1] scale independent of branching factor len(grps) so
                            # wide Main Phase nodes (K=10..15) are not starved behind K=2 prompts.
                            mix = (1.0 - node_prior_eps) * t_scaled + node_prior_eps
                            rep_sigs = [_option_signature(canon_ent["compact"], g[0]) for g in grps]
                            greedy_edge = int(np.argmax(gp))
                            greedy_sig = rep_sigs[greedy_edge]

                            tip.groups = grps
                            tip.rep_sigs = rep_sigs
                            tip.mix_priors = mix
                            tip.settled_values = dict(finals[br_i])
                            tip.child_visits = np.zeros(len(grps), dtype=np.int32)
                            tip.child_q = np.full(len(grps), -2.0, dtype=np.float64)
                            tip.visits = 1
                            tip.child_visits[greedy_edge] = 1

                            # Snapshot all live worlds into `tip.world_entries` (`action=None` O(1) clone in Rust)
                            # while stepping the runner worlds forward along `greedy_sig`!
                            for d_i, ent in r_map.items():
                                stid = alloc_tid()
                                snap_forks.append({
                                    "sourceId": int(ent["id"]),
                                    "targetId": stid,
                                    "action": None,
                                    "determinizeSeed": None,
                                })
                                tip.world_entries[d_i] = {**ent, "id": stid}

                                w_opts = ent["compact"]["options"]
                                act_d = int(grps[greedy_edge][0])
                                if act_d >= len(w_opts) or _option_signature(ent["compact"], act_d) != greedy_sig:
                                    found = None
                                    for cand_i in range(len(w_opts)):
                                        if _option_signature(ent["compact"], cand_i) == greedy_sig:
                                            found = cand_i
                                            break
                                    p_d = prob_by_runner[(br_i, d_i)]
                                    act_d = found if found is not None else int(np.argmax(p_d))
                                step_req[int(ent["id"])] = int(act_d)
                                step_owner[int(ent["id"])] = (br_i, d_i)

                            next_tip = _SpineNode(
                                parent=tip,
                                edge_idx=greedy_edge,
                                world_entries={},
                                settled_values={},
                            )
                            tip.children[greedy_edge] = next_tip
                            tips[br_i] = next_tip
                            depths[br_i] += 1
                            spine_trails[br_i].append(next_tip)
                            installed = True

                    if not installed:
                        for d_i, ent in r_map.items():
                            if (br_i, d_i) not in prob_by_runner:
                                continue
                            p_d = prob_by_runner[(br_i, d_i)]
                            step_req[int(ent["id"])] = int(np.argmax(p_d)) if len(p_d) > 0 else 0
                            step_owner[int(ent["id"])] = (br_i, d_i)

                if snap_forks:
                    env.fork(snap_forks)

                if step_req:
                    for n_ent in env.step(step_req):
                        br_i, d_i = step_owner[int(n_ent["id"])]
                        runners[br_i][d_i] = n_ent

            # 4. Backpropagate each branch's D-world mean turn-end value up its entire spine and ancestor chain!
            for br_i, trail in enumerate(spine_trails):
                f_vals = finals[br_i]
                q_mean = float(np.mean(list(f_vals.values()))) if f_vals else 0.0
                # Propagate from deepest spine tip all the way to root!
                curr: _SpineNode | None = trail[-1]
                curr.best_q = max(curr.best_q, q_mean)
                while curr.parent is not None:
                    par = curr.parent
                    e_i = curr.edge_idx
                    par.child_q[e_i] = max(par.child_q[e_i], curr.best_q)
                    par.best_q = max(par.best_q, curr.best_q)
                    curr = par

        # Phase 0: Sweep all unique root actions once in a single batched rollout + spine installation!
        phase0_forks: list[dict] = []
        phase0_branches: list[tuple[int, _SpineNode, dict[int, dict], dict[int, float], int]] = []
        p0_owner: dict[int, tuple[int, int]] = {}  # rtid -> (branch_idx, d_i)

        for b_idx, root in enumerate(roots):
            if root is None:
                continue
            for u_i, grp in enumerate(root.groups):
                rep_act = int(grp[0])
                child = _SpineNode(
                    parent=root,
                    edge_idx=u_i,
                    world_entries={},
                    settled_values={},
                )
                root.children[u_i] = child
                root.visits += 1
                root.child_visits[u_i] = 1
                br_idx = len(phase0_branches)
                phase0_branches.append((b_idx, child, {}, {}, 1))
                for d_i, w_ent in root.world_entries.items():
                    rtid = alloc_tid()
                    phase0_forks.append({
                        "sourceId": int(w_ent["id"]),
                        "targetId": rtid,
                        "action": rep_act,
                        "determinizeSeed": None,
                    })
                    p0_owner[rtid] = (br_idx, d_i)

        if phase0_forks:
            for ent in env.fork(phase0_forks):
                br_idx, d_i = p0_owner[int(ent["id"])]
                phase0_branches[br_idx][2][d_i] = ent
            rollout_and_install_spines(phase0_branches)

        def has_unexpanded(node: _SpineNode) -> bool:
            if len(node.groups) == 0:
                return False
            if len(node.children) < len(node.groups):
                return True
            return any(has_unexpanded(ch) for ch in node.children.values())

        def collect_frontier(
            node: _SpineNode,
            anc_path: list[tuple[_SpineNode, int]],
            depth: int,
            out_cands: list[tuple[float, _SpineNode, int, list[tuple[_SpineNode, int]], int]],
        ) -> None:
            if len(node.groups) == 0:
                return
            n_devs = max(0, len(node.children) - 1)
            width_pen = 1.0 / (1.0 + 1.25 * n_devs)
            depth_pen = 0.85 ** max(0, depth - 1)
            for e_i in range(len(node.groups)):
                if e_i not in node.children:
                    # Rank unexpanded deviations across the installed subtree with a
                    # mild depth discount so early Main Phase deviations are tried
                    # before low-impact late-spine modal prompts.
                    sc = node.best_q + c_puct * float(node.mix_priors[e_i]) * width_pen * depth_pen
                    out_cands.append((sc, node, e_i, anc_path + [(node, e_i)], depth + 1))
            for e_i, ch in node.children.items():
                collect_frontier(ch, anc_path + [(node, e_i)], depth + 1, out_cands)

        # Phases 1..2: Sequential Halving across root candidates in wide parallel waves.
        schedule_per_root: list[list[int]] = []
        for b_idx, root in enumerate(roots):
            if root is None:
                schedule_per_root.append([])
                continue
            u_cnt = len(root.groups)
            r1_each = max(2, simulations // max(2 * u_cnt, 1))
            q_sched: list[int] = [u_i for _ in range(r1_each) for u_i in range(u_cnt)]
            schedule_per_root.append(q_sched)

        def run_scheduled_waves(queues: list[list[int]]) -> None:
            while any(queues):
                dev_forks: list[dict] = []
                dev_branches: list[tuple[int, _SpineNode, dict[int, dict], dict[int, float], int]] = []
                dev_owner: dict[int, tuple[int, int]] = {}

                for b_idx, root in enumerate(roots):
                    if root is None or not queues[b_idx]:
                        continue
                    taken = 0
                    while queues[b_idx] and taken < wave_size:
                        u_cand = queues[b_idx].pop(0)
                        curr = root.children[u_cand]
                        frontier: list[tuple[float, _SpineNode, int, list[tuple[_SpineNode, int]], int]] = []
                        collect_frontier(curr, [(root, u_cand)], 1, frontier)
                        if not frontier:
                            continue
                        frontier.sort(key=lambda item: -item[0])
                        _, picked_node, picked_edge, picked_path, picked_depth = frontier[0]

                        taken += 1
                        for anc, e_i in picked_path:
                            anc.visits += 1
                            anc.child_visits[e_i] += 1

                        target_sig = picked_node.rep_sigs[picked_edge]
                        fallback_act = int(picked_node.groups[picked_edge][0])
                        child = _SpineNode(
                            parent=picked_node,
                            edge_idx=picked_edge,
                            world_entries={},
                            settled_values={},
                        )
                        picked_node.children[picked_edge] = child
                        br_idx = len(dev_branches)
                        dev_branches.append((b_idx, child, {}, dict(picked_node.settled_values), picked_depth))

                        for d_i, w_ent in picked_node.world_entries.items():
                            w_opts = w_ent["compact"]["options"]
                            act_d = fallback_act if fallback_act < len(w_opts) else 0
                            if act_d >= len(w_opts) or _option_signature(w_ent["compact"], act_d) != target_sig:
                                found = None
                                for cand_i in range(len(w_opts)):
                                    if _option_signature(w_ent["compact"], cand_i) == target_sig:
                                        found = cand_i
                                        break
                                act_d = found if found is not None else 0
                            rtid = alloc_tid()
                            dev_forks.append({
                                "sourceId": int(w_ent["id"]),
                                "targetId": rtid,
                                "action": int(act_d),
                                "determinizeSeed": None,
                            })
                            dev_owner[rtid] = (br_idx, d_i)

                if not dev_forks:
                    break

                for ent in env.fork(dev_forks):
                    br_idx, d_i = dev_owner[int(ent["id"])]
                    dev_branches[br_idx][2][d_i] = ent
                rollout_and_install_spines(dev_branches)

        run_scheduled_waves(schedule_per_root)

        # Halving Round 2: focus remaining budget on top-6 root candidates per tree.
        round2_queues: list[list[int]] = []
        for b_idx, root in enumerate(roots):
            if root is None:
                round2_queues.append([])
                continue
            u_cnt = len(root.groups)
            top_k = min(6, u_cnt)
            top_us = [int(u) for u in np.argsort(-root.child_q)[:top_k]]
            r2_each = max(2, simulations // max(2 * top_k, 1))
            round2_queues.append([u_i for _ in range(r2_each) for u_i in top_us])
        run_scheduled_waves(round2_queues)
    finally:
        env.drop_slots(all_allocated_tids)

    out: list[dict] = []
    for b_idx, (root, m) in enumerate(zip(roots, root_metas)):
        if root is None or m["trivial"]:
            k = m["k"]
            out.append({
                "action": 0,
                "pi_target": np.ones(k, dtype=np.float32) / max(k, 1),
                "q_values": np.full(k, m["r_val"], dtype=np.float32),
                "root_value": m["r_val"],
                "q_gain": 0.0,
                "pv_sigs": [],
            })
            continue

        groups = m["groups"]
        gp = m["group_priors"]
        q_u = root.child_q

        greedy_u = int(np.argmax(gp))
        q_ref = float(np.dot(gp, q_u))
        adv_u = q_u - q_ref

        # KL-regularized policy improvement: pi*(a) proportional to pi(a)^prior_weight * exp(q_beta * (Q - V_pi)).
        # Tempering log(prior) + flooring prevents collapsed combo openers from needing huge
        # single-turn Q gains just to overtake a peaked 0-ply prior, while keeping flat turns anchored.
        log_p_u = np.log(np.maximum(gp, prior_floor))
        logits_u = prior_weight * log_p_u + q_beta * adv_u
        best_u = int(np.argmax(logits_u))
        chosen_action = int(groups[best_u][0])
        q_gain = float(q_u[best_u] - q_u[greedy_u])

        shifted = logits_u - logits_u.max()
        pi_u = np.exp(shifted)
        pi_u /= pi_u.sum()

        k = m["k"]
        pi_k = np.zeros(k, dtype=np.float32)
        q_k = np.zeros(k, dtype=np.float32)
        for u_i, grp in enumerate(groups):
            share = float(pi_u[u_i]) / len(grp)
            for opt_idx in grp:
                pi_k[opt_idx] = share
                q_k[opt_idx] = float(q_u[u_i])

        pv_sigs: list[bytes] = []
        curr = root.children.get(best_u)
        while curr is not None and len(curr.groups) > 0 and curr.children:
            e_best = max(curr.children.keys(), key=lambda e: float(curr.child_q[e]))
            pv_sigs.append(curr.rep_sigs[e_best])
            curr = curr.children[e_best]

        out.append({
            "action": chosen_action,
            "pi_target": pi_k,
            "q_values": q_k,
            "root_value": float(q_u[best_u]),
            "q_gain": q_gain,
            "pv_sigs": pv_sigs,
        })

    return out


def search_rollout_batch(
    env,
    policy,
    root_decisions: list[dict],
    *,
    opponent_for: Callable[[int, str], object] | None = None,
    determinizations: int = 4,
    horizon_turns: int = 2,
    max_steps: int = 56,
    q_beta: float = 16.0,
    prior_floor: float = 0.01,
    prior_weight: float = 0.50,
    seed_prefix: str = "rroll",
    slot_base: int = 1_500_000,
) -> list[dict]:
    """One greedy rollout per unique legal option across `determinizations` common worlds.

    Designed for *any* active-player decision (including modal effect choices,
    low-DON follow-ups, and attack-target selections) with zero `max()` backup
    bias: each unique option's value is the unbiased mean across all `D` worlds,
    rolled out across `horizon_turns` own-plus-opponent turn cycles so delayed
    payoffs (DON!! ramp, freezes, Life-denial triggers) are evaluated directly.
    """
    if not root_decisions:
        return []

    root_probs, root_vals = policy.score(root_decisions, chunk=512)
    next_tid = slot_base
    all_allocated_tids: list[int] = []

    def alloc_tid() -> int:
        nonlocal next_tid
        t = next_tid
        next_tid += 1
        all_allocated_tids.append(t)
        return t

    root_metas: list[dict] = []
    det_forks: list[dict] = []
    det_map: dict[int, tuple[int, int]] = {}  # tid -> (b_idx, d_i)

    for b_idx, (dec, probs, r_val) in enumerate(zip(root_decisions, root_probs, root_vals)):
        p64 = np.asarray(probs, dtype=np.float64)
        p64 = p64 / max(float(p64.sum()), 1e-12)
        groups = _group_unique_options(dec["compact"])
        if len(groups) <= 1:
            root_metas.append({"trivial": True, "k": len(p64), "r_val": float(r_val)})
            continue

        sid = int(dec["id"])
        for d_i in range(determinizations):
            tid = alloc_tid()
            det_forks.append({
                "sourceId": sid,
                "targetId": tid,
                "action": None,
                "determinizeSeed": f"{seed_prefix}-{sid}-d{d_i}",
            })
            det_map[tid] = (b_idx, d_i)

        gp = np.array([float(p64[g].sum()) for g in groups], dtype=np.float64)
        rep_sigs = [_option_signature(dec["compact"], g[0]) for g in groups]
        root_metas.append({
            "trivial": False,
            "sid": sid,
            "root_seat": dec["seat"],
            "root_turn": int(dec["turn"]),
            "k": len(p64),
            "groups": groups,
            "rep_sigs": rep_sigs,
            "group_priors": gp,
            "r_val": float(r_val),
            "world_entries": {},
        })

    if not det_forks:
        return [
            {
                "action": 0,
                "pi_target": np.ones(m["k"], dtype=np.float32) / max(m["k"], 1),
                "q_values": np.full(m["k"], m["r_val"], dtype=np.float32),
                "root_value": m["r_val"],
                "q_gain": 0.0,
                "pv_sigs": [],
            }
            for m in root_metas
        ]

    # Accumulate settled leaf values: (b_idx, u_i) -> list[float]
    vals_by_bu: dict[tuple[int, int], list[float]] = {}

    try:
        for ent in env.fork(det_forks):
            b_idx, d_i = det_map[int(ent["id"])]
            root_metas[b_idx]["world_entries"][d_i] = ent

        # Fork one runner per (b_idx, u_i, d_i), matching each option by signature.
        run_forks: list[dict] = []
        runners: dict[int, dict] = {}
        for b_idx, m in enumerate(root_metas):
            if m["trivial"]:
                continue
            groups = m["groups"]
            rep_sigs = m["rep_sigs"]
            for u_i, grp in enumerate(groups):
                vals_by_bu[(b_idx, u_i)] = []
                rep_act = int(grp[0])
                target_sig = rep_sigs[u_i]
                for d_i, w_ent in m["world_entries"].items():
                    w_opts = w_ent["compact"]["options"]
                    act_d = rep_act if rep_act < len(w_opts) else 0
                    if act_d >= len(w_opts) or _option_signature(w_ent["compact"], act_d) != target_sig:
                        found = None
                        for cand_i in range(len(w_opts)):
                            if _option_signature(w_ent["compact"], cand_i) == target_sig:
                                found = cand_i
                                break
                        act_d = found if found is not None else act_d
                    rtid = alloc_tid()
                    run_forks.append({
                        "sourceId": int(w_ent["id"]),
                        "targetId": rtid,
                        "action": int(act_d),
                        "determinizeSeed": None,
                    })
                    runners[rtid] = {
                        "b_idx": b_idx,
                        "u_i": u_i,
                        "own_turn": m["root_turn"],
                        "opp_turns_seen": 0,
                        "last_opp_turn": -1,
                        "entry": None,
                    }

        for ent in env.fork(run_forks):
            runners[int(ent["id"])]["entry"] = ent

        for ply in range(max_steps):
            boundary: list[tuple[int, dict]] = []
            active: list[tuple[int, dict]] = []
            for rtid in list(runners.keys()):
                st = runners[rtid]
                ent = st["entry"]
                m = root_metas[st["b_idx"]]
                if ent["done"]:
                    vals_by_bu[(st["b_idx"], st["u_i"])].append(
                        _terminal_value(ent, m["root_seat"])
                    )
                    del runners[rtid]
                    continue

                et = int(ent["turn"])
                is_own = ent["seat"] == m["root_seat"]
                if horizon_turns <= 1:
                    if is_own:
                        if et > st["own_turn"]:
                            st["own_turn"] = et
                    elif et > st["own_turn"]:
                        boundary.append((rtid, ent))
                        continue
                else:
                    if is_own:
                        if st["opp_turns_seen"] >= horizon_turns - 1:
                            boundary.append((rtid, ent))
                            continue
                        if et > st["own_turn"]:
                            st["own_turn"] = et
                    else:
                        if et > st["own_turn"] and et > st["last_opp_turn"]:
                            st["last_opp_turn"] = et
                            st["opp_turns_seen"] += 1

                active.append((rtid, ent))

            if boundary:
                b_entries = [ent for _, ent in boundary]
                b_rseats = [root_metas[runners[rtid]["b_idx"]]["root_seat"] for rtid, _ in boundary]
                b_sids = [root_metas[runners[rtid]["b_idx"]]["sid"] for rtid, _ in boundary]
                _, b_vals = _score_by_policy(b_entries, b_rseats, b_sids, policy, opponent_for)
                for (rtid, ent), v in zip(boundary, b_vals):
                    st = runners.pop(rtid)
                    r_seat = root_metas[st["b_idx"]]["root_seat"]
                    vals_by_bu[(st["b_idx"], st["u_i"])].append(
                        float(v) if ent["seat"] == r_seat else -float(v)
                    )

            if not active:
                break

            if ply == max_steps - 1:
                a_entries = [ent for _, ent in active]
                a_rseats = [root_metas[runners[rtid]["b_idx"]]["root_seat"] for rtid, _ in active]
                a_sids = [root_metas[runners[rtid]["b_idx"]]["sid"] for rtid, _ in active]
                _, a_vals = _score_by_policy(a_entries, a_rseats, a_sids, policy, opponent_for)
                for (rtid, ent), v in zip(active, a_vals):
                    st = runners.pop(rtid)
                    r_seat = root_metas[st["b_idx"]]["root_seat"]
                    vals_by_bu[(st["b_idx"], st["u_i"])].append(
                        float(v) if ent["seat"] == r_seat else -float(v)
                    )
                break

            a_entries = [ent for _, ent in active]
            a_rseats = [root_metas[runners[rtid]["b_idx"]]["root_seat"] for rtid, _ in active]
            a_sids = [root_metas[runners[rtid]["b_idx"]]["sid"] for rtid, _ in active]
            a_probs, _ = _score_by_policy(a_entries, a_rseats, a_sids, policy, opponent_for)
            step_req = {
                rtid: (int(np.argmax(p)) if len(p) > 0 else 0)
                for (rtid, _), p in zip(active, a_probs)
            }
            for n_ent in env.step(step_req):
                runners[int(n_ent["id"])]["entry"] = n_ent
    finally:
        env.drop_slots(all_allocated_tids)

    out: list[dict] = []
    for b_idx, m in enumerate(root_metas):
        if m["trivial"]:
            k = m["k"]
            out.append({
                "action": 0,
                "pi_target": np.ones(k, dtype=np.float32) / max(k, 1),
                "q_values": np.full(k, m["r_val"], dtype=np.float32),
                "root_value": m["r_val"],
                "q_gain": 0.0,
                "pv_sigs": [],
            })
            continue

        groups = m["groups"]
        gp = m["group_priors"]
        q_u = np.array([
            float(np.mean(vals_by_bu[(b_idx, u_i)])) if vals_by_bu.get((b_idx, u_i)) else m["r_val"]
            for u_i in range(len(groups))
        ], dtype=np.float64)

        greedy_u = int(np.argmax(gp))
        q_ref = float(np.dot(gp, q_u))
        adv_u = q_u - q_ref
        log_p_u = np.log(np.maximum(gp, prior_floor))
        logits_u = prior_weight * log_p_u + q_beta * adv_u
        best_u = int(np.argmax(logits_u))
        chosen_action = int(groups[best_u][0])
        q_gain = float(q_u[best_u] - q_u[greedy_u])

        shifted = logits_u - logits_u.max()
        pi_u = np.exp(shifted)
        pi_u /= pi_u.sum()

        k = m["k"]
        pi_k = np.zeros(k, dtype=np.float32)
        q_k = np.zeros(k, dtype=np.float32)
        for u_i, grp in enumerate(groups):
            share = float(pi_u[u_i]) / len(grp)
            for opt_idx in grp:
                pi_k[opt_idx] = share
                q_k[opt_idx] = float(q_u[u_i])

        out.append({
            "action": chosen_action,
            "pi_target": pi_k,
            "q_values": q_k,
            "root_value": float(q_u[best_u]),
            "q_gain": q_gain,
            "pv_sigs": [],
        })

    return out
