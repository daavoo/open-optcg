import { cardRegistry, type CardDefinition } from "@one-piece-sim/cards";
import {
  DON_RETURNED_REACTIONS,
  donReturnedReactionCards,
} from "./don-reactions.js";
import {
  activateMainPrograms,
  counterEventPrograms,
  damageReplacementPrograms,
  eventMainPrograms,
  leaderWatcherPrograms,
  onBlockPrograms,
  onEndOfYourTurnPrograms,
  onKoPrograms,
  onOpponentAttackPrograms,
  onPlayPrograms,
  onStartOfYourTurnPrograms,
  replacementPrograms,
  triggerPrograms,
  whenAttackingPrograms,
  whenRestedPrograms,
} from "./mechanics/index.js";
import type { MechanicEffect, MechanicProgram } from "./mechanic-dsl.js";
import { REACTION_RULES } from "./reaction-rules.js";
import {
  REMOVAL_IMMUNITIES,
  STATIC_ABILITIES,
  STATIC_OPPONENT_DON_READERS,
  STATIC_OWN_DON_CEILING_CARDS,
} from "./static-abilities.js";
import { RULES_VERSION } from "./rules-version.js";
import { canonicalJson } from "./canonical.js";
import { sha256Hex } from "@one-piece-sim/protocol";

export interface DonCountReaders {
  reactions: ReadonlySet<string>;
  ceilings: ReadonlySet<string>;
  ramps: ReadonlyMap<string, number>;
  opponent: ReadonlySet<string>;
}

const DON_COUNT_CONDITIONS = new Set(["field-don", "active-don", "rested-don"]);
const DON_DECK_DRAWS = new Set([
  "add-don",
  "add-don-at-end-of-turn",
  "equalize-don-at-end-of-turn",
]);

export function selfWhenRestedCards(): ReadonlySet<string> {
  const out = new Set<string>();
  for (const [cardNumber, entry] of whenRestedPrograms) {
    if (entry.source === undefined) out.add(cardNumber);
  }
  return out;
}

export function onOpponentAttackCards(): ReadonlySet<string> {
  return new Set(onOpponentAttackPrograms.keys());
}

export function leaderWatcherCards(): ReadonlySet<string> {
  return new Set(leaderWatcherPrograms.keys());
}

export function damageReplacementCards(): ReadonlySet<string> {
  return new Set(damageReplacementPrograms.keys());
}

export function mechanicProgramCards(): ReadonlySet<string> {
  return new Set([
    ...onPlayPrograms.keys(),
    ...onKoPrograms.keys(),
    ...onEndOfYourTurnPrograms.keys(),
    ...onStartOfYourTurnPrograms.keys(),
    ...triggerPrograms.keys(),
    ...whenAttackingPrograms.keys(),
    ...whenRestedPrograms.keys(),
    ...activateMainPrograms.keys(),
    ...eventMainPrograms.keys(),
    ...counterEventPrograms.keys(),
    ...onOpponentAttackPrograms.keys(),
    ...onBlockPrograms.keys(),
    ...leaderWatcherPrograms.keys(),
    ...donReturnedReactionCards(),
    ...replacementPrograms.keys(),
    ...damageReplacementPrograms.keys(),
    ...REACTION_RULES.map((rule) => rule.cardNumber),
  ]);
}

export function mechanicProgramsByClause(): ReadonlyMap<
  string,
  ReadonlySet<string>
> {
  return new Map<string, ReadonlySet<string>>([
    ["[On Play]", new Set(onPlayPrograms.keys())],
    ["[On Block]", new Set(onBlockPrograms.keys())],
    ["[On K.O.]", new Set(onKoPrograms.keys())],
    ["[End of Your Turn]", new Set(onEndOfYourTurnPrograms.keys())],
    ["[Activate: Main]", new Set(activateMainPrograms.keys())],
    ["[When Attacking]", new Set(whenAttackingPrograms.keys())],
    ["[Main]", new Set(eventMainPrograms.keys())],
    ["[Counter]", new Set(counterEventPrograms.keys())],
    ["[Trigger]", new Set(triggerPrograms.keys())],
    ["[On Your Opponent's Attack]", new Set(onOpponentAttackPrograms.keys())],
    ["[On Opponent's Attack]", new Set(onOpponentAttackPrograms.keys())],
  ]);
}

export function getOnPlayMechanicProgram(
  cardNumber: string,
): MechanicProgram | undefined {
  return onPlayPrograms.get(cardNumber);
}

