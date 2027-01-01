# Casual and ranked play

The hosted app at its own Cloudflare address: a player picks their deck and
plays the learned model, dealt at random from a short list of meta Leaders.

- **Casual** is dealt in the page. Nothing about the game leaves the browser;
  the page does not even read the ladder.
- **Ranked** is dealt by a Worker, which chooses the seed and the bot so
  neither can be shopped for. The finished game goes back to it, is rated at
  once, and is checked and published that night.

The game itself always runs in the browser, model included. The server never
plays a move.

## Pieces

| Piece                                  | What it does                                                        |
| -------------------------------------- | ------------------------------------------------------------------- |
| `packages/ladder/src/api.ts`           | The Worker's API: name, deal, report, table                         |
| `packages/ladder/migrations/`          | The D1 schema: players, bots, matches                               |
| `packages/ladder/opponents.json`       | The Leaders the bot is dealt; each plays its `defaultDeckId` build  |
| `packages/web/src/ladder.ts`           | Dealing, the player key, the clock, the API client                  |
| `packages/web/src/screens/ladder.ts`   | The lobby                                                           |
| `tools/build-ladder.ts`                | `pnpm ladder:build`: the page, art and config the Worker serves     |
| `tools/ladder-verify.ts`               | Whether one reported game replays to what was reported              |
| `tools/ladder-nightly.ts`              | `pnpm ladder:nightly`: verify, rebuild ratings, export dataset rows |
| `tools/ladder-opponents.ts`            | `pnpm ladder:opponents`: rewrite `opponents.json` from a benchmark  |
| `.github/workflows/ladder-deploy.yml`  | Build and deploy on every push to main                              |
| `.github/workflows/ladder-nightly.yml` | The nightly job and the Hugging Face upload                         |

## What is stored

A player is the sha256 of 32 random bytes their browser made and keeps in
`localStorage`. The key itself is never sent anywhere but the `Authorization`
header, and never stored. Beside that hash: a name they typed, a four-digit
tag so two people can share a name, their rating and record, and the day they
joined. No email, no IP address (Cloudflare's rate limiter sees it and this
database does not), no account.

A ranked match holds its seed, both decks, the reported actions and result,
and the times it was dealt and reported (for the clock check). Once the
nightly job has published it, the seed, the actions and the human's deck are
dropped from D1; the row stays, with its result, because the ratings are
rebuilt from it.

**Forget me** deletes the player's row and their unpublished matches.

## What is published

One JSON line per verified game, in `data/<day>.jsonl` of the Hugging Face
dataset:

```json
{
  "id": "<fresh uuid>",
  "day": "2027-01-02",
  "model": "model-2027-01-01-2",
  "rules": { "rulesVersion": "…", "cardDataHash": "…", "programHash": "…" },
  "human": { "seat": "p1", "deck": { "id": "OP11-041#14" } },
  "bot": { "seat": "p2", "deck": "OP13-004#0", "pilot": "scorer" },
  "seed": "ranked-…",
  "startingPlayer": "p2",
  "actions": ["r0:mulligan:keep", "…"],
  "ending": "engine",
  "winner": "p1"
}
```

No name, no player id, no match id: nothing links two rows to one person
except what the game itself carries. A deck the player built is published in
full (`leader`, `cards`, `format`), and an unusual list can tie one person's
games together; the consent box on the ranked screen says so. Rows are
shuffled within a night so their order says nothing either.

A row is the minimal trace: card ids and action ids, no printed text. It
replays exactly through `BrowserGameController.load` at the engine revision
its `rules` stamp names (a game of ~170 actions is ~6 KB of JSON).

## Ratings

Plain Elo, one update per game, applied the moment a game is reported (K = 32
for a person, 8 for a bot, everyone starting at 1500). Each (model release,
deck) is its own bot, so a new model starts fresh rather than inheriting a
number earned by different weights.

The nightly job then rebuilds every rating from the start, in the order the
games were dealt, without the games it rejected. Anyone can rebuild the same
table from the published rows plus the still-private recent ones.

A player is listed after 3 ranked games.

## What stops cheating, and what does not

There is no prize, so the aim is to leave no reason to cheat rather than to
catch it.

- The Worker deals the seed and the bot. A player has one game open at a time:
  dealing a second forfeits the first.
- A game not reported within 50 minutes is a loss, and so are a concession, a
  timeout and closing the tab.
- Every reported game is replayed each night: every action must be one the
  engine offered, the turn order one the roll allowed, a built deck legal, and
  the ending the one reported. A timeout must have taken at least the clock.
- Writes are rate limited per IP by Cloudflare.

Not checked: whether the bot's seat was played by the model. The page runs
both seats, so a modified client could play the bot's moves itself. A model
release picks the same move in the same position, so the nightly job could
rerun it at every bot decision with the same WASM build the page used (the
native build can differ in floating point on a near-tie); that is the next
check to add. A client can also read the seed, and with it its own deck order.

## The clock

Fifteen minutes for the human for the whole game, running only while the
decision is theirs. It lives in the page, not the engine, which must not read
the wall clock. The bot has no clock. The engine's own 20-turn limit still
applies.

## Setting it up (once)

You need a Cloudflare account (the free plan covers this) and a Hugging Face
account.

1. Create the database and the bucket:
   ```sh
   cd packages/ladder
   pnpm dlx wrangler@4 login
   pnpm dlx wrangler@4 d1 create open-optcg-ladder      # prints a database_id
   pnpm dlx wrangler@4 r2 bucket create open-optcg-models
   ```
2. In the GitHub repository settings:
   - secret `CLOUDFLARE_API_TOKEN`: a token with Workers Scripts, D1 and R2
     edit rights on the account
   - secret `CLOUDFLARE_ACCOUNT_ID`
   - variable `LADDER_D1_ID`: the `database_id` from step 1
   - secret `HF_TOKEN` (write) and variable `LADDER_HF_DATASET`, e.g.
     `open-optcg/ranked-games`, a dataset repository created on Hugging Face
     with its card and license
3. Run **Deploy ladder** from the Actions tab (it also runs on every push to
   main). The Worker's address is printed at the end; a custom domain is set in
   the Cloudflare dashboard.

## Running it locally

```sh
pnpm model:fetch
pnpm ladder:build --with-text        # plus --with-art=<dir> for card images
cd packages/ladder
pnpm dlx wrangler@4 d1 migrations apply open-optcg-ladder --local
key=$(node -p "require('../../dist/ladder-upload.json').key")
pnpm dlx wrangler@4 r2 object put "open-optcg-models/$key" --file ../../dist/learned-model.json --local
pnpm dlx wrangler@4 dev
```

## Changing the bots

`pnpm ladder:opponents <deck-standings.json> --top 8` rewrites
`opponents.json` from a `sys1.deck_standings` report. Which build of each
Leader the bot plays is `defaultDeckId`, the build `sys1.best_variants`
measured best, so a new best variant reaches the ladder on the next deploy
without touching the list.
