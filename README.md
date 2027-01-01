# Open OPTCG

A deterministic, rules-accurate engine for the One Piece Card Game and an AI
opponent built on top of it.

## Play

- **Browser**: <https://daavoo.github.io/open-optcg/>. No install, no account,
  no server; the engine and the AI run on your machine.
- **Terminal**: `pnpm play` from a checkout.
- **Your own client or bot**: the `open-optcg-server` binaries on
  [Releases](https://github.com/daavoo/open-optcg/releases) speak line-delimited
  JSON over stdin/stdout (schema in
  [`packages/protocol/protocol-schema-v1.json`](packages/protocol/protocol-schema-v1.json)),
  and the `open-optcg` / `open-optcg-model` npm packages embed the engine and
  the learned opponent in JavaScript.

## How it is built

The engine is a state machine that stops at every decision: it owns legality
and transitions, and the caller (a person, a policy, a model) picks one
`actionId` from `legalActions`. Nothing advances on its own, so every game
replays from its seed and its action list.

```
rust/                   the rules kernel, scorer and search (native, Node via napi, browser via WASM)
packages/engine-core    TypeScript API over the Rust kernel; card programs in src/mechanics/
packages/cards          card records and their derived rules (no printed text)
packages/decks          deck lists and provenance
packages/agents         AI opponents: rules policies, the learned scorer, an LLM agent for evaluation
packages/web            the browser app
packages/ladder         the hosted app's Cloudflare Worker: casual and ranked play, the public ladder
packages/cli            terminal play
ml/                     training for the learned opponent (PyTorch, over the Rust env)
tools/                  build, data, benchmark and analysis scripts
test/                   the suite; test/support/ is the scenario builder
```

## Develop

Requires Node 22+, pnpm and a Rust toolchain (with `wasm-bindgen-cli` for the
browser build).

```sh
pnpm install
pnpm rust:build          # native + WASM engine, mechanics bundle, compact assets
pnpm test:card ST35      # one deck's card tests
pnpm test:engine         # kernel tests
pnpm web:build           # the browser app into dist/
```

CI runs the full gate (`pnpm verify`, `pnpm verify:browser`, `cargo test`).
Training lives in [`ml/`](ml/README.md).

Rules CI enforces, and that are easy to trip over:

- **No printed card text or card art in the repo or the releases.** Card
  records carry a derived `rules` block; the text and images are fetched
  locally (`pnpm assets:download`) and are gitignored.
- **Never hand-edit `generated*.ts`.** They come out of `pnpm reference:fetch`
  and `pnpm reference:audit`.
- **Every printed clause of a card has a test** that declares it with
  `covers("OP17-042", "[On Play]")`; `pnpm coverage:clauses` lists the gaps.
  Build positions with `test/support/`, never by editing `GameState` by hand.
- **No `Math.random` or wall-clock reads in the engine.** Randomness comes from
  the seeded engine RNG.

## Found a bug?

1. Click **Export trace** in the game's buttons bar. It captures the exact game.
2. [Open an issue](https://github.com/daavoo/open-optcg/issues/new/choose) and
   attach it, explaining what went wrong.
3. If you can code, or drive a coding agent, go for the fix and send a pull
   request.

## Why this exists

> TLDR: Because I can build it and it's fun to build.

I love the in-person experience of playing the One Piece Card Game. I do not
want to replace it with an online alternative (there are lots of other games
designed and distributed for online audiences).

However, sometimes it's hard to find a local tournament that matches your
schedule or travel options. As someone who likes the game, I want a way to test
new decks and cards, practice a deck, and enjoy the game beyond local
tournaments.

_Any_ existing option I could find (happy to be proved wrong and pointed to a
project I've missed) either:

- is _closed_ source.
- requires every new version to be downloaded and installed.
- is oriented towards human-vs-human online play and/or doesn't support playing
  against AI.

> I totally understand why someone (actually lots of people) could be completely
> fine with the 3 items above; those are just issues for me.

So I built this open source alternative that:

- Focuses on practicing against AI. The intention is NOT to replace the
  human-vs-human experience of the original game with an online replica.
- Can be collectively improved and expanded.

## License and trademarks

The code is MIT licensed. See [LICENSE](LICENSE).

Open OPTCG is an unofficial, non-commercial fan project, not affiliated with or
endorsed by Bandai Namco Entertainment or any rights holder. One Piece Card
Game trademarks, card text and artwork belong to their owners and are not
covered by that license. This repository, the hosted app and the releases
contain no card art and no printed card text.