export function getOnKoMechanicProgram(
  cardNumber: string,
  cause: "battle" | "effect" = "effect",
  byOwnEffect = false,
): MechanicProgram | undefined {
  const entry = onKoPrograms.get(cardNumber);
  if (!entry) return undefined;
  if (!("opponentEffectOnly" in entry)) return entry;
  if (entry.effectOnly && cause === "battle") return undefined;
  return entry.opponentEffectOnly && (cause === "battle" || byOwnEffect)
    ? undefined
    : entry.program;
}

export function mechanicProgramEffects<K extends MechanicEffect["kind"]>(
  program: MechanicProgram,
  kind: K,
): readonly Extract<MechanicEffect, { kind: K }>[] {
  const found: Extract<MechanicEffect, { kind: K }>[] = [];
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const record = node as Record<string, unknown>;
    if (record.kind === kind) {
      found.push(node as Extract<MechanicEffect, { kind: K }>);
    }
    for (const value of Object.values(record)) walk(value);
  };
  walk(program);
  return found;
}

function effectBuffsOwnPowerForTheTurn(
  effect: MechanicEffect,
  ownBindings: ReadonlySet<string>,
): boolean {
  switch (effect.kind) {
    case "modify-power":
      return (
        effect.amount > 0 &&
        effect.expiresAfterTurns === 0 &&
        effect.perGivenDonOf === undefined &&
        effect.perCards === undefined &&
        effect.perCostOf === undefined &&
        ownBindings.has(effect.binding)
      );
    case "choose":
    case "select": {
      if (effect.selector.player !== "self") return false;
      const inner = new Set(ownBindings);
      inner.add(effect.bind);
      return effectBuffsOwnPowerForTheTurn(effect.effect, inner);
    }
    case "optional":
      return effectBuffsOwnPowerForTheTurn(effect.effect, ownBindings);
    case "sequence":
      return effect.effects.every((step) =>
        effectBuffsOwnPowerForTheTurn(step, ownBindings),
      );
    default:
      return false;
  }
}

export function programBuffsOwnPowerForTheTurn(
  program: MechanicProgram,
): boolean {
  return effectBuffsOwnPowerForTheTurn(program.effect, new Set());
}

export function donCountReaders(): DonCountReaders {
  const reactions = new Set<string>(donReturnedReactionCards());
  const ceilings = new Set<string>(STATIC_OWN_DON_CEILING_CARDS);
  const ramps = new Map<string, number>();
  const opponent = new Set<string>(STATIC_OPPONENT_DON_READERS);
  const classify = (
    cardNumber: string,
    node: unknown,
    own: boolean,
    paid: boolean,
  ): void => {
    if (node === null || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) classify(cardNumber, item, own, paid);
      return;
    }
    const record = node as Record<string, unknown>;
    const kind = record.kind;
    if (kind === "field-don-versus") {
      if (own) ceilings.add(cardNumber);
      opponent.add(cardNumber);
    } else if (typeof kind === "string" && DON_COUNT_CONDITIONS.has(kind)) {
      if (record.player === "opponent") opponent.add(cardNumber);
      else if (own && (record.operator === "lte" || record.operator === "lt")) {
        ceilings.add(cardNumber);
      }
    } else if (
      own &&
      !paid &&
      typeof kind === "string" &&
      DON_DECK_DRAWS.has(kind) &&
      record.player !== "opponent"
    ) {
      const count =
        typeof record.count === "number"
          ? record.count
          : Number.POSITIVE_INFINITY;
      ramps.set(cardNumber, Math.max(ramps.get(cardNumber) ?? 0, count));
    } else if (kind === "don-returned") {
      if (record.returnedBy === "opponent") opponent.add(cardNumber);
      else if (own) reactions.add(cardNumber);
    }
    if (kind === "sequence" && Array.isArray(record.effects)) {
      let returned = paid;
      for (const effect of record.effects as unknown[]) {
        classify(cardNumber, effect, own, returned);
        const step = effect as Record<string, unknown> | null;
        if (step?.kind === "return-don" && step.player !== "opponent") {
          returned = true;
        }
      }
      return;
    }
    const paysFor =
      kind === "return-don-choice" && record.player !== "opponent";
    for (const value of Object.values(record)) {
      classify(cardNumber, value, own, paid || paysFor);
    }
  };
  for (const rule of REACTION_RULES) {
    classify(rule.cardNumber, rule, true, rule.signal.kind === "don-returned");
  }
  for (const [cardNumber, entry] of triggerPrograms) {
    classify(cardNumber, entry, false, false);
  }
  for (const registry of [
    onPlayPrograms,
    onKoPrograms,
    onEndOfYourTurnPrograms,
    onStartOfYourTurnPrograms,
    whenAttackingPrograms,
    whenRestedPrograms,
    activateMainPrograms,
    eventMainPrograms,
    counterEventPrograms,
    onOpponentAttackPrograms,
    onBlockPrograms,
    leaderWatcherPrograms,
    replacementPrograms,
  ] as ReadonlyMap<string, unknown>[]) {
    for (const [cardNumber, entry] of registry) {
      classify(cardNumber, entry, true, false);
    }
  }
  return { reactions, ceilings, ramps, opponent };
}

