import {
  cards as defaultCardDatabase,
  clauseParts,
  clauseText,
  type CardDatabase,
} from "@one-piece-sim/cards";
import { PlayerId } from "@one-piece-sim/protocol";
import {
  onceKeyOf,
  isClauseOpeningOptional,
  optionalClauseMarker,
} from "./card-mechanics.js";
import { parseGiftOption } from "./mechanic-choices.js";
import {
  describeMoveDestination,
  getMechanicChoiceOptions,
  parseOrderOption,
  parseOrderSplit,
  type MechanicEffect,
  type MechanicInvocation,
} from "./mechanics.js";
import { type CardInstance, type GameState } from "./model.js";
import { orderSummary } from "./offered-action.js";
import { actionCardLabel, couldAttackThisTurn } from "./board.js";
import { damageReplacementOption } from "./damage-replacement.js";
import {
  activeDonOwner,
  DON_POOL_ACTIVE,
  DON_POOL_RESTED,
  donPoolSize,
  donReturnPools,
} from "./don.js";

function optionalEffectSummary(
  cardNumber: string,
  optional: MechanicEffect | undefined,
  db: CardDatabase,
): string {
  const card = `${db.require(cardNumber).name} [${cardNumber}]`;
  if (onceKeyOf(optional) !== undefined)
    return `Apply ${card}'s optional effect`;
  const marker = optionalClauseMarker(cardNumber);
  if (optional && !isClauseOpeningOptional(cardNumber, optional)) {
    const clause = marker === undefined ? card : `${card} ${marker}`;
    return `Continue ${clause}: ${describeOptionalStep(optional) ?? "apply the next step"}`;
  }
  if (marker === undefined) return `Apply ${card}'s optional effect`;
  const clause = clauseText(cardNumber, marker);
  if (clause) return `Activate ${card}: ${clause}`;
  const cost = clauseParts(cardNumber, marker)?.cost;
  return cost
    ? `Activate ${card} ${marker}: ${cost}`
    : `Activate ${card} ${marker}`;
}

function describeOptionalStep(effect: MechanicEffect): string | undefined {
  if (effect.kind !== "select" || effect.count !== 1) return undefined;
  const { selector, effect: inner } = effect;
  if (inner.kind !== "move" || inner.binding !== effect.bind) return undefined;
  const filtered = Object.keys(selector).some(
    (key) => key !== "player" && key !== "zone" && key !== "position",
  );
  if (
    filtered ||
    (selector.zone !== "deck" && selector.zone !== "life") ||
    (selector.position !== "top" && selector.position !== "bottom") ||
    (selector.player !== "self" && selector.player !== "opponent")
  ) {
    return undefined;
  }
  const whose = selector.player === "self" ? "your" : "their";
  const pile = selector.zone === "life" ? "Life cards" : "deck";
  const taken = `the ${selector.position} card of ${whose} ${pile}`;
  return inner.to.zone === "trash"
    ? `trash ${taken}`
    : `add ${taken} to ${describeMoveDestination(inner.to)}`;
}

function findCardByInstanceId(
  state: GameState,
  instanceId: string,
): CardInstance | null {
  for (const playerId of ["p1", "p2"] as const) {
    const player = state.players[playerId];
    if (instanceId === `${playerId}-leader`) {
      return { instanceId, cardNumber: player.leaderCardNumber };
    }
    const zones: readonly (CardInstance | null)[] = [
      ...player.deck,
      ...player.hand,
      ...player.life.filter((card) => card.faceUp === true),
      ...player.board,
      player.stage,
      ...player.trash,
    ];
    const found = zones.find((card) => card?.instanceId === instanceId);
    if (found) return found;
  }
  return null;
}

function reactionSourceName(
  reactions: readonly MechanicInvocation[],
  optionId: string,
  db: CardDatabase,
): string {
  const instanceId = optionId.slice("reaction:".length);
  const source = reactions.find(
    (reaction) => reaction.context.source.instanceId === instanceId,
  )?.context.source;
  if (!source) throw new Error(`MISSING_EFFECT_TARGET: ${instanceId}`);
  return `${db.require(source.cardNumber).name} [${source.cardNumber}]`;
}

export function hiddenPickPosition(
  state: GameState,
  instanceId: string,
):
  | { owner: PlayerId; zone: "deck" | "life"; position?: "top" | "bottom" }
  | undefined {
  const pending = state.pendingEffect;
  const blindDeck =
    pending?.kind === "mechanic-choice" &&
    pending.choice.kind === "cards" &&
    pending.choice.selector.position !== undefined &&
    [pending.choice.selector.zone].flat().includes("deck");
  for (const owner of ["p1", "p2"] as const) {
    const player = state.players[owner];
    for (const [zone, cards] of [
      ["deck", blindDeck ? player.deck : []],
      ["life", player.life.filter((card) => card.faceUp !== true)],
    ] as const) {
      if (!cards.some((card) => card.instanceId === instanceId)) continue;
      const all = zone === "deck" ? player.deck : player.life;
      const position =
        all[0]?.instanceId === instanceId
          ? "top"
          : all.at(-1)?.instanceId === instanceId
            ? "bottom"
            : undefined;
      return { owner, zone, ...(position ? { position } : {}) };
    }
  }
  return undefined;
}

