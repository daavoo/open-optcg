/**
 * Whether the compact encoding carries what `observe()` reports: plays rules
 * agent games over every pairing of the meta field and, at every decision,
 * compares each board, hand and Leader card's engine facts with the columns
 * `compactDecision` wrote for it. A field the model is meant to read and does
 * not shows up as "wrong"; a field with no column at all is counted so its
 * weight in real games is visible.
 *
 *   pnpm exec tsx ml/bridge/obs-audit.ts <games-per-pair> <out.json>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { compactDecision } from "@one-piece-sim/agents/scorer";
import {
  CARD_COUNTER_COLUMN,
  CARD_REFRESH_LOCK_COLUMN,
  CARD_REST_LOCK_COLUMN,
  ZONES,
} from "../../packages/agents/src/scorer/compact.js";
import type { GameObservation } from "@one-piece-sim/protocol";
import { playRulesGame } from "./rules-game.js";
import { resolveTrainingDeck } from "./decks.js";

const KEYWORDS = [
  "Blocker",
  "Rush",
  "Rush: Character",
  "Banish",
  "Unblockable",
  "Double Attack",
];
const games = Number(process.argv[2] ?? 1);
const out = process.argv[3] ?? "obs-audit.json";
const decks = readFileSync("ml/checkpoints/v49-eval/meta-field.txt", "utf8")
  .trim()
  .split("\n");
const rows = new Map(
  Object.keys(
    JSON.parse(readFileSync("ml/data/cards.json", "utf8")) as Record<
      string,
      unknown
    >,
  )
    .sort()
    .map((n, i) => [n, i]),
);

type Tally = {
  seen: number;
  interesting: number;
  wrong: number;
  example?: string;
};
const checks = new Map<string, Tally>();
const tally = (
  name: string,
  interesting: boolean,
  wrong: boolean,
  example: () => string,
) => {
  const t = checks.get(name) ?? { seen: 0, interesting: 0, wrong: 0 };
  t.seen += 1;
  if (interesting) t.interesting += 1;
  if (wrong) {
    t.wrong += 1;
    t.example ??= example();
  }
  checks.set(name, t);
};

// Field census: how often each observation path carries a non-default value.
const fields = new Map<string, { present: number; informative: number }>();
const informative = (v: unknown) =>
  !(
    v === undefined ||
    v === null ||
    v === false ||
    v === 0 ||
    v === "" ||
    (Array.isArray(v) && v.length === 0)
  );
function census(value: unknown, path: string) {
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 60)) census(item, `${path}[]`);
    if (value.length === 0) note(path, value);
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) census(v, `${path}.${k}`);
    return;
  }
  note(path, value);
}
function note(path: string, value: unknown) {
  if (path.startsWith(".legalActions") || path.startsWith(".publicEvents"))
    return;
  const f = fields.get(path) ?? { present: 0, informative: 0 };
  f.present += 1;
  if (informative(value)) f.informative += 1;
  fields.set(path, f);
}

let decisions = 0;
let decisionsHiding = 0;
const kinds = new Map<string, number>();
const modes = new Map<string, Set<string>>();
const bucketOf = (t: string) => {
  let h = 7;
  for (let i = 0; i < t.length; i += 1) h = (h * 31 + t.charCodeAt(i)) >>> 0;
  return h % 32;
};
function audit(obs: GameObservation, ownDeck: Record<string, number>) {
  decisions += 1;
  const before = [...checks.values()].reduce((s, t) => s + t.wrong, 0);
  for (const a of obs.legalActions)
    if (a.type === "resolve-effect") {
      kinds.set(a.option.kind, (kinds.get(a.option.kind) ?? 0) + 1);
      if (a.option.kind === "mode") {
        const b = String(bucketOf(a.option.mode));
        (modes.get(b) ?? modes.set(b, new Set()).get(b)!).add(a.option.mode);
      }
    }
  census(obs, "");
  const enc = compactDecision(obs, obs.legalActions, rows, { ownDeck });
  const { self, opponent } = obs;
  const turn = obs.turn;
  const offset = {
    myBoard: 1 + self.hand.length,
    opBoard:
      1 + self.hand.length + self.board.length + (self.stage ? 1 : 0) + 1,
  };
  const side = (cards: typeof self.board, start: number, who: string) => {
    cards.forEach((c, i) => {
      const r = enc.cards[start + i]!;
      const col = (n: number) => r[2 + n]!;
      if (r[0] !== rows.get(c.cardNumber))
        throw new Error("token order mismatch");
      const where = () =>
        `${who} ${c.cardNumber} turn ${turn} sick=${!!c.summoningSick}`;
      const lock =
        c.cannotAttackUntilTurn !== undefined &&
        c.cannotAttackUntilTurn >= turn;
      tally(
        `${who} board: effects negated`,
        !!c.negated,
        (c.negated ? 1 : 0) !== col(6),
        where,
      );
      tally(
        `${who} board: cannot-attack lock`,
        lock,
        (lock ? 1 : 0) !== col(5),
        where,
      );
      tally(
        `${who} board: cost change`,
        c.currentCost !== c.cost,
        c.currentCost - c.cost !== col(7),
        where,
      );
      tally(
        `${who} board: power`,
        c.currentPower !== c.power,
        Math.abs(c.currentPower / 1000 - col(0)) > 1e-6,
        where,
      );
      tally(
        `${who} board: DON!! given`,
        c.attachedDon > 0,
        c.attachedDon !== col(1),
        where,
      );
      tally(
        `${who} board: rested`,
        c.rested,
        (c.rested ? 1 : 0) !== col(3),
        where,
      );
      const left = (until: number | undefined) =>
        Math.min(4, Math.max(0, (until ?? turn - 1) - turn + 1));
      tally(
        `${who} board: rest lock`,
        left(c.cannotRestUntilTurn) > 0,
        left(c.cannotRestUntilTurn) !== col(CARD_REST_LOCK_COLUMN),
        where,
      );
      tally(
        `${who} board: refresh lock`,
        left(c.cannotRefreshUntilTurn) > 0,
        left(c.cannotRefreshUntilTurn) !== col(CARD_REFRESH_LOCK_COLUMN),
        where,
      );
      tally(
        `${who} board: summoning sick`,
        !!c.summoningSick,
        (c.summoningSick ? 1 : 0) !== col(4),
        where,
      );
      tally(
        `${who} board: keywords`,
        c.effectiveKeywords.length > 0,
        KEYWORDS.some(
          (k, j) =>
            (c.effectiveKeywords.includes(k as never) ? 1 : 0) !== col(14 + j),
        ),
        where,
      );
      // Fields with no column at all: count how often they carry something.
      tally(`${who} board: can block now (no column)`, c.blocker, false, where);
      tally(
        `${who} board: could attack now (no column)`,
        c.couldAttack,
        false,
        where,
      );
      tally(
        `${who} board: forced to attack (no column)`,
        (c.attacksActiveUntilTurn ?? -1) >= turn,
        false,
        where,
      );
    });
  };
  side(self.board, offset.myBoard, "my");
  side(opponent.board, offset.opBoard, "their");
  self.hand.forEach((c, i) => {
    const r = enc.cards[1 + i]!;
    const where = () => `${c.cardNumber} turn ${turn}`;
    tally(
      "my hand: cost change",
      c.currentCost !== c.cost,
      c.currentCost - c.cost !== r[2 + 7],
      where,
    );
    tally(
      "my hand: counter change",
      c.currentCounter !== c.counter,
      Math.abs(
        (c.currentCounter - c.counter) / 1000 - r[2 + CARD_COUNTER_COLUMN]!,
      ) > 1e-6,
      where,
    );
  });
  for (const [who, l, start] of [
    ["my", self.leader, 0],
    ["their", opponent.leader, offset.opBoard - 1],
  ] as const) {
    const r = enc.cards[start]!;
    tally(
      `${who} leader: power`,
      l.currentPower !== l.power,
      Math.abs(l.currentPower / 1000 - r[2]!) > 1e-6,
      () => l.cardNumber,
    );
    tally(
      `${who} leader: keywords`,
      l.effectiveKeywords.length > 0,
      KEYWORDS.some(
        (k, j) =>
          (l.effectiveKeywords.includes(k as never) ? 1 : 0) !== r[2 + 14 + j],
      ),
      () => l.cardNumber,
    );
  }
  // Zones the model gets as tokens: one count check per zone.
  const count = (zone: string) =>
    enc.cards
      .filter((r) => r[1] === ZONES.indexOf(zone))
      .reduce((s, r) => s + r[2 + 8]!, 0);
  tally(
    "my trash: card count",
    self.trash.length > 0,
    count("my-trash") !== self.trash.length,
    () => `turn ${turn}`,
  );
  tally(
    "their trash: card count",
    opponent.trash.length > 0,
    count("op-trash") !== opponent.trash.length,
    () => `turn ${turn}`,
  );
  const upMine = self.life.filter((e) => e.faceUp && e.cardNumber).length;
  const upTheirs = opponent.life.filter((e) => e.faceUp && e.cardNumber).length;
  tally(
    "my face-up Life",
    upMine > 0,
    count("my-life-up") !== upMine,
    () => `turn ${turn}`,
  );
  tally(
    "their face-up Life",
    upTheirs > 0,
    count("op-life-up") !== upTheirs,
    () => `turn ${turn}`,
  );
  if ([...checks.values()].reduce((s, t) => s + t.wrong, 0) > before)
    decisionsHiding += 1;
}

const deckList = (id: string) => {
  const list: Record<string, number> = {};
  for (const n of resolveTrainingDeck(id).cards) list[n] = (list[n] ?? 0) + 1;
  return list;
};

let played = 0;
for (const a of decks)
  for (const b of decks) {
    if (a === b) continue;
    for (let g = 0; g < games; g += 1) {
      const lists = { p1: deckList(a), p2: deckList(b) };
      await playRulesGame(
        a,
        b,
        `audit-${played}`,
        `obs-audit-${played}`,
        (obs, chosen) => {
          if (obs.legalActions.length > 1) audit(obs, lists[obs.viewer]);
          return chosen;
        },
      );
      played += 1;
    }
  }

writeFileSync(
  out,
  JSON.stringify(
    {
      games: played,
      decisions,
      decisionsHiding,
      kinds: Object.fromEntries(kinds),
      modeBuckets: Object.fromEntries([...modes].map(([b, m]) => [b, [...m]])),
      checks: Object.fromEntries(checks),
      fields: Object.fromEntries([...fields].sort()),
    },
    null,
    1,
  ),
);
console.log(`${played} games, ${decisions} decisions -> ${out}`);
