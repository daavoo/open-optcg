# OPTCG state format, v0.1

A JSON format for One Piece Card Game state that does not depend on any one
engine. It defines four documents:

| Document                               | What it holds                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------- |
| [Position](#positions)                 | Everything needed to continue a game from one decision point, mid-effect included.    |
| [Action](#actions)                     | One decision, named by what it does to cards rather than by an engine's id.           |
| [Game record](#game-records)           | A whole game: decks, every shuffle's outcome, and every action, in order.             |
| [Conformance case](#conformance-cases) | A position with its expected legal actions and, optionally, what follows one of them. |

Use them to save and share positions, publish game datasets, and check that
two engines agree on the rules.

This package is the reference implementation: [zod](https://zod.dev) schemas,
TypeScript types, validation, redaction, and the JSON Schema in
[`state-format-v0.schema.json`](./state-format-v0.schema.json) (regenerate with
`pnpm state-format:schema`). The Open OPTCG engine converts to and from the
format with `exportPosition`, `importPosition`, `PositionHistory` and
`resumePosition` (for [pending effects](#pending-effects)), `exportGameRecord`,
`replayGameRecord`, `createConformanceCase` and `checkConformanceCase`
(`@one-piece-sim/engine-core`, published as `open-optcg/engine`).

**Status:** draft. v0 may still change incompatibly; each change bumps
`version`.

## Conventions

- **Seats** are `"p1"` and `"p2"`. `p1` is not necessarily the first player.
- **Card numbers** identify cards: the official number (`OP01-001`, `P-101`).
  Parallel arts share their card's number. An engine may mint numbers for cards
  Bandai never printed, using uppercase letters, digits and hyphens
  (`^[A-Z0-9]+(-[A-Z0-9]+)+$`). The format holds no card text.
- **Instance ids** name one physical card for as long as it stays in the game,
  through every zone it moves to. They are opaque strings matching
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, unique across both players. `p1` and
  `p2` are not ids, and ids starting with `hidden-` are reserved for
  [redacted views](#views-and-redaction).
- **Leaders** are always `p1-leader` and `p2-leader`; the Leader object has no
  `id` field.
- **DON!!** cards are interchangeable, so the format only counts them.
- **Zone order:** deck and Life list the top card first. The trash lists the
  oldest card first, so the most recently trashed card is last.
- **Durations:** `until: N` means the effect lasts through the end of turn `N`.
  Expired effects are left out.
- **Defaults are omitted.** Optional fields are absent when they would say
  nothing (`counterPower: 0`, `faceUp: false`).
- **Sets:** `effects`, `usedAbilities` and `battle.offeredAbilities` are sets;
  their order carries no meaning. `normalizePosition` sorts them, and
  `samePosition` compares two positions as states.
- **Unknown fields are errors.** Every object is closed except `extensions`.

## Positions

A position describes a game at a **decision point**, where the game waits for
one player's choice. It holds everything the rules need to continue from
there, except the random number generator: shuffles after this point are the
engine's own. When the decision comes partway through an effect, the position
also says how it got there (see [Pending effects](#pending-effects)).

```json
{
  "format": "optcg-position",
  "version": "0.1",
  "turn": 5,
  "turnPlayer": "p1",
  "step": "main",
  "decider": "p1",
  "players": {
    "p1": {
      "leader": { "card": "OP01-001", "rested": false, "don": 1 },
      "characters": [
        {
          "id": "p1-card-12",
          "card": "OP01-016",
          "rested": true,
          "don": 0,
          "playedOnTurn": 3
        }
      ],
      "stage": null,
      "hand": [{ "id": "p1-card-3", "card": "OP01-025" }],
      "deck": [{ "id": "p1-card-40", "card": "ST01-012" }],
      "life": [
        { "id": "p1-card-21", "card": "OP01-006", "faceUp": true },
        { "id": "p1-card-22", "card": "OP01-013" }
      ],
      "trash": [],
      "don": { "deck": 5, "active": 3, "rested": 1 }
    },
    "p2": {
      "leader": { "card": "ST02-001", "rested": true, "don": 0 },
      "characters": [],
      "stage": null,
      "hand": [{ "id": "p2-card-7", "card": "ST02-004" }],
      "deck": [{ "id": "p2-card-30", "card": "ST02-009" }],
      "life": [{ "id": "p2-card-45", "card": "ST02-010" }],
      "trash": [{ "id": "p2-card-9", "card": "ST02-013" }],
      "don": { "deck": 6, "active": 0, "rested": 4 }
    }
  },
  "battle": null,
  "trigger": null,
  "effects": [
    { "type": "power", "card": "p1-card-12", "amount": 2000, "until": 5 },
    {
      "type": "cannot-attack",
      "card": "p1-leader",
      "until": 6,
      "source": { "card": "ST02-004" }
    }
  ],
  "usedAbilities": [
    { "player": "p1", "card": "p1-card-12", "ability": "activate-main" }
  ],
  "turnFacts": { "p2": { "characterKoed": true } }
}
```

| Field           | Meaning                                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------------------------------- |
| `view`          | `"full"` (the default), or the seat whose view this is. See [views](#views-and-redaction).                        |
| `turn`          | Turn number, from 1.                                                                                              |
| `turnPlayer`    | Whose turn it is.                                                                                                 |
| `step`          | `mulligan`, `main`, `block`, `counter`, `trigger` or `game-over`.                                                 |
| `decider`       | Who must act now: the turn player in `main`, the defender in `block` and `counter`. `null` once the game is over. |
| `result`        | Only when `game-over`: `{ "winner": seat or null, "reason": "life" \| "deck-exhaustion" \| "time" }`.             |
| `timeLimit`     | `{ "turns": N }` when the match has a turn limit.                                                                 |
| `players`       | Each player's cards. See below.                                                                                   |
| `battle`        | The attack in progress, or `null`.                                                                                |
| `trigger`       | The Life card whose [Trigger] the decider is choosing to use, or `null`. Present exactly in the `trigger` step.   |
| `effects`       | Lasting effects. See [effects](#effects).                                                                         |
| `usedAbilities` | [Once Per Turn] abilities used this turn. See [ability uses](#ability-uses).                                      |
| `turnFacts`     | Per seat, things that happened this turn that cards ask about.                                                    |
| `extensions`    | Free-form data keyed by namespace. Readers may ignore it. See [extensions](#extensions).                          |

### Players

| Field        | Meaning                                                                                                              |
| ------------ | -------------------------------------------------------------------------------------------------------------------- |
| `leader`     | `{ card, rested, don }`. `don` counts DON!! given to it.                                                             |
| `characters` | Up to five `{ id, card, rested, don, playedOnTurn? }`. `playedOnTurn` is the turn it was played, which decides Rush. |
| `stage`      | `{ id, card, rested }` or `null`.                                                                                    |
| `hand`       | `{ id, card, revealedTo? }`.                                                                                         |
| `deck`       | Top first. `{ id, card, revealedTo? }`.                                                                              |
| `life`       | Top first. `{ id, card, faceUp?, revealedTo? }`.                                                                     |
| `trash`      | Oldest first. `{ id, card }`.                                                                                        |
| `don`        | `{ deck, active, rested }`: the DON!! deck and the cost area. Given DON!! are counted on the card they are given to. |
| `mulligan`   | Only in the `mulligan` step: `pending`, `keep` or `mulligan`.                                                        |

`revealedTo` lists the seats that know a hidden card, such as a deck's top card
an effect showed. It changes no rule, so an engine may ignore it.

### Battle

| Field               | Meaning                                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `attacker`          | The turn player's attacking Leader or Character.                                                                  |
| `target`            | The opponent's Leader or Character being attacked.                                                                |
| `attackBonus`       | Power added to the attacker for this battle only.                                                                 |
| `counterPower`      | Power the defender has added with Counters this battle.                                                           |
| `blockersDisabled`  | `true` when no Blocker may be activated this battle.                                                              |
| `defenderLeaderDon` | DON!! given to the defending Leader when the attack was declared, when that differs from now ([DON!! xN] checks). |
| `offeredAbilities`  | `{ card, ability }` pairs whose window in this battle has passed, whether used or declined.                       |

### Trigger

`{ id, card, faceUp?, resume? }`. The card has left the Life area and is in no
other zone until it resolves. `resume: { step, decider }` says where play goes
next when the Trigger was revealed outside a battle's damage step.

### Effects

An effect applies to a card (`card`: an instance id on the field) or to a
player (`player`: a seat), until the end of turn `until`. Any effect may name
its `source: { card, id? }`. Several effects of one type can apply at once.

| Type                               | Applies to | Fields                      | Meaning                                                                                 |
| ---------------------------------- | ---------- | --------------------------- | --------------------------------------------------------------------------------------- |
| `power`                            | card       | `amount`, `battle?`         | Power +/- `amount`. `battle: true` also ends it when this battle ends.                  |
| `base-power`                       | card       | `value`, `battle?`          | Base power becomes `value`. The highest active one applies.                             |
| `cost`                             | card       | `amount`                    | Cost +/- `amount`.                                                                      |
| `keyword`                          | card       | `keyword`                   | Gains `Blocker`, `Rush`, `Rush: Character`, `Banish`, `Unblockable` or `Double Attack`. |
| `can-attack-active`                | card       |                             | Can attack active Characters.                                                           |
| `cannot-attack`                    | card       |                             | Cannot attack.                                                                          |
| `cannot-attack-characters`         | card       | `maxBaseCost`               | Cannot attack Characters with base cost `maxBaseCost` or less.                          |
| `cannot-rest`                      | card       |                             | Cannot be rested.                                                                       |
| `stays-rested`                     | card       |                             | Does not become active in the refresh phase.                                            |
| `blocker-disabled`                 | card       |                             | Cannot activate [Blocker].                                                              |
| `ko-immune`                        | card       | `scope`                     | Cannot be K.O.'d in `battle`, by `effects`, or by `opponent-effects`.                   |
| `attack-tax`                       | card       | `handCards`                 | Attacking with it costs `handCards` cards from hand.                                    |
| `negated`                          | card       |                             | Its effects are negated. May name a card off the field: [On K.O.] checks it.            |
| `attributes`                       | card       | `attributes`                | Gains these attributes.                                                                 |
| `cannot-play-characters`           | player     | `minCost?`                  | Cannot play Characters (with cost `minCost` or more).                                   |
| `cannot-play-from-hand`            | player     |                             | Cannot pay to play cards from hand.                                                     |
| `cannot-draw-by-effect`            | player     |                             | Cannot draw cards by effects.                                                           |
| `cannot-activate-don-by-character` | player     |                             | Character effects cannot set their DON!! active.                                        |
| `on-play-negated`                  | player     |                             | Their [On Play] effects are negated.                                                    |
| `cannot-attack-leaders`            | player     |                             | Cannot attack Leaders.                                                                  |
| `cannot-life-to-hand`              | player     |                             | Cannot add Life cards to hand.                                                          |
| `play-discount`                    | player     | `name`, `minCost`, `amount` | The next card named `name` with cost `minCost` or more costs `amount` less this turn.   |

### Ability uses

`{ player, card?, cardNumber?, ability }`: `player` has used this [Once Per
Turn] ability this turn. `card` scopes the use to one instance, `cardNumber` to
every copy of a card, and neither to the player. The core abilities are the
printed timings `activate-main`, `on-opponent-attack`, `on-block` and
`end-of-your-turn`; an engine names others with an
[extension value](#extensions).

### Turn facts

Per seat, all optional: `characterKoed` (one of their Characters was K.O.'d),
`handTrashedByEffect` (an effect trashed a card from their hand),
`leaderBattledCharacter` (their Leader battled an opponent's Character), and
`maxEventCost` (the highest cost among Events they activated).

### Pending effects

A decision can come partway through an effect: a target, a mode, an order, a
cost. What is left of the effect is in the card's text, which the format does
not describe. So a position mid-effect carries `pending`, which says how the
game got there:

```jsonc
"pending": {
  "from": {/* the last position with nothing pending */},
  "actions": [
    { "player": "p1", "action": { "type": "activate", "card": "p1-card-12" } },
    { "player": "p1", "action": { "type": "choose", "option": { "kind": "card", "card": "p1-card-31" } } }
  ]
}
```

- `from` is the last position before this one with no `pending`.
- `actions` lists every decision since `from`, with the seat that made it, as
  in a game record.
- `shuffles`, present when a shuffle happened since `from`, lists each one as a
  game record does.

The rest of the position is the board as it stands now: zones, DON!!, and the
effects applied so far. A dataset can read it directly. But **the replay
defines the position**: import `from`, play `actions`, deal `shuffles`. A
reader that resumes must check that the replay reaches this board. `decider`
is whoever the effect asks, and `step` is the step the effect happens in.

An engine that implements the cards involved can resume the game. One that
does not can still read the board. A redacted view keeps `pending` as `{}`:
it says an effect is resolving, without the replay, whose earlier position and
choices would show hidden cards.

### Views and redaction

A full view shows every card. A seat's view, made by `redactPosition`, replaces
each card that seat cannot see with `card: null` and an id of the form
`hidden-<seat>-<zone>-<n>`, because an id can give a card away. It hides the
opponent's hand, both decks, face-down Life cards, and the opponent's
face-down Trigger card, except for cards `revealedTo` that seat. It drops
`extensions`, any ability use naming a hidden card, and a pending effect's
replay. A redacted view cannot
be imported into an engine: it is for showing a player, or an agent, what they
know.

### Validity

Beyond its shape (the JSON Schema), a valid position has:

- every instance id used once;
- no `null` card outside a redacted view;
- `mulligan` on both players exactly in the `mulligan` step;
- `decider` null exactly when `step` is `game-over`, and `result` present then;
- the turn player deciding in `main`, the defender in `block` and `counter`,
  unless an effect is pending;
- a `battle` in `block` and `counter`, and none in `mulligan`;
- a `trigger` exactly in the `trigger` step;
- an attacker belonging to the turn player and a target to the opponent, both
  on the field;
- effects naming a card on the field (`negated` and extension effects may name
  any card), `until` no earlier than `turn`, and `battle: true` only during a
  battle;
- when an effect is pending, `from` and `actions` in a full view and none of
  `from`, `actions` or `shuffles` in a redacted one, with `from` a valid full
  view.

`validatePosition` returns these problems; `parsePosition` throws them. That
a pending effect's replay reaches the board takes an engine to check.

## Actions

An action names what a player does by the cards involved.

| Action                                               | Meaning                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------- |
| `{ "type": "mulligan", "decision": "keep" }`         | Keep or redraw the opening hand (`keep` or `mulligan`).                   |
| `{ "type": "play", "card": id }`                     | Play a card from hand.                                                    |
| `{ "type": "attach-don", "target": id }`             | Give one active DON!! to a Leader or Character.                           |
| `{ "type": "activate", "card": id }`                 | Activate a card's [Activate: Main], or a [Main] Event from hand.          |
| `{ "type": "attack", "attacker": id, "target": id }` | Declare an attack.                                                        |
| `{ "type": "block", "blocker": id }`                 | Activate [Blocker].                                                       |
| `{ "type": "counter", "card": id, "target"?: id }`   | Use a Character's Counter from hand, on `target` if not the one attacked. |
| `{ "type": "counter-event", "card": id }`            | Activate a [Counter] Event.                                               |
| `{ "type": "trigger", "choice": "activate" }`        | Use or skip (`skip`) the revealed [Trigger].                              |
| `{ "type": "choose", "option": choice }`             | Answer a choice an effect asks for.                                       |
| `{ "type": "pass" }`                                 | End the main phase, or decline to block or counter.                       |

A `choose` option is one of:

| Choice                                        | Meaning                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `{ kind: "card", card, via?, amount? }`       | Select a card.                                                                             |
| `{ kind: "skip" }`                            | Select nothing, or decline an optional effect.                                             |
| `{ kind: "confirm", choice }`                 | `apply`, `done` or `activate`.                                                             |
| `{ kind: "mode", mode, card? }`               | A branch of a modal effect. `mode` is named by the engine's card program.                  |
| `{ kind: "cost", cost }`                      | Pick a cost.                                                                               |
| `{ kind: "position", position }`              | `top` or `bottom`.                                                                         |
| `{ kind: "resource", resource }`              | Pay with the `leader` or with `don`.                                                       |
| `{ kind: "don-return-count", count }`         | How many DON!! to return.                                                                  |
| `{ kind: "don-return", pool, card? }`         | Return a DON!! from `active`, `rested` or `attached` (to `card`).                          |
| `{ kind: "face-down", player, position, of }` | Pick the `position`-th of `of` face-down cards in `player`'s hand.                         |
| `{ kind: "order", cards, split? }`            | Put `cards` in this order; `split` of them go to the first destination when there are two. |

`mode` values come from the engine's card programs, so they are the one part of
an action that need not mean the same thing in another engine.

## Game records

```json
{
  "format": "optcg-game",
  "version": "0.1",
  "players": {
    "p1": { "leader": "OP01-001", "deck": ["OP01-016", "OP01-025"] },
    "p2": { "leader": "ST02-001", "deck": ["ST02-004", "ST02-009"] }
  },
  "firstPlayer": "p1",
  "shuffles": {
    "p1": [["p1-card-2", "p1-card-1"]],
    "p2": [["p2-card-1", "p2-card-2"]]
  },
  "actions": [
    { "player": "p1", "action": { "type": "mulligan", "decision": "keep" } }
  ]
}
```

- `players.<seat>.deck` is the main deck. Deck card `i` (from 0) is instance
  `<seat>-card-<i+1>`, so the list defines every id in the game. Leader rules
  that put a card into play at the start still apply.
- `shuffles.<seat>` lists every shuffle of that player's cards, in the order it
  happened, each as the shuffled cards' ids top first. The first is the opening
  shuffle, whose first five cards are the opening hand. Replaying the record
  means dealing each shuffle exactly as written.
- `actions` lists every decision in order, with the seat that made it.
- `result`, when the game finished: `{ winner, reason }`.
- `timeLimit`, as in a position.

**Known gap:** randomness other than shuffles, such as a card picked at random
from a hand, is not recorded yet. `exportGameRecord` reports the steps where it
happened (`unrecordedRandomness`), and keeps its seed under
`extensions["open-optcg"]` so this engine can still replay them.

## Conformance cases

```jsonc
{
  "format": "optcg-case",
  "version": "0.1",
  "id": "rush/played-this-turn",
  "description": "A Character played this turn cannot attack without Rush",
  "position": {/* a position */},
  "legalActions": [/* actions */],
  "after": { "action": {/* one of them */}, "position": {/* what follows */} },
}
```

`legalActions` is compared as a set: an engine passes when it offers exactly
these actions in `position`. An `order` choice in the set stands for every
ordering of its cards. `after`, when present, says that taking `action` leads
to `position`, compared with `samePosition`; cases should not pick an action
that shuffles, since the position does not fix the outcome. `id` matches
`^[a-z0-9][a-z0-9._/-]*$`, so a suite can be a directory of files.

## Extensions

Two mechanisms, with different rules:

- **`extensions`** (on positions, records and cases) maps a namespace, such as
  `"open-optcg"`, to any JSON. It carries data that changes no rule:
  provenance, annotations, engine hints. Readers may ignore it.
- **Extension values**, written `<namespace>:<name>`, can stand in for an
  effect `type` or an `ability`. They carry rule state the core vocabulary
  lacks. A reader that does not understand one **must reject the document**,
  since ignoring it would change the game. An extension effect may carry
  fields of its own.

The Open OPTCG engine uses `open-optcg:remembered-target` (an effect: the card
an ability chose earlier this turn), and for abilities `open-optcg:reaction`,
`open-optcg:leader-watcher`, `open-optcg:don-returned-reaction`,
`open-optcg:don-return`, `open-optcg:replacement` and
`open-optcg:key/<key>`.

## Versioning

`version` is exact: a v0.1 reader rejects any other version, and rejects
unknown fields. A version adds vocabulary by adding optional fields or values,
so documents that do not use them stay valid under the next version.

## What v0 leaves out

Some states have no vocabulary yet, and the reference exporter refuses them,
naming the reason, rather than drop anything. Among them:

- delayed effects due at the end of a turn or the start of the next (extra
  turns, DON!! set active or added later, scheduled card programs);
- a face-up flag left on a card outside the Life area;
- a pending effect whose replay drew on randomness other than a shuffle, such
  as a card picked at random from a hand.

Game records have no such gap except the last: they replay every decision.