function describeCardOption(
  state: GameState,
  instanceId: string,
  db: CardDatabase,
): string {
  const hidden = hiddenPickPosition(state, instanceId);
  if (hidden) {
    const whose =
      hidden.owner === state.pendingEffect?.playerId
        ? "your"
        : "your opponent's";
    if (hidden.zone === "deck") {
      return `the ${hidden.position ?? "top"} card of ${whose} deck`;
    }
    return hidden.position
      ? `${whose} ${hidden.position} Life card`
      : `one of ${whose} face-down Life cards`;
  }
  const visible = findCardByInstanceId(state, instanceId);
  if (visible) return db.require(visible.cardNumber).name;
  const donOwner = activeDonOwner(state, instanceId);
  if (donOwner) return `1 active DON!! of ${donOwner}`;
  throw new Error(`MISSING_EFFECT_TARGET: ${instanceId}`);
}

function rawInstanceId(optionId: string): string {
  return optionId.split(":").at(-1) ?? optionId;
}

interface EffectOption {
  optionId: string;
  summary: string;
  optionCardNumber?: string;
}

export function getEffectOptions(
  state: GameState,
  db: CardDatabase = defaultCardDatabase,
): EffectOption[] {
  return computeEffectOptions(state, db).map((option) => {
    const instanceId = rawInstanceId(option.optionId);
    const optionCardNumber =
      option.optionCardNumber ??
      (hiddenPickPosition(state, instanceId)
        ? undefined
        : findCardByInstanceId(state, instanceId)?.cardNumber);
    return { ...option, ...(optionCardNumber ? { optionCardNumber } : {}) };
  });
}

