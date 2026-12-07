# Does going first help? The first-player edge for the OP-18 pre-release model

A design for an experiment, not yet run. The ground rules in `EXPERIMENTS.md`
apply: one GPU job at a time, a fresh seed set per comparison, `test` seeds
only for the number that is reported.

## The question

For the OP-18 pre-release model piloting OP-18 sealed decks, what does taking
the first turn cost or buy?

1. **Headline.** The causal effect of going first on the win rate, with a
   confidence interval.
2. **Per deck.** Which of the 480 held-out sealed decks prefer second.
3. **Per builder.** Does the sealed builder that produced the deck change the
   edge (the pool holds four builds of every pool: `grape`, `random`, `mixed`,
   `value`)?
4. **Policy.** The app's `turn-order.ts` has agents always choose first
   (`AGENT_CHOICE = "first"`), on the stated grounds that the first player's
   full turn 1 is worth more than the second player's opening draw "for every
   deck in the pool". Is that true of the OP-18 sealed pool, and what would a
   per-deck choice buy?

## Why the rules-agent arm cannot answer it

`op18e-eval/rules.txt`: the model wins **0.984 ± 0.004** against the rules
agents. There is no headroom left for a turn-order effect to show up in, so a
vs-rules measurement would read ~0.98 in both arms whatever the truth is. The
rules agent is a sanity check only.

The primary opponent has to be the model itself, or a near-peer checkpoint.
Self-play is the cleaner of the two: the piloting is held fixed by
construction, so what is left is the structure of the turn order.

## The intervention is clean

`createGame` (`packages/engine-core/src/engine.ts`) takes
`startingPlayer?: PlayerId | "random"`, and the deal does not depend on it:

```ts
const p1 = makePlayer(input.p1, "p1", input.seed, p1SeedSlot, db);   // seed + slot
const p2 = makePlayer(input.p2, "p2", input.seed, p2SeedSlot, db);
const randomStartingSlot = nextInt(seedRng(`${input.seed}:starting-player`), 2).value === 0 ? "p1" : "p2";
const startingPlayer = input.startingPlayer === "random" ? ... : (input.startingPlayer ?? "p1");
```

The opening hands and the deck order are a function of `(seed, deck, seat
slot)` alone, and the engine reads the starting-player roll from its own RNG
without consuming the game's stream. So **forcing the order holds the deal
fixed and changes only who moves first** — the intervention we want. (The ml
bridge currently pins `startingPlayer: "random"`; the web layer's separate
roll and choice live in `packages/web/src/turn-order.ts` and do not apply to
the training tooling.)

The one thing the design rests on is that claim, so it is checked first, not
assumed: see "Validity" below.

## Design

### Arms

Two forced arms on identical seeds, plus the natural one as a cross-check.

| arm       | `startingPlayer`                          | what it is                                  |
| --------- | ----------------------------------------- | ------------------------------------------- |
| `first`   | the learner's seat (or `p1` in self-play) | the model takes turn 1                      |
| `second`  | the opponent's seat (or `p2`)             | the model takes turn 2                      |
| `natural` | `"random"`                                | the engine roll; the observational baseline |

The two forced arms share the same `(deck, opponent deck, seed, seat)` cells,
so the existing `paired_difference` reads the effect exactly: it pairs by
`"<pair seed>|<learner seat>"`, which both arms write.

### Opponents

- **self-play (primary).** Both seats are the model; the metric is
  `P(winner == starter)` in each arm, and the paired effect is
  `P(p1 wins | p1 starts) − P(p1 wins | p2 starts)` on the same deals.
- **near-peer (secondary).** The learner against an earlier op18 pick
  (`op18d-ppo/league/iter-0070` or `op18c-ppo/league/iter-0070`), where the
  learner's seat is known and the metric is the learner's win rate first vs
  second.
- **rules agent (sanity only).** Expect ~0.984 both arms.

### Pool and seeds

- `op18e-sealed/eval-decks.json` — 480 held-out sealed decks the model has
  never trained on, 120 pools × `{grape, random, mixed, value}`, through
  `SYS1_EXTRA_DECKS_ONLY=1 SYS1_EXTRA_DECKS=...`. This is the pre-release use
  case: decks a player did not choose and the model did not train on.
- A fresh seed namespace, `turn-order-1`, used by no prior run. Both arms of a
  comparison use the same seeds; the deck pairings are drawn from the pool by
  `pairings()` as the existing evaluations do.

### Size

