import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cardRegistry } from "@one-piece-sim/cards";
import { buildMechanicsBundle } from "./export-mechanics-bundle.js";

interface PrintedTextCard {
  name?: string;
  effect?: string;
  trigger?: string;
}

interface PrintedTextFile {
  cards: Record<string, PrintedTextCard>;
}

const KNOWN_MARKERS = new Set([
  "On Play",
  "On K.O.",
  "Activate: Main",
  "When Attacking",
  "When Blocking",
  "On Block",
  "On Your Opponent's Attack",
  "On Opponent's Attack",
  "End of Your Turn",
  "End of Turn",
  "On Your Turn",
  "Your Turn",
  "Opponent's Turn",
  "Once Per Turn",
  "Main",
  "Counter",
  "Trigger",
  "Blocker",
  "Rush",
  "Rush: Character",
  "Banish",
  "Double Attack",
  "Unblockable",
  "DON!! x1",
  "DON!! x2",
  "DON!! x3",
  "DON!! x4",
  "DON!! x5",
  "DON!! -1",
  "DON!! -2",
  "DON!! -3",
  "DON!! -4",
  "DON!! -5",
  "DON!! -6",
  "DON!! -7",
  "DON!! -8",
  "DON!! -9",
  "DON!! -10",
  "DON!! −1",
  "DON!! −2",
  "DON!! −3",
  "DON!! −4",
  "DON!! −5",
  "DON!! −6",
  "DON!! −7",
  "DON!! −8",
  "DON!! −9",
  "DON!! −10",
]);

function collectAstAtoms(
  node: unknown,
  strings: Set<string>,
  numbers: Set<number>,
  keys: Set<string>,
  nonJson: string[],
  path: string,
): void {
  if (node === null || typeof node === "boolean") return;
  if (typeof node === "string") {
    strings.add(node);
    return;
  }
  if (typeof node === "number") {
    if (!Number.isFinite(node)) nonJson.push(`${path}: non-finite number`);
    numbers.add(node);
    numbers.add(Math.abs(node));
    return;
  }
  if (typeof node === "function") {
    nonJson.push(`${path}: function`);
    return;
  }
  if (typeof node !== "object") {
    nonJson.push(`${path}: unsupported ${typeof node}`);
    return;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      collectAstAtoms(
        node[i],
        strings,
        numbers,
        keys,
        nonJson,
        `${path}[${i}]`,
      );
    }
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (value === undefined) continue;
    keys.add(key);
    collectAstAtoms(value, strings, numbers, keys, nonJson, `${path}.${key}`);
  }
}

function indexByCard(bundle: ReturnType<typeof buildMechanicsBundle>) {
  const byCard = new Map<string, unknown[]>();
  const add = (cardNumber: string, node: unknown) => {
    const list = byCard.get(cardNumber) ?? [];
    list.push(node);
    byCard.set(cardNumber, list);
  };
  for (const entries of Object.values(bundle.mechanics)) {
    for (const [cardNumber, program] of entries) add(cardNumber, program);
  }
  for (const row of bundle.staticAbilities) add(row.cardNumber, row);
  for (const row of bundle.removalImmunities) add(row.cardNumber, row);
  for (const row of bundle.reactionRules) add(row.cardNumber, row);
  for (const row of bundle.donReturnedReactions) add(row.cardNumber, row);
  return byCard;
}

// Cards whose printed wording intentionally diverges from AST literals due to Q&A, deck rules, or name aliases.
const ALLOWLIST: ReadonlyMap<string, string> = new Map([
  ["EB02-016", "rules alias [Tony Tony.Chopper] stored in card metadata"],
  ["EB02-024", "rules alias [Usopp] stored in card metadata"],
  [
    "EB04-038",
    "rules aliases [Trafalgar Law]/[Donquixote Rosinante] stored in card metadata",
  ],
  ["OP11-065", "excludes self via excludeSelf"],
  ["OP13-079", "deckbuilding rule for {Mary Geoise} handled at setup"],
  ["OP17-044", "taunt target [Captain John] encoded via taunt field"],
  ["OP18-045", "rules alias [Sanji] stored in card metadata"],
  ["P-027", "rules alias [Franky] stored in card metadata"],
  ["P-117", "deckbuilding rule for {East Blue} handled in cards/decks"],
  ["P-162", "rules alias [Sanji] stored in card metadata"],
  ["ST37-001", "deckbuilding rule for {Alabasta} handled in cards/decks"],
]);