function computeEffectOptions(
  state: GameState,
  db: CardDatabase = defaultCardDatabase,
): EffectOption[] {
  const effect = state.pendingEffect;
  if (!effect) return [];
  if (effect.kind === "return-don") {
    const remaining = effect.origins.length;
    const ordinal = remaining > 1 ? ` (${remaining} left)` : "";
    return donReturnPools(
      state,
      effect.playerId,
      effect.origins,
      effect.onFieldAtPayment,
    ).map((pool) => {
      const held = donPoolSize(
        state,
        effect.playerId,
        pool,
        effect.onFieldAtPayment,
      );
      const available =
        held + effect.origins.filter((origin) => origin === pool).length;
      if (pool === DON_POOL_ACTIVE || pool === DON_POOL_RESTED) {
        const posture = pool === DON_POOL_ACTIVE ? "an active" : "a rested";
        return {
          optionId: `return-don:${pool}`,
          summary: `Return ${posture} DON!! (${available} there)${ordinal}`,
        };
      }
      return {
        optionId: `return-don:${pool}`,
        summary: `Return a DON!! given to ${describeCardOption(state, pool, db)} (${available} given)${ordinal}`,
      };
    });
  }
  if (effect.kind === "character-area-replacement") {
    return effect.eligibleInstanceIds.map((optionId) => ({
      optionId,
      summary: `Trash ${describeCardOption(state, optionId, db)} to make room for ${db.require(effect.card.cardNumber).name}`,
    }));
  }

  if (
    effect.kind === "mechanic-choice" &&
    effect.choice.kind === "order-to-bottom"
  ) {
    const choice = effect.choice;
    const { instanceIds } = choice;
    return getMechanicChoiceOptions(state, choice, db).map((optionId) => {
      const order = parseOrderOption(optionId, instanceIds.length) ?? [];
      const names = order.map((index) =>
        describeCardOption(state, instanceIds[index]!, db),
      );
      if (!choice.alternate) {
        const destination =
          choice.to.zone === "deck" && choice.to.position === "bottom"
            ? undefined
            : describeMoveDestination(choice.to);
        return {
          optionId,
          summary: orderSummary(
            names,
            destination === undefined ? undefined : { primary: destination },
          ),
        };
      }
      return {
        optionId,
        summary: orderSummary(names, {
          primary: describeMoveDestination(choice.to),
          alternate: describeMoveDestination(choice.alternate),
          atPrimary: parseOrderSplit(optionId, names.length) ?? names.length,
        }),
      };
    });
  }
  if (
    effect.kind === "mechanic-choice" &&
    effect.choice.kind === "blind-hand-pick"
  ) {
    const { instanceIds, targetPlayerId } = effect.choice;
    const whose =
      targetPlayerId === effect.playerId ? "your" : "your opponent's";
    return getMechanicChoiceOptions(state, effect.choice, db).map(
      (optionId, index) => ({
        optionId,
        summary: `Choose face-down card ${index + 1} of ${instanceIds.length} from ${whose} hand`,
      }),
    );
  }
  if (effect.kind === "mechanic-choice") {
    const choice = effect.choice;
    return getMechanicChoiceOptions(state, choice, db).map((optionId) => ({
      optionId,
      summary:
        choice.kind === "choice"
          ? (choice.branches.find((branch) => branch.id === optionId)?.label ??
            optionId)
          : choice.kind === "area-replacement"
            ? `Trash ${describeCardOption(state, optionId, db)} to make room for ${
                db.require(choice.card.cardNumber).name
              }`
            : choice.kind === "rest-opponent-cards"
              ? optionId === "skip"
                ? "Rest no more cards"
                : optionId === "don"
                  ? "Rest 1 opponent DON!!"
                  : `Rest ${describeCardOption(state, optionId, db)}`
              : choice.kind === "return-don-choice"
                ? `Return ${optionId.slice("return:".length)} DON!! to your DON!! deck`
                : choice.kind === "order-reactions"
                  ? `Resolve ${reactionSourceName(choice.reactions, optionId, db)}'s effect first`
                  : choice.kind === "give-rested-don"
                    ? optionId === "skip"
                      ? "Give no DON!!"
                      : (() => {
                          const gift = parseGiftOption(state, choice, optionId);
                          return `Give ${String(gift?.count ?? 1)} ${choice.from === "active" ? "active" : "rested"} DON!! to ${describeCardOption(state, gift?.recipient ?? optionId, db)}`;
                        })()
                    : optionId === "apply"
                      ? optionalEffectSummary(
                          effect.sourceCardNumber,
                          choice.kind === "optional"
                            ? choice.effect
                            : undefined,
                          db,
                        )
                      : optionId === "skip" &&
                          choice.kind === "optional" &&
                          onceKeyOf(choice.effect) === undefined &&
                          !isClauseOpeningOptional(
                            effect.sourceCardNumber,
                            choice.effect,
                          )
                        ? `Skip this step of ${db.require(effect.sourceCardNumber).name} [${effect.sourceCardNumber}]'s effect`
                        : optionId === "skip"
                          ? `Don't apply ${db.require(effect.sourceCardNumber).name} [${effect.sourceCardNumber}]'s effect`
                          : optionId === "done"
                            ? "Choose no more cards"
                            : (() => {
                                if (
                                  choice.kind === "cards" &&
                                  choice.effect.kind === "modify-power" &&
                                  choice.effect.amount < 0 &&
                                  choice.effect.expiresAfterTurns === 0 &&
                                  state.turnPlayerId !== effect.playerId &&
                                  (optionId ===
                                    `${state.turnPlayerId}-leader` ||
                                    state.players[
                                      state.turnPlayerId
                                    ].board.some(
                                      (card) => card.instanceId === optionId,
                                    ))
                                ) {
                                  const timing = couldAttackThisTurn(
                                    state,
                                    state.turnPlayerId,
                                    optionId,
                                    db,
                                  )
                                    ? "; it can still attack this turn"
                                    : "; it cannot attack this turn";
                                  return `Choose the opponent's ${actionCardLabel(state, state.turnPlayerId, optionId, true, db)}${timing}`;
                                }
                                return `Choose ${describeCardOption(state, optionId, db)}`;
                              })(),
    }));
  }
  if (effect.kind === "damage-replacement") {
    return [
      ...effect.protectorInstanceIds.map((instanceId) => ({
        optionId: damageReplacementOption(instanceId),
        summary: `Trash ${describeCardOption(state, instanceId, db)} instead of taking the damage`,
      })),
      { optionId: "skip", summary: "Take the damage" },
    ];
  }
  if (effect.kind === "battle-ko-replacement") {
    return [
      ...(effect.mechanicOptions ?? []),
      { optionId: "skip", summary: "Let the Character be K.O.'d" },
    ];
  }
  if (effect.options.some((option) => option.mandatory)) {
    return effect.options.map(({ optionId, summary }) => ({
      optionId,
      summary,
    }));
  }
  return [
    ...effect.options,
    {
      optionId: "skip",
      summary: `Allow ${
        db.require(
          state.players[effect.playerId].board.find(
            (card) => card.instanceId === effect.targetInstanceId,
          )?.cardNumber ?? effect.sourceCardNumber,
        ).name
      } to be K.O.'d`,
    },
  ];
}