The op18 pool plays at about 48 games a second (op18e's h2h was 3,720 games in
77 s), so this is cheap enough to size for the per-deck read rather than just
the headline.

| stage                        | games per arm | resolves                              |
| ---------------------------- | ------------- | ------------------------------------- |
| headline (self-play, 3 arms) | 12,400        | pooled Δ to about ±1 pt               |
| per-deck (self-play, 2 arms) | 96,000        | about 400 games a deck, ±5 pt a deck  |
| near-peer (2 arms)           | 12,400        | the pooled Δ against a known peer     |
| sanity (natural, vs rules)   | 12,400        | that the roll reproduces the marginal |

## Measurements

1. **Primary Δ** = `P(win | first) − P(win | second)`, paired, 95% CI
   (self-play, held-out decks).
2. **`P(winner == starter)`** in the natural arm — the first-player win rate
   as the app deals it.
3. **Per-deck Δ** over the 480 decks, and the same grouped by builder.
4. **By game length.** Δ against the turn the game ended: is the edge a
   tempo edge that decays, or one that grows?
5. **Time-limit split.** The games run under `STANDARD_TIME_LIMIT`, and a
   called game is decided on Life then deck then Characters, with the first
   player holding the last turn. Report called games separately; an edge
   concentrated there is a rules artifact, not a tempo edge.
6. **Mulligan diagnostic.** The model's keep rate by order. It can tell the
   order at the turn-1 mulligan (the encoding carries `turn / 10` and
   `turnPlayer === viewer`, so `turn 1 & my turn` is "I am the starter"), so
   the effect includes whatever the model does differently in the mulligan.
7. **Choice value.** `Σ_decks max(0, Δ_deck)` — what a per-deck choice would
   buy over always-first, against the pooled CI.

## Validity

- **Deal-fixed check, before anything else.** Play one seed in both forced
  arms with `--record`, and diff the traces: the opening hands, the deck
  order and the mulligan offers must be identical, differing only in whose
  turn is first. If the deal moves with `startingPlayer`, the whole design is
  void and the arms must be compared some other way.
- **Truncation** excluded from the rates and reported per arm; a rate that
  differs by arm is a finding, not noise to hide.
- **Seat and deck** cancel in the seat-swapped pair, and the builder is a
  factor the per-builder table reads out rather than a nuisance.
- **The model's own seat quirks.** In self-play a first-player edge can be
  the model playing the second seat badly rather than the order being worth
  anything. The near-peer arm (learner on a known seat, against a model that
  is not itself) is the cross-check; if the two disagree, the self-play number
  is a statement about the model's second-seat play.

## Decision rules, set before the run

- **First is an advantage** if the pooled paired Δ is > +1 pt with the 95% CI
  excluding 0, on the self-play held-out decks.
- **A deck wants second** if its per-deck Δ is < −2 SE _and_ the pooled Δ is
  not negative (otherwise the whole pool wants second and there is no choice
  to make). The list goes to the app's turn-order rule.
- **The always-first rule stands** if at most one or two of the 480 decks are
  below −2 SE (what chance gives at that count).
- **A per-deck choice ships** only if the choice value clears the per-deck
  resolution, not the pooled one.

## Code it needs

Small, and all in the training tooling:

1. `ml/bridge/server.ts` — read `spec.startingPlayer` (`"random" | "p1" |
"p2"`, default `"random"`) and pass it to `createGame`; keep the resolved
   starter on `Game` at reset and return it in the result, so the natural arm
   can be split without recomputing the engine's RNG.
2. `ml/sys1/env.py` — carry the field through `VectorEnv.reset`.
3. `ml/sys1/evaluate.py` — `--starting-player {random|first|second}` on
   `play_vs_rules` / `head_to_head` / `main`; `play_vs_rules` resolves
   `first`/`second` against `spec["learner"]` and `play()` forwards the
   resolved seat.
4. `ml/sys1/turn_order.py` (new) — the paired analysis, the per-deck and
   per-builder tables, the by-length and time-limit splits.
5. `ml/checkpoints/turn-order-op18.sh` (new) — the four stages above, each
   skipping when its output exists, in the shape of `op18e-session.sh`.

## The answer it returns

One line and one table:

> Going first is worth **+X pt ± Y** to the op18 model on the held-out sealed
> pool; **N of 480** decks want second, worth **+Z pt** if the app chooses per
> deck.

with `ml/checkpoints/turn-order-op18-eval/analysis.txt` holding the per-deck
and per-builder tables behind it.