function main(): void {
  const strict = process.argv.includes("--strict");
  const printedPath = resolve(
    process.cwd(),
    "packages/cards/printed-text.json",
  );
  const bundle = buildMechanicsBundle();
  const nonJson: string[] = [];
  collectAstAtoms(bundle, new Set(), new Set(), new Set(), nonJson, "bundle");

  if (nonJson.length > 0) {
    console.error(`JSON purity failures (${nonJson.length}):`);
    for (const issue of nonJson.slice(0, 20)) console.error(`  - ${issue}`);
    process.exit(1);
  }

  if (!existsSync(printedPath)) {
    console.log(
      "packages/cards/printed-text.json not present; JSON purity passed, skipping Bandai text parity checks.",
    );
    process.exit(strict ? 1 : 0);
  }

  const printed = JSON.parse(
    readFileSync(printedPath, "utf8"),
  ) as PrintedTextFile;
  const byCard = indexByCard(bundle);

  let checked = 0;
  const qualifierIssues: string[] = [];
  const numericIssues: string[] = [];
  const bracketIssues: string[] = [];

  for (const cardNumber of [...cardRegistry.keys()].sort()) {
    const textEntry = printed.cards[cardNumber];
    const nodes = byCard.get(cardNumber);
    if (!textEntry || !nodes || nodes.length === 0) continue;
    const text = [textEntry.effect ?? "", textEntry.trigger ?? ""]
      .filter(Boolean)
      .join("\n");
    if (!text) continue;
    checked += 1;

    const strings = new Set<string>();
    const numbers = new Set<number>();
    const keys = new Set<string>();
    collectAstAtoms(nodes, strings, numbers, keys, [], cardNumber);
    const allStrings = [...strings];

    const record = (bucket: string[], detail: string) => {
      if (ALLOWLIST.has(cardNumber)) return;
      bucket.push(`${cardNumber}: ${detail}`);
    };

    // 1. Qualifier parity
    const isDonReturnedCard = bundle.donReturnedReactions.some(
      (reaction) => reaction.cardNumber === cardNumber,
    );
    if (
      text.includes("[Once Per Turn]") &&
      !isDonReturnedCard &&
      !strings.has("once-per-turn") &&
      !keys.has("oncePerTurn") &&
      !keys.has("mandatoryOncePerTurn") &&
      !keys.has("oncePerTurnKey")
    ) {
      record(
        qualifierIssues,
        "printed [Once Per Turn] missing OPT marker in AST",
      );
    }

    const donXMatch = /\[DON!! x(\d+)\]/.exec(text);
    if (donXMatch) {
      const needed = Number(donXMatch[1]);
      const hasDonRef =
        strings.has("attached-don") ||
        strings.has("source-attached-don") ||
        strings.has("leader-attached-don") ||
        keys.has("sourceAttachedDon") ||
        keys.has("minAttachedDon") ||
        keys.has("leaderDon") ||
        keys.has("leaderAttachedDon") ||
        keys.has("donRequirement");
      if (!hasDonRef || !numbers.has(needed)) {
        record(
          qualifierIssues,
          `printed [DON!! x${needed}] missing matching AST check`,
        );
      }
    }

    const ownTurnByTiming =
      bundle.mechanics.onPlay.some(([n]) => n === cardNumber) ||
      bundle.mechanics.onEndOfYourTurn.some(([n]) => n === cardNumber) ||
      bundle.mechanics.onStartOfYourTurn.some(([n]) => n === cardNumber) ||
      bundle.mechanics.whenAttacking.some(([n]) => n === cardNumber) ||
      bundle.mechanics.activateMain.some(([n]) => n === cardNumber);
    if (text.includes("[Your Turn]")) {
      const hasTurn =
        ownTurnByTiming ||
        strings.has("is-own-turn") ||
        strings.has("is-source-owner-turn") ||
        strings.has("own-turn") ||
        keys.has("ownTurn") ||
        keys.has("yourTurnOnly") ||
        strings.has("own");
      if (!hasTurn) {
        record(
          qualifierIssues,
          "printed [Your Turn] missing own-turn marker in AST",
        );
      }
    }
    if (text.includes("[Opponent's Turn]")) {
      const hasOppTurn =
        strings.has("opponent-turn") ||
        strings.has("opponent") ||
        keys.has("opponentTurn") ||
        keys.has("opponentTurnOnly") ||
        strings.has("is-own-turn") ||
        strings.has("is-source-owner-turn");
      if (!hasOppTurn) {
        record(
          qualifierIssues,
          "printed [Opponent's Turn] missing opponent-turn marker in AST",
        );
      }
    }

    // 2. Numeric literal parity (power deltas, draw counts, look-at counts)
    for (const m of text.matchAll(/[+\-−](\d{1,2}000)\b/g)) {
      const amount = Number(m[1]);
      if (!numbers.has(amount)) {
        record(
          numericIssues,
          `printed power delta ${m[0]} missing ${amount} in AST`,
        );
      }
    }
    for (const m of text.matchAll(/\bDraw (\d+)\b/g)) {
      const count = Number(m[1]);
      if (!numbers.has(count)) {
        record(numericIssues, `printed "${m[0]}" missing ${count} in AST`);
      }
    }
    for (const m of text.matchAll(/\bLook at (\d+) cards?\b/g)) {
      const count = Number(m[1]);
      if (!numbers.has(count)) {
        record(numericIssues, `printed "${m[0]}" missing ${count} in AST`);
      }
    }

    // 3. Bracket parity ({Type} and non-marker [Name])
    for (const m of text.matchAll(/\{([^{}]+)\}/g)) {
      const token = m[1]!.trim();
      if (!allStrings.some((s) => s.includes(token))) {
        record(
          bracketIssues,
          `printed type {${token}} missing from AST strings`,
        );
      }
    }
    for (const m of text.matchAll(/\[([^[\]]+)\]/g)) {
      const token = m[1]!.trim();
      if (KNOWN_MARKERS.has(token) || /^DON!!\s*[x\-−]\d+$/.test(token))
        continue;
      if (token.startsWith("Rush")) continue;
      if (!allStrings.some((s) => s.includes(token))) {
        record(
          bracketIssues,
          `printed name [${token}] missing from AST strings`,
        );
      }
    }
  }

  console.log(
    `Audited ${checked} cards with printed text and AST registrations.`,
  );
  console.log(
    `Issues: qualifier=${qualifierIssues.length}, numeric=${numericIssues.length}, bracket=${bracketIssues.length}`,
  );
  for (const [label, list] of [
    ["qualifier", qualifierIssues],
    ["numeric", numericIssues],
    ["bracket", bracketIssues],
  ] as const) {
    if (list.length === 0) continue;
    console.log(`\n${label} mismatches (${list.length}):`);
    for (const item of list.slice(0, 30)) console.log(`  - ${item}`);
    if (list.length > 30) console.log(`  ... (+${list.length - 30} more)`);
  }

  const total =
    qualifierIssues.length + numericIssues.length + bracketIssues.length;
  process.exit(total > 0 ? 1 : 0);
}

main();