export function bundleCardRecord(card: CardDefinition) {
  return {
    cardNumber: card.cardNumber,
    name: card.name,
    category: card.category,
    colors: card.colors ? [...card.colors] : [],
    types: [...card.types],
    attribute: card.attribute,
    cost: card.cost,
    power: card.power,
    counter: card.counter,
    rarity: card.rarity,
    rules: card.rules,
  };
}

function sortedEntries<T>(map: ReadonlyMap<string, T>): [string, T][] {
  return [...map.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );
}

export function buildInMemoryMechanicsBundle() {
  const cards = [...cardRegistry.values()]
    .sort((left, right) => left.cardNumber.localeCompare(right.cardNumber))
    .map(bundleCardRecord);
  const stampCards = [...cardRegistry.values()]
    .map((card) => ({
      cardNumber: card.cardNumber,
      category: card.category,
      cost: card.cost,
      power: card.power,
      counter: card.counter,
      colors: card.colors,
      types: card.types,
      attribute: card.attribute,
      rules: card.rules,
      officialTextHash: card.officialTextHash ?? null,
    }))
    .sort((left, right) => left.cardNumber.localeCompare(right.cardNumber));
  const programs = [...mechanicProgramsByClause()]
    .map(([clause, claimed]) => [clause, [...claimed].sort()] as const)
    .sort((left, right) => left[0].localeCompare(right[0]));
  const statics = STATIC_ABILITIES.map((ability) => ability.cardNumber).sort();

  return {
    schemaVersion: 1 as const,
    rules: {
      rulesVersion: RULES_VERSION,
      cardDataHash: sha256Hex(canonicalJson(stampCards)),
      programHash: sha256Hex(canonicalJson({ programs, statics })),
    },
    cards,
    mechanics: {
      eventMain: sortedEntries(eventMainPrograms),
      counterEvent: sortedEntries(counterEventPrograms),
      onOpponentAttack: sortedEntries(onOpponentAttackPrograms),
      leaderWatcher: sortedEntries(leaderWatcherPrograms),
      whenAttacking: sortedEntries(whenAttackingPrograms),
      whenRested: sortedEntries(whenRestedPrograms),
      activateMain: sortedEntries(activateMainPrograms),
      onPlay: sortedEntries(onPlayPrograms),
      onBlock: sortedEntries(onBlockPrograms),
      onKo: sortedEntries(onKoPrograms),
      onEndOfYourTurn: sortedEntries(onEndOfYourTurnPrograms),
      onStartOfYourTurn: sortedEntries(onStartOfYourTurnPrograms),
      trigger: sortedEntries(triggerPrograms),
      replacement: sortedEntries(replacementPrograms),
      damageReplacement: sortedEntries(damageReplacementPrograms),
    },
    staticAbilities: STATIC_ABILITIES,
    removalImmunities: REMOVAL_IMMUNITIES,
    reactionRules: REACTION_RULES,
    donReturnedReactions: DON_RETURNED_REACTIONS,
  };
}

export function buildInMemoryDominanceAssets(
  leaderPriors: Record<string, [string, number][]> = {},
) {
  const readers = donCountReaders();
  return {
    compactVersion: 10,
    cardRows: {},
    leaderPriors,
    decks: {},
    trainingDeckIds: [],
    selectableDeckIds: [],
    dominance: {
      onOpponentAttackCards: [...onOpponentAttackCards()].sort(),
      leaderWatcherCards: [...leaderWatcherCards()].sort(),
      selfWhenRestedCards: [...selfWhenRestedCards()].sort(),
      damageReplacementCards: [...damageReplacementCards()].sort(),
      donCountReaders: {
        reactions: [...readers.reactions].sort(),
        ceilings: [...readers.ceilings].sort(),
        ramps: Object.fromEntries(
          [...readers.ramps.entries()].sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        ),
        opponent: [...readers.opponent].sort(),
      },
    },
  };
}
