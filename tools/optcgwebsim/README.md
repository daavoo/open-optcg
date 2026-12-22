# optcgwebsim.com adapter

Lets the learned model play [optcgwebsim.com](https://optcgwebsim.com/play-ai)'s
server-authoritative AI, or suggest moves in assist mode, through the shared
table bridge (`tools/table-bridge/`).

```
optcgwebsim.com (Playwright page)            this adapter                        table-bridge
  /socket.io/ ── 42["msg",{t:"state",...}] ─► table.ts: view+legal → Snapshot ─► decide.ts
  /socket.io/ ◄─ 42["msg",{t:"action",...}] ─ table.ts: SimMove → action       ◄─ SimMove
```

## Usage

```sh
pnpm optcgwebsim:login                                      # optional: sign in once for Pro/Ultra
pnpm optcgwebsim:play --levels medium --games 2 --mirror    # guest works for easy/medium
pnpm optcgwebsim:play --levels pro --mirror --games 10 --decks OP17-039
pnpm optcgwebsim:play --assist                              # you play; suggestions show in a banner
```

Results are written to `analysis/optcgwebsim/<run>/`: one `.jsonl` log per game,
plus `results.jsonl` and `summary.json`.

## Protocol notes (from client bundle)

- Transport is Socket.IO v4 over `wss://optcgwebsim.com/socket.io/?EIO=4&transport=websocket`;
  all game traffic travels on the single `"msg"` event.
- AI rooms are created inline with `{ leader, cards }` decks via `createAiRoom`
  (`easy` / `medium` / `hard` / `pro`) or `createUltraRoom` (`ultra`), with
  `{ t: "aiPace", slow: false, learn: false }` for full speed.
- Every `state` message carries `view` (including granular `mods`, `flags`,
  `usedActions`, `silenced`, `skipNextActive`, `deckTop`, face-up `life`, and
  revealed `view.cards`) plus server-computed `legal` actions.

## Representation invariants

- `turn` uses `view.turn.playerTurn` (1-based total half-turns), never
  `view.turn.round` (turn-pairs).
- `mods.basePower*` are deltas relative to printed power; `table.ts` adds
  printed power to produce absolute `SimFieldCard.basePowerOverrides`.
- `player.life` is bottom-first on the wire; `faceUpLife` converts index to
  0-based from top (`life.length - 1 - i`).
- During a `trigger` prompt, `lifeUid` sits in `player.hand` and is excluded
  from `SimSide.hand` so `importPosition` puts it only in `pendingTrigger.card`.
- Activating an Event's `[Main]` from hand translates to `playCard`; board
  activations translate to `activateMain` with `actionIdx`.
- `chooseFirst`, `drawStep`, and `donStep` are mechanical and answered by
  `WebSimSession` without calling the model.
- `swapDeploy` picks up the `replace` character stashed when `play` was chosen
  on a full 5-character board.

## Tiers & quotas

- `easy` / `medium`: free (guest allowed).
- `hard`: free accounts get 3/day; unlimited on Hard or Pro plan.
- `pro`: free accounts get 1/day; unlimited on Pro plan.
- `ultra` (beta): Pro members only, 3/day, queued via `createUltraRoom`.

Obtain operator permission before running automated high-volume benchmarks.
