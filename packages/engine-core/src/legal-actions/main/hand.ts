import {
  getActivateMainProgram,
  getEventMainProgram,
  getOnPlayMechanicProgram,
} from "../../card-mechanics.js";
import { activateMainAvailable } from "../../ability-availability.js";
import {
  costOfProgram,
  donAddedByProgram,
  payoffOfEffect,
} from "../action-costs.js";
import { activationSemantics, playCardSemantics } from "../effect-semantics.js";
import { fieldDonCount } from "../../don.js";
import { eventActivationCost, playCostFromHand } from "../../hand-price.js";
import { activationSummary } from "../../board.js";
import { onPlayEffectsNegated } from "../../static-abilities.js";
import {
  SOURCE_BINDING,
  bareGateCondition,
  conditionMatches,
  programKeywordGrant,
  programRestedDonGift,
  programSelectsNothing,
  type MechanicProgram,
} from "../../mechanics.js";
import type { BoardCard, CardInstance, GameState } from "../../model.js";
import {
  PAYOFF_KINDS,
  type ActionCost,
  type LegalAction,
  type PayoffKind,
  type PlayerId,
} from "@one-piece-sim/protocol";
import type { CardDatabase } from "@one-piece-sim/cards";

type PlayCardOffer = Extract<LegalAction, { type: "play-card" }>;

function playCardAnnotations(
  state: GameState,
  playerId: PlayerId,
  instance: CardInstance,
  cost: number,
  category: "character" | "stage",
  db: CardDatabase,
): Pick<
  PlayCardOffer,
  | "selectsNothing"
  | "grants"
  | "donGift"
  | "cost"
  | "ramps"
  | "payoff"
  | "semantics"
> {
  const player = state.players[playerId];
  const syntheticBoardCard: BoardCard = {
    instanceId: instance.instanceId,
    cardNumber: instance.cardNumber,
    rested: false,
    playedTurn: state.turn,
    attachedDon: [],
    powerModifiers: [],
    costModifiers: [],
  };
  const postPlayState: GameState = {
    ...state,
    players: {
      ...state.players,
      [playerId]: {
        ...player,
        hand: player.hand.filter((card) => card !== instance),
        activeDon: player.activeDon.slice(cost),
        restedDon: [...player.restedDon, ...player.activeDon.slice(0, cost)],
        ...(category === "stage"
          ? {
              stage: {
                instanceId: instance.instanceId,
                cardNumber: instance.cardNumber,
                rested: false,
              },
            }
          : { board: [...player.board, syntheticBoardCard] }),
      },
    },
  };
  const candidates: MechanicProgram[] = [];
  if (!onPlayEffectsNegated(state, playerId, db)) {
    const onPlay = getOnPlayMechanicProgram(instance.cardNumber);
    if (onPlay) candidates.push(onPlay);
  }
  const actMain = getActivateMainProgram(instance.cardNumber);
  if (
    actMain &&
    activateMainAvailable(
      postPlayState,
      playerId,
      syntheticBoardCard,
      actMain,
      db,
    )
  ) {
    candidates.push(actMain.program);
  }
  if (candidates.length === 0) return {};

  const ctx = { sourcePlayerId: playerId, source: instance };
  const live = candidates.filter(
    (program) => !programSelectsNothing(postPlayState, ctx, program, db),
  );
  if (live.length === 0) {
    // Playing a Character or Stage still puts a permanent card onto the field (unlike fizzling an Event),
    // so `selectsNothing` records that its ability has no current target while `semantics.inert` stays false.
    const semantics = playCardSemantics(
      postPlayState,
      playerId,
      instance,
      [],
      false,
      db,
    );
    return {
      selectsNothing: true as const,
      ...(semantics ? { semantics } : {}),
    };
  }

  let grants: PlayCardOffer["grants"];
  let donGift: PlayCardOffer["donGift"];
  let actionCost: ActionCost | undefined;
  let ramps: { active: number; rested: number } | undefined;
  const payoffs = new Set<PayoffKind>();

  for (const program of live) {
    grants ??= programKeywordGrant(program);
    donGift ??= programRestedDonGift(ctx, program);
    actionCost ??= costOfProgram(program);
    const r = donAddedByProgram(program);
    if (r) {
      ramps = ramps
        ? { active: ramps.active + r.active, rested: ramps.rested + r.rested }
        : { ...r };
    }
    for (const kind of payoffOfEffect(program.effect) ?? []) {
      payoffs.add(kind);
    }
  }
  const orderedPayoffs = PAYOFF_KINDS.filter((kind) => payoffs.has(kind));
  const semantics = playCardSemantics(
    postPlayState,
    playerId,
    instance,
    live,
    false,
    db,
  );
  return {
    ...(grants ? { grants } : {}),
    ...(donGift ? { donGift } : {}),
    ...(actionCost ? { cost: actionCost } : {}),
    ...(ramps ? { ramps } : {}),
    ...(orderedPayoffs.length > 0 ? { payoff: orderedPayoffs } : {}),
    ...(semantics ? { semantics } : {}),
  };
}

export function handOffers(
  state: GameState,
  playerId: PlayerId,
  db: CardDatabase,
): LegalAction[] {
  const player = state.players[playerId];
  const actions: LegalAction[] = [];
  for (const [index, instance] of player.hand.entries()) {
    const definition = db.require(instance.cardNumber);
    const cost =
      definition.cost === null
        ? null
        : playCostFromHand(
            state,
            playerId,
            instance.cardNumber,
            definition.cost,
          );
    if (
      cost !== null &&
      cost <= player.activeDon.length &&
      (definition.category === "character" ||
        definition.category === "stage") &&
      (player.cannotPlayFromHandUntilTurn ?? -1) < state.turn &&
      !(
        definition.category === "character" &&
        (player.cannotPlayCharactersUntilTurn ?? -1) >= state.turn &&
        (definition.cost ?? 0) >= (player.cannotPlayCharactersMinCost ?? 0)
      )
    ) {
      actions.push({
        actionId: `r${state.revision}:play:${index}:${instance.instanceId}`,
        type: "play-card",
        cardInstanceId: instance.instanceId,
        ...playCardAnnotations(
          state,
          playerId,
          instance,
          cost,
          definition.category,
          db,
        ),
        summary: `Play ${definition.name} [${definition.cardNumber}] (cost ${cost} DON!!)`,
      });
    }
    const eventProgram = getEventMainProgram(instance.cardNumber);
    const eventCostInDon = eventProgram
      ? eventActivationCost(
          state,
          playerId,
          instance.cardNumber,
          eventProgram.cost,
          db,
        )
      : 0;
    if (
      eventProgram &&
      // Bandai Q&A (OP13-028#1): "cannot play cards from hand" (cannotPlayFromHandUntilTurn) also bars activating Events from hand.
      (player.cannotPlayFromHandUntilTurn ?? -1) < state.turn &&
      player.activeDon.length >= eventCostInDon + (eventProgram.restDon ?? 0) &&
      fieldDonCount(state, playerId) >= (eventProgram.donMinus ?? 0) &&
      player.hand.length - 1 >= (eventProgram.trashFromHand ?? 0)
    ) {
      // CR 8-4-2: Event is trashed before its effect resolves (matching activate-main.ts), so evaluate bareGateCondition post-trash.
      const eventGate = bareGateCondition(eventProgram.program);
      const eventGateMet =
        !eventGate ||
        conditionMatches(
          {
            ...state,
            players: {
              ...state.players,
              [playerId]: {
                ...player,
                hand: player.hand.filter((card) => card !== instance),
                trash: [...player.trash, instance],
              },
            },
          },
          { sourcePlayerId: playerId, source: instance },
          eventGate,
          { [SOURCE_BINDING]: [instance.instanceId] },
          db,
        );
      if (!eventGateMet) continue;
      const eventGrant = programKeywordGrant(eventProgram.program);
      const eventCost: ActionCost = {
        ...(eventProgram.donMinus ? { returnsDon: eventProgram.donMinus } : {}),
        ...(eventProgram.restDon ? { restsDon: eventProgram.restDon } : {}),
        ...(eventProgram.trashFromHand
          ? { trashesFromHand: eventProgram.trashFromHand }
          : {}),
      };
      const eventRamps = donAddedByProgram(eventProgram.program);
      const eventSelectsNothing = programSelectsNothing(
        state,
        { sourcePlayerId: playerId, source: instance },
        eventProgram.program,
        db,
      );
      const eventSemantics = activationSemantics(
        state,
        playerId,
        instance,
        eventProgram.program,
        {
          inert: eventSelectsNothing,
          cost: eventCost,
          ...(eventRamps ? { ramps: eventRamps } : {}),
        },
        db,
      );
      const optionId = `mechanic-event:${instance.instanceId}`;
      actions.push({
        actionId: `r${state.revision}:activate:${optionId}`,
        type: "activate-main",
        optionId,
        sourceCardNumber: instance.cardNumber,
        sourceInstanceId: instance.instanceId,
        ...(eventSelectsNothing ? { selectsNothing: true as const } : {}),
        ...(eventGrant ? { grants: eventGrant } : {}),
        ...(Object.keys(eventCost).length > 0 ? { cost: eventCost } : {}),
        ...(eventRamps ? { ramps: eventRamps } : {}),
        ...(eventSemantics ? { semantics: eventSemantics } : {}),
        summary: activationSummary(
          definition.cardNumber,
          "[Main]",
          "[Activate: Main]",
        ),
      });
    }
  }
  return actions;
}
