/**
 * One decision for the sim: import the snapshot, ask the learned model, and
 * translate its pick back into a move the table adapter can perform.
 */
import {
  applyAction,
  currentPower,
  getLegalActions,
  observe,
  type BoardCard,
  type CardInstance,
  type GameState,
} from "@one-piece-sim/engine-core";
import { cards } from "@one-piece-sim/cards";
import type {
  GameObservation,
  LegalAction,
  Phase,
  PlayerId,
} from "@one-piece-sim/protocol";
import {
  adapterFor,
  compactDecision,
  CompactModel,
  CompactScorerAgent,
  loadCompact,
  type CompactAdapter,
  type CompactPack,
} from "@one-piece-sim/agents/scorer";
import type { ModelLocation } from "./model-types.js";
import {
  chooseWithCliffLookahead,
  isCliffDecision,
} from "./cliff-lookahead.js";
import { engineCardNumber, importPosition } from "./position.js";
import type { SimMove, SimStep, TableSnapshot } from "./snapshot.js";

type EffectStep = Extract<SimStep, { kind: "effect" }>;

/**
 * The model's last table move, kept so the effect it starts can be replayed
 * in the engine: the sim shows the effect's prompt, and the engine -- given
 * the same move from the same position -- reaches its own version of it.
 */
interface Replay {
  state: GameState;
  action: LegalAction;
  simIds: Map<string, string>;
  seat: PlayerId;
  snapshotTurn: number;
  deck: { leader: string; cards: Record<string, number> };
}

/** An effect the engine is part-way through, for its next choice. */
interface InEffect {
  state: GameState;
  simIds: Map<string, string>;
  seat: PlayerId;
  snapshotTurn: number;
  deck: Replay["deck"];
}

interface LoadedSeatModel {
  compact: CompactModel;
  agent: CompactScorerAgent;
}

export interface Decision {
  move: SimMove;
  /** The engine's summary of the action the model picked, for the sim's log. */
  summary: string;
  /** The model's estimate for its own seat, in [-1, 1]. */
  value?: number;
  /** Every action the engine offered, so a wrong pick can be read back. */
  offered: string[];
}

function other(player: PlayerId): PlayerId {
  return player === "p1" ? "p2" : "p1";
}

function inverseMap(simIds: ReadonlyMap<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [engineId, simId] of simIds) out.set(simId, engineId);
  return out;
}

export class DeciderCore {
  readonly #pack: CompactPack;
  readonly #adapters: CompactAdapter[];
  readonly #release: string;
  readonly #models = new Map<string, LoadedSeatModel>();
  #replay: Replay | undefined;
  #inEffect: InEffect | undefined;
  /** Target chosen inside an action whose follow-up prompt the table asks separately. */
  #rememberedTarget: string | undefined;
  /** Cost card(s) just paid in a split `pendingActivationCost` → `pendingEffect` pair. */
  #lastPaidCost:
    { turn: number; source: string; cards: readonly string[] } | undefined;
  /** Moves the sim has refused at the decision it is on, by summary. */
  readonly #refused = new Set<string>();

  /** Packs already in hand, as `resolveModel` or a browser loader returns them. */
  constructor(model: ModelLocation) {
    this.#pack = model.pack;
    this.#adapters = model.adapters;
    this.#release = model.release;
  }

  get source(): string {
    return this.#pack.source;
  }

  /** The `model-*` release the pack came from, or `"local"`. */
  get release(): string {
    return this.#release;
  }

  /** The model's pick among an observation's legal actions, for `deck`'s pilot. */
  async choose(
    observation: GameObservation,
    deck: { leader: string; cards: Record<string, number> },
  ): Promise<{ action: LegalAction; value?: number }> {
    const seat = this.#seat(deck);
    const action = await seat.chooseAction(observation);
    return {
      action,
      ...(seat.lastValue === undefined ? {} : { value: seat.lastValue }),
    };
  }

  async decide(snapshot: TableSnapshot): Promise<Decision> {
    if (snapshot.step.kind === "effect") {
      return this.#decideEffect(snapshot, snapshot.step);
    }
    if (snapshot.step.kind === "trigger") {
      return this.#decideTrigger(snapshot, snapshot.step);
    }
    const { state, simIds, ownDeck } = importPosition(snapshot);
    if (snapshot.refused && this.#replay) {
      this.#refused.add(this.#replay.action.summary);
    } else {
      this.#refused.clear();
    }
    const seen = observe(state, snapshot.seat);
    const withheld = new Set(snapshot.withheld ?? []);
    const grounded = new Set(
      [snapshot.players[snapshot.seat]]
        .flatMap((side) => [side.leader, ...side.characters])
        .filter((card) => card.cannotAttack)
        .map((card) => card.id),
    );
    const legal = snapshot.legal;
    const playableHand = legal?.playableHand
      ? new Set(legal.playableHand)
      : undefined;
    const blockers = legal?.blockers ? new Set(legal.blockers) : undefined;
    const counters = legal?.counters ? new Set(legal.counters) : undefined;
    const ownHand = snapshot.players[snapshot.seat].hand;
    const handIds = new Set(
      Array.isArray(ownHand) ? ownHand.map((card) => card.id) : [],
    );

    let filteredActions = seen.legalActions.filter((action) => {
      if (this.#refused.has(action.summary) || withheld.has(action.summary)) {
        return false;
      }
      if (action.type === "attack") {
        const attacker = simIds.get(action.attackerInstanceId) ?? "";
        const target = simIds.get(action.targetInstanceId) ?? "";
        if (grounded.has(attacker)) return false;
        if (legal?.attacks) {
          const targets = legal.attacks[attacker];
          if (!targets || !targets.includes(target)) return false;
        }
      } else if (action.type === "play-card") {
        const cardId = simIds.get(action.cardInstanceId) ?? "";
        if (playableHand && !playableHand.has(cardId)) return false;
      } else if (action.type === "activate-main") {
        const sourceId = simIds.get(action.sourceInstanceId) ?? "";
        if (handIds.has(sourceId)) {
          if (playableHand && !playableHand.has(sourceId)) return false;
        } else if (legal?.activations) {
          if ((legal.activations[sourceId]?.length ?? 0) === 0) return false;
        }
      } else if (action.type === "block") {
        const blockerId = simIds.get(action.blockerInstanceId) ?? "";
        if (blockers && !blockers.has(blockerId)) return false;
      } else if (
        action.type === "counter" ||
        action.type === "activate-counter-event"
      ) {
        const rawId =
          action.type === "counter"
            ? action.cardInstanceId
            : action.eventInstanceId;
        const cardId = simIds.get(rawId) ?? "";
        if (counters && !counters.has(cardId)) return false;
      }
      return true;
    });

    // Never pass the block step onto guaranteed 0-Life defeat when a Blocker is
    // legal and the hand's total reachable Counter power cannot stop the hit.
    if (
      snapshot.step.kind === "block" &&
      snapshot.players[snapshot.seat].life === 0 &&
      snapshot.step.target === snapshot.players[snapshot.seat].leader.id &&
      Array.isArray(ownHand) &&
      (seen.activeBattle?.counterShortfall ?? 0) > 0 &&
      filteredActions.some((a) => a.type === "block")
    ) {
      const activeDon = snapshot.players[snapshot.seat].don.active;
      let maxHandCounter = 0;
      let uncertainCounterEvent = false;
      for (const handCard of ownHand) {
        let def;
        try {
          def = cards.get(engineCardNumber(handCard.cardNumber));
        } catch {
          uncertainCounterEvent = true;
          break;
        }
        if (!def) {
          uncertainCounterEvent = true;
          break;
        }
        if ((def.counter ?? 0) > 0) maxHandCounter += def.counter!;
        if (def.rules.hasCounterEvent && activeDon >= (def.cost ?? 0)) {
          // Counter Events can buff, rest attackers, or bounce threats.
          uncertainCounterEvent = true;
          break;
        }
      }
      if (
        !uncertainCounterEvent &&
        maxHandCounter < seen.activeBattle!.counterShortfall
      ) {
        filteredActions = filteredActions.filter((a) => a.type !== "pass");
      }
    }

    const observation: GameObservation = {
      ...seen,
      legalActions: filteredActions,
    };
    if (observation.legalActions.length === 0) {
      return {
        move: { kind: "defer", reason: "the engine offers no action here" },
        summary: "",
        offered: [],
      };
    }
    const leader = snapshot.players[snapshot.seat].leader.cardNumber;
    const deck = { leader, cards: ownDeck };
    const { action, value: chosenValue } = await this.#chooseWithCliff(
      state,
      snapshot.seat,
      deck,
      observation,
    );
    this.#replay = {
      state: structuredClone(state),
      action,
      simIds,
      seat: snapshot.seat,
      snapshotTurn: snapshot.turn,
      deck,
    };
    this.#inEffect = undefined;
    this.#rememberedTarget =
      action.type === "activate-main" && action.targetInstanceId
        ? simIds.get(action.targetInstanceId)
        : action.type === "activate-counter-event" &&
            snapshot.step.kind === "counter"
          ? snapshot.step.target
          : undefined;

    let move = simMove(action, simIds, state.phase);
    if (
      move.kind === "play" &&
      action.type === "play-card" &&
      snapshot.players[snapshot.seat].characters.length >= 5
    ) {
      const category = cards.get(
        state.players[snapshot.seat].hand.find(
          (c) => c.instanceId === action.cardInstanceId,
        )?.cardNumber ?? "",
      )?.category;
      if (category === "character") {
        const replace = await this.#resolveInlineReplace(
          state,
          action,
          simIds,
          snapshot.seat,
          snapshot.turn,
          deck,
          legal?.replaceTargets?.[move.card],
        );
        if (replace) move = { ...move, replace };
      }
    } else if (
      move.kind === "activate" &&
      action.type === "activate-main" &&
      !handIds.has(move.card)
    ) {
      const slot = legal?.activations?.[move.card]?.[0];
      if (slot) {
        let costCards: string[] | undefined;
        if (slot.costCount && slot.costCount > 0) {
          costCards = await this.#resolveInlineActivationCost(
            state,
            action,
            simIds,
            snapshot.seat,
            snapshot.turn,
            deck,
            slot.costCount,
            slot.costCandidates,
          );
        }
        move = {
          ...move,
          abilityIndex: slot.index,
          ...(costCards ? { costCards } : {}),
        };
      }
    }

    return {
      move,
      summary: action.summary,
      ...(chosenValue === undefined ? {} : { value: chosenValue }),
      offered: observation.legalActions.map((offered) => offered.summary),
    };
  }

  async #decideTrigger(
    snapshot: TableSnapshot,
    step: Extract<SimStep, { kind: "trigger" }>,
  ): Promise<Decision> {
    if (!step.card) {
      return {
        move: { kind: "trigger", activate: true },
        summary: "took the [Trigger]",
        offered: [],
      };
    }
    const { state, simIds, ownDeck } = importPosition(snapshot);
    const seen = observe(state, snapshot.seat);
    const triggerOffers = seen.legalActions.filter(
      (action) => action.type === "resolve-trigger",
    );
    if (triggerOffers.length === 0) {
      return {
        move: { kind: "trigger", activate: true },
        summary: "took the [Trigger]",
        offered: [],
      };
    }
    const leader = snapshot.players[snapshot.seat].leader.cardNumber;
    const deck = { leader, cards: ownDeck };
    const seat = this.#seat(deck);
    const action = await seat.chooseAction({
      ...seen,
      legalActions: triggerOffers,
    });
    const activate = !(
      action.type === "resolve-trigger" && action.optionId === "skip"
    );
    this.#replay = undefined;
    this.#inEffect = undefined;
    this.#rememberedTarget = undefined;
    if (activate) {
      if (action.type === "resolve-trigger" && action.targetInstanceId) {
        this.#rememberedTarget = simIds.get(action.targetInstanceId);
      }
      try {
        const next = applyAction(structuredClone(state), {
          ...action,
          revision: state.revision,
        }).state;
        this.#inEffect = {
          state: next,
          simIds,
          seat: snapshot.seat,
          snapshotTurn: snapshot.turn,
          deck,
        };
      } catch {
        this.#inEffect = undefined;
      }
    }
    return {
      move: { kind: "trigger", activate },
      summary: action.summary,
      ...(seat.lastValue === undefined ? {} : { value: seat.lastValue }),
      offered: triggerOffers.map((entry) => entry.summary),
    };
  }

  async #resolveInlineReplace(
    baseState: GameState,
    playAction: LegalAction,
    simIds: Map<string, string>,
    seatId: PlayerId,
    snapshotTurn: number,
    deck: Replay["deck"],
    allowedSimIds?: string[],
  ): Promise<string | undefined> {
    try {
      const next = applyAction(structuredClone(baseState), {
        ...playAction,
        revision: baseState.revision,
      }).state;
      const obs = observe(next, seatId);
      const allowed = allowedSimIds ? new Set(allowedSimIds) : undefined;
      const cardOffers = obs.legalActions.filter(
        (candidate) =>
          candidate.type === "resolve-effect" &&
          candidate.option.kind === "card" &&
          (!allowed ||
            allowed.has(simIds.get(candidate.option.card.instanceId) ?? "")),
      );
      if (cardOffers.length === 0) return allowedSimIds?.[0];
      const chosen = await this.#seat(deck).chooseAction({
        ...obs,
        legalActions: cardOffers,
      });
      if (chosen.type !== "resolve-effect" || chosen.option.kind !== "card") {
        return allowedSimIds?.[0];
      }
      const afterReplace = applyAction(next, {
        ...chosen,
        revision: next.revision,
      }).state;
      this.#inEffect = {
        state: afterReplace,
        simIds,
        seat: seatId,
        snapshotTurn,
        deck,
      };
      return simIds.get(chosen.option.card.instanceId);
    } catch {
      return allowedSimIds?.[0];
    }
  }

  async #resolveInlineActivationCost(
    baseState: GameState,
    activateAction: LegalAction,
    simIds: Map<string, string>,
    seatId: PlayerId,
    snapshotTurn: number,
    deck: Replay["deck"],
    count: number,
    candidates?: string[],
  ): Promise<string[] | undefined> {
    const allowed = candidates ? new Set(candidates) : undefined;
    try {
      let current = applyAction(structuredClone(baseState), {
        ...activateAction,
        revision: baseState.revision,
      }).state;
      const picked: string[] = [];
      for (let i = 0; i < count + 3 && picked.length < count; i++) {
        const obs = observe(current, seatId);
        const resolveOffers = obs.legalActions.filter(
          (a) => a.type === "resolve-effect",
        );
        if (resolveOffers.length === 0) break;
        const filtered = resolveOffers.filter((a) => {
          if (a.option.kind === "skip") return false;
          if (a.option.kind === "card") {
            const id = simIds.get(a.option.card.instanceId) ?? "";
            return (!allowed || allowed.has(id)) && !picked.includes(id);
          }
          return a.option.kind === "confirm" && a.option.choice !== "done";
        });
        const usable = filtered.length > 0 ? filtered : resolveOffers;
        const chosen = await this.#seat(deck).chooseAction({
          ...obs,
          legalActions: usable,
        });
        current = applyAction(current, {
          ...chosen,
          revision: current.revision,
        }).state;
        if (chosen.type === "resolve-effect" && chosen.option.kind === "card") {
          const id = simIds.get(chosen.option.card.instanceId);
          if (id && (!allowed || allowed.has(id)) && !picked.includes(id)) {
            picked.push(id);
          }
        }
      }
      if (picked.length === count) {
        this.#inEffect = {
          state: current,
          simIds,
          seat: seatId,
          snapshotTurn,
          deck,
        };
        return picked;
      }
    } catch {
      // Fall through to value-head selection over the remaining pool.
    }
    const pool =
      candidates ??
      (Array.isArray(baseState.players[seatId].hand)
        ? baseState.players[seatId].hand
            .map((c) => simIds.get(c.instanceId))
            .filter((id): id is string => Boolean(id))
        : []);
    if (pool.length < count) return undefined;
    return this.#pickCardsToSpendByValue(
      baseState,
      simIds,
      seatId,
      deck,
      pool,
      count,
    );
  }

  /**
   * A choice inside an effect. Replays the move or attack that started it in
   * the engine first so the policy head scores the exact mechanic options; when
   * the table asks a prompt the engine did not reach directly, evaluates the
   * resulting table positions with the model's PPO value head before falling
   * back to a heuristic guess.
   */
  async #decideEffect(
    snapshot: TableSnapshot,
    step: EffectStep,
  ): Promise<Decision> {
    const decision = await this.#decideEffectInner(snapshot, step);
    if (
      step.prompt === "cost" &&
      step.source &&
      decision.move.kind === "choose" &&
      decision.move.cards.length > 0
    ) {
      this.#lastPaidCost = {
        turn: snapshot.turn,
        source: step.source,
        cards: decision.move.cards,
      };
    } else if (step.prompt === "target") {
      this.#lastPaidCost = undefined;
    }
    return decision;
  }

  async #decideEffectInner(
    snapshot: TableSnapshot,
    step: EffectStep,
  ): Promise<Decision> {
    if (step.prompt === "don-count" && step.sourceCard === "OP15-058") {
      return {
        move: { kind: "choose", cards: [], count: step.remaining },
        summary: `Add ${step.remaining} DON!!`,
        offered: [],
      };
    }
    if (
      step.candidates.length === 0 &&
      (step.min ?? 0) === 0 &&
      (step.prompt === "target" || step.prompt === "search")
    ) {
      return {
        move: { kind: "choose", cards: [], decline: true },
        summary: "no legal targets",
        offered: [],
      };
    }
    // A defensive battle-power buff whose cost has already been paid (Counter
    // Event or `[On Your Opponent's Attack]` `+N` power) lasts only for the
    // current battle; target the defending card directly without re-asking an
    // already-paid optional cost in `#reconstructOpponentAttackReaction`.
    if (
      (step.prompt === "target" || step.prompt === undefined) &&
      step.battle &&
      snapshot.turnPlayer !== snapshot.seat &&
      step.verbs &&
      step.verbs.length > 0 &&
      step.verbs.every((v) => v.kind === "power" && (v.amount ?? 0) > 0) &&
      step.candidates.includes(step.battle.target)
    ) {
      this.#rememberedTarget = undefined;
      return {
        move: { kind: "choose", cards: [step.battle.target] },
        summary: `Target ${step.battle.target}`,
        offered: step.candidates,
      };
    }
    if (
      this.#rememberedTarget &&
      step.candidates.includes(this.#rememberedTarget)
    ) {
      const target = this.#rememberedTarget;
      this.#rememberedTarget = undefined;
      return {
        move: { kind: "choose", cards: [target] },
        summary: `Target ${target}`,
        offered: step.candidates,
      };
    }

    let context = this.#effectContext(snapshot, step);
    if (context) {
      const pickedCards: string[] = [];
      const summaries: string[] = [];
      let lastOffered: string[] = [];
      const targetMax = Math.max(1, step.remaining);
      const minNeeded = step.min ?? 0;

      for (let depth = 0; depth < 12; depth++) {
        const pendingChoiceKind = (
          context.state.pendingEffect as
            { choice?: { kind?: string } } | undefined
        )?.choice?.kind;
        if (
          pendingChoiceKind === "order-reactions" &&
          step.prompt !== "order"
        ) {
          // The engine is asking which simultaneous trigger to resolve first,
          // while the sim already picked one and is asking for its target.
          // Discard the mismatched replay so value evaluation answers the sim.
          this.#inEffect = undefined;
          context = undefined;
          break;
        }
        const observation = observe(context.state, context.seat);
        const allOffered = observation.legalActions;
        if (
          !allOffered.some(
            (action) =>
              action.type === "resolve-effect" ||
              action.type === "resolve-trigger",
          )
        ) {
          if (pickedCards.length > 0) {
            this.#inEffect = context;
            return {
              move: { kind: "choose", cards: pickedCards },
              summary: summaries.join("; "),
              offered: lastOffered,
            };
          }
          break;
        }
        // When the engine already auto-paid a card or Event's `DON!! -N` cost
        // on play/activation and is waiting at the downstream target, search,
        // or DON!!-pool prompt, acknowledge OPlayTCG's separate cost frame
        // while keeping `#inEffect` intact for the next step.
        if (
          step.prompt === "cost" &&
          step.candidates.length === 0 &&
          (step.min ?? 0) === 0 &&
          !allOffered.some(
            (a) =>
              a.type === "resolve-effect" &&
              a.option.kind === "confirm" &&
              a.option.choice !== "done",
          )
        ) {
          this.#inEffect = context;
          return {
            move: { kind: "choose", cards: [] },
            summary: "Pay activation cost",
            offered: ["pay"],
          };
        }

        const snapshotZoneOf = (
          simId: string,
        ): "hand" | "board" | undefined => {
          for (const side of [snapshot.players.p1, snapshot.players.p2]) {
            if (
              Array.isArray(side.hand) &&
              side.hand.some((c) => c.id === simId)
            )
              return "hand";
            if (
              side.leader.id === simId ||
              side.characters.some((c) => c.id === simId) ||
              side.stage?.id === simId
            )
              return "board";
          }
          return undefined;
        };
        const engineZoneOf = (
          engineState: GameState,
          engineId: string,
        ): "hand" | "board" | undefined => {
          for (const side of [engineState.players.p1, engineState.players.p2]) {
            if (side.hand.some((c) => c.instanceId === engineId)) return "hand";
            if (
              side.board.some((c) => c.instanceId === engineId) ||
              side.stage?.instanceId === engineId
            )
              return "board";
          }
          return undefined;
        };
        const matchesCandidateZone = (
          engineState: GameState,
          engineId: string,
          simId: string,
        ): boolean => {
          const snapZone = snapshotZoneOf(simId);
          const engZone = engineZoneOf(engineState, engineId);
          return !snapZone || !engZone || snapZone === engZone;
        };

        // Restrict card options to candidates the table actually offers when
        // the two overlap, so the model never picks a target the table vetoed.
        const cardOptions = allOffered.filter(
          (a) => a.type === "resolve-effect" && a.option.kind === "card",
        );
        const matchingCards = cardOptions.filter((a) => {
          if (a.type !== "resolve-effect" || a.option.kind !== "card")
            return false;
          const simId = context!.simIds.get(a.option.card.instanceId) ?? "";
          return (
            step.candidates.includes(simId) &&
            !pickedCards.includes(simId) &&
            matchesCandidateZone(
              context!.state,
              a.option.card.instanceId,
              simId,
            )
          );
        });
        if (
          cardOptions.length > 0 &&
          matchingCards.length === 0 &&
          (step.candidates.length > 0 || step.prompt === "search")
        ) {
          // The engine's pending effect is offering cards in a different zone
          // or pool than the sim's prompt (e.g. a multi-play hand prompt vs a
          // board-replacement prompt, or a whiffed search whose sim pool is
          // empty); discard stale replay and evaluate live.
          this.#inEffect = undefined;
          context = undefined;
          break;
        }
        const baseFiltered =
          matchingCards.length > 0
            ? allOffered.filter((a) => {
                if (a.type !== "resolve-effect") return true;
                if (a.option.kind === "card") {
                  const id =
                    context!.simIds.get(a.option.card.instanceId) ?? "";
                  return (
                    step.candidates.includes(id) &&
                    !pickedCards.includes(id) &&
                    matchesCandidateZone(
                      context!.state,
                      a.option.card.instanceId,
                      id,
                    )
                  );
                }
                if (
                  (a.option.kind === "skip" ||
                    (a.option.kind === "confirm" &&
                      a.option.choice === "done")) &&
                  step.optional === false &&
                  pickedCards.length < minNeeded
                ) {
                  return false;
                }
                return true;
              })
            : allOffered;

        // When the table is already asking for a reaction target whose opt-in
        // or cost was committed in a prior frame, do not let a replayed
        // engine's internal confirm/skip gate decline the paid effect. Own-turn
        // optional sequential clauses (e.g. OP13-120's second group) keep both
        // `"apply"` and `"skip"` offered to the policy head.
        const hasApplyConfirm =
          (snapshot.turnPlayer !== snapshot.seat ||
            Boolean(this.#lastPaidCost)) &&
          step.prompt === "target" &&
          step.candidates.length > 0 &&
          pickedCards.length === 0 &&
          cardOptions.length === 0 &&
          baseFiltered.some(
            (a) =>
              a.type === "resolve-effect" &&
              a.option.kind === "confirm" &&
              a.option.choice !== "done",
          );
        const filtered = hasApplyConfirm
          ? baseFiltered.filter(
              (a) => !(a.type === "resolve-effect" && a.option.kind === "skip"),
            )
          : baseFiltered;

        lastOffered = filtered.map((entry) => entry.summary);
        const { action } = await this.#chooseWithCliff(
          context.state,
          context.seat,
          context.deck,
          {
            ...observation,
            legalActions: filtered,
          },
        );
        const next: GameState = applyAction(context.state, {
          ...action,
          revision: context.state.revision,
        }).state;
        const advance = (): void => {
          this.#inEffect = { ...context!, state: next };
        };
        const finish = (move: SimMove, summary = action.summary): Decision => ({
          move,
          summary,
          offered: lastOffered,
        });

        if (action.type !== "resolve-effect") {
          advance();
          return finish(
            pickedCards.length > 0
              ? { kind: "choose", cards: pickedCards }
              : { kind: "choose", cards: [] },
          );
        }
        const option = action.option;
        switch (option.kind) {
          case "card": {
            const id = context.simIds.get(option.card.instanceId);
            if (!id || !step.candidates.includes(id)) {
              if (pickedCards.length > 0) {
                this.#inEffect = context;
                return finish(
                  { kind: "choose", cards: pickedCards },
                  summaries.join("; "),
                );
              }
              context = undefined;
              break;
            }
            pickedCards.push(id);
            summaries.push(action.summary);
            context = { ...context, state: next };
            if (pickedCards.length >= targetMax) {
              this.#inEffect = context;
              return finish(
                { kind: "choose", cards: pickedCards },
                summaries.join("; "),
              );
            }
            const nextObs = observe(next, context.seat);
            const hasMoreInCandidates = nextObs.legalActions.some(
              (a) =>
                a.type === "resolve-effect" &&
                ((a.option.kind === "card" &&
                  step.candidates.includes(
                    context!.simIds.get(a.option.card.instanceId) ?? "",
                  ) &&
                  !pickedCards.includes(
                    context!.simIds.get(a.option.card.instanceId) ?? "",
                  )) ||
                  (a.option.kind === "confirm" && a.option.choice === "done")),
            );
            if (!hasMoreInCandidates) {
              this.#inEffect = context;
              return finish(
                { kind: "choose", cards: pickedCards },
                summaries.join("; "),
              );
            }
            continue;
          }
          case "skip":
            advance();
            if (pickedCards.length > 0) {
              return finish(
                { kind: "choose", cards: pickedCards },
                summaries.join("; "),
              );
            }
            return finish({ kind: "choose", cards: [], decline: true });
          case "confirm":
            if (pickedCards.length > 0 && option.choice === "done") {
              advance();
              return finish(
                { kind: "choose", cards: pickedCards },
                summaries.join("; "),
              );
            }
            if (step.prompt === "cost" && step.candidates.length === 0) {
              advance();
              return finish({ kind: "choose", cards: [] });
            }
            if (option.choice !== "done") {
              if (
                pickedCards.length === 0 &&
                step.prompt === "target" &&
                step.candidates.length === 1
              ) {
                const nextOffers = observe(next, context.seat).legalActions;
                const willAskCandidate = nextOffers.some(
                  (a) =>
                    a.type === "resolve-effect" &&
                    a.option.kind === "card" &&
                    step.candidates.includes(
                      context!.simIds.get(a.option.card.instanceId) ?? "",
                    ),
                );
                if (!willAskCandidate) {
                  advance();
                  return finish({
                    kind: "choose",
                    cards: [step.candidates[0]!],
                  });
                }
              }
              context = { ...context, state: next };
              continue;
            }
            advance();
            return finish({ kind: "choose", cards: pickedCards });
          case "don-return": {
            if (step.prompt === "don-return") {
              advance();
              const host = option.card
                ? context.simIds.get(option.card.instanceId)
                : undefined;
              return finish({
                kind: "choose",
                cards: host ? [host] : [],
                donPool: option.pool,
              });
            }
            context = { ...context, state: next };
            continue;
          }
          case "don-return-count":
            advance();
            return finish({
              kind: "choose",
              cards: [],
              count: option.count,
            });
          case "mode": {
            if (step.prompt === "position") {
              const position = /\bbottom\b/i.test(action.summary)
                ? "bottom"
                : "top";
              advance();
              return finish({ kind: "choose", cards: [], position });
            }
            // Some cards split a single sim target prompt into an internal
            // engine branch choice (e.g. OP17-046 Gloriosa's self vs opponent
            // board branch). Step through the branch when the sim did not ask
            // for a modal choice so we reach the actual target selection.
            if (step.prompt !== "mode" && step.candidates.length > 0) {
              context = { ...context, state: next };
              continue;
            }
            const modeActions = allOffered.filter(
              (a) => a.type === "resolve-effect" && a.option.kind === "mode",
            );
            const modeIndex = Math.max(
              0,
              modeActions.findIndex((a) => a.actionId === action.actionId),
            );
            advance();
            return finish({ kind: "choose", cards: [], modeIndex });
          }
          case "cost":
            advance();
            return finish({ kind: "choose", cards: [], guess: option.cost });
          case "position":
            advance();
            return finish({
              kind: "choose",
              cards: [],
              position: option.position,
            });
          case "order": {
            if (step.prompt === "search") {
              advance();
              return finish({
                kind: "choose",
                cards: pickedCards,
                ...(pickedCards.length === 0 ? { decline: true } : {}),
              });
            }
            const ordered = option.cards
              .map((ref) => context!.simIds.get(ref.instanceId))
              .filter(
                (id): id is string =>
                  Boolean(id) &&
                  (step.candidates.length === 0 ||
                    step.candidates.includes(id!)),
              );
            advance();
            return finish({ kind: "choose", cards: ordered });
          }
          case "resource":
          case "face-down":
            advance();
            return finish({ kind: "choose", cards: [] });
        }
        if (!context) break;
      }
    }

    if (
      step.prompt === "cost" &&
      step.candidates.length === 0 &&
      (step.min ?? 0) === 0 &&
      this.#replay &&
      this.#replay.seat === snapshot.seat &&
      this.#replay.snapshotTurn === snapshot.turn
    ) {
      this.#replay = undefined;
      return {
        move: { kind: "choose", cards: [] },
        summary: "Pay activation cost",
        offered: ["pay"],
      };
    }

    const byValue = await this.#decideByValue(snapshot, step);
    if (byValue) return byValue;
    return this.#guess(snapshot, step, "fallback heuristic");
  }

  #effectContext(
    snapshot: TableSnapshot,
    step: EffectStep,
  ): InEffect | undefined {
    const pending = (state: GameState, seat: PlayerId): boolean =>
      observe(state, seat).legalActions.some(
        (action) =>
          action.type === "resolve-effect" || action.type === "resolve-trigger",
      );
    let wantedSource: string | undefined;
    if (step.sourceCard) {
      try {
        wantedSource = engineCardNumber(step.sourceCard);
      } catch {
        wantedSource = undefined;
      }
    }
    if (this.#inEffect && pending(this.#inEffect.state, this.#inEffect.seat)) {
      const state = this.#inEffect.state;
      const pendingSource =
        state.pendingEffect?.sourceCardNumber ??
        state.pendingTrigger?.card.cardNumber;
      const sameTurn = this.#inEffect.snapshotTurn === snapshot.turn;
      const sameSource =
        !wantedSource || !pendingSource || pendingSource === wantedSource;
      const simIds = this.#inEffect.simIds;
      const delegatedContinuation =
        !sameSource &&
        step.candidates.length > 0 &&
        observe(state, this.#inEffect.seat).legalActions.some(
          (a) =>
            a.type === "resolve-effect" &&
            a.option.kind === "card" &&
            step.candidates.includes(
              simIds.get(a.option.card.instanceId) ?? "",
            ),
        );
      if (sameTurn && (sameSource || delegatedContinuation)) {
        if (step.revealed.length > 0) {
          this.#placeRevealedOnDeck(
            state,
            this.#inEffect.seat,
            this.#inEffect.simIds,
            step.revealed,
          );
        }
        return this.#inEffect;
      }
      this.#inEffect = undefined;
    }
    const replay = this.#replay;
    if (replay && replay.seat === snapshot.seat) {
      const state = structuredClone(replay.state);
      const simIds = new Map(replay.simIds);
      if (
        step.revealed.length > 0 &&
        !this.#placeRevealedOnDeck(state, replay.seat, simIds, step.revealed)
      ) {
        return undefined;
      }
      try {
        const next = applyAction(state, {
          ...replay.action,
          revision: state.revision,
        }).state;
        const nextSource =
          next.pendingEffect?.sourceCardNumber ??
          next.pendingTrigger?.card.cardNumber;
        const sameTurn = replay.snapshotTurn === snapshot.turn;
        const sameSource =
          !wantedSource || !nextSource || nextSource === wantedSource;
        if (pending(next, replay.seat) && sameTurn && sameSource) {
          this.#replay = undefined;
          return {
            state: next,
            simIds,
            seat: replay.seat,
            snapshotTurn: replay.snapshotTurn,
            deck: replay.deck,
          };
        }
      } catch {
        // Fall through to battle-reaction reconstruction or value evaluation.
      }
    }
    if (step.battle && snapshot.turnPlayer !== snapshot.seat) {
      return this.#reconstructOpponentAttackReaction(snapshot, step);
    }
    if (!step.battle && step.source && step.sourceCard) {
      return this.#reconstructCardEffect(snapshot, step);
    }
    return undefined;
  }

  #placeRevealedOnDeck(
    state: GameState,
    seat: PlayerId,
    simIds: Map<string, string>,
    revealedList: readonly { id: string; cardNumber: string }[],
  ): boolean {
    const deck = state.players[seat].deck;
    for (const [index, revealed] of revealedList.entries()) {
      let number: string;
      try {
        number = engineCardNumber(revealed.cardNumber);
      } catch {
        return false;
      }
      const at = deck.findIndex(
        (card, position) => position >= index && card.cardNumber === number,
      );
      if (at < 0) return false;
      [deck[index], deck[at]] = [deck[at]!, deck[index]!];
      simIds.set(deck[index].instanceId, revealed.id);
    }
    return true;
  }

  /**
   * Replays an incoming opponent attack so `[On Your Opponent's Attack]`
   * abilities (`OP17-048`, `OP17-049`, `OP17-055`, `OP17-056`, `OP17-058`, ...)
   * open in the engine with their real battle context and hand-trash costs.
   */
  #reconstructOpponentAttackReaction(
    snapshot: TableSnapshot,
    step: EffectStep,
  ): InEffect | undefined {
    const battle = step.battle;
    if (!battle || !step.source) return undefined;
    try {
      const { state, simIds, ownDeck } = importPosition({
        ...snapshot,
        step: { kind: "main" },
      });
      const engineOf = inverseMap(simIds);
      const attackerPlayer = snapshot.turnPlayer;
      const defenderPlayer = snapshot.seat;
      const attackerId = engineOf.get(battle.attacker);
      const targetId = engineOf.get(battle.target);
      const sourceId = engineOf.get(step.source);
      if (!attackerId || !targetId || !sourceId) return undefined;

      // Un-rest the declared attacker so `getLegalActions` offers the declaration.
      if (attackerId === `${attackerPlayer}-leader`) {
        state.players[attackerPlayer].leaderRested = false;
      } else {
        const attackerCard = state.players[attackerPlayer].board.find(
          (c) => c.instanceId === attackerId,
        );
        if (attackerCard) {
          attackerCard.rested = false;
          attackerCard.playedTurn = state.turn - 1;
          delete attackerCard.cannotAttackUntilTurn;
        }
      }
      if (targetId !== `${defenderPlayer}-leader`) {
        const targetCard = state.players[defenderPlayer].board.find(
          (c) => c.instanceId === targetId,
        );
        if (targetCard && !targetCard.rested) {
          if (attackerId === `${attackerPlayer}-leader`) {
            state.players[attackerPlayer].leaderAttacksActiveUntilTurn =
              state.turn;
          } else {
            const attackerCard = state.players[attackerPlayer].board.find(
              (c) => c.instanceId === attackerId,
            );
            if (attackerCard) attackerCard.attacksActiveUntilTurn = state.turn;
          }
        }
      }

      // Mark other defender sources as already offered (and ensure `sourceId`
      // itself is unspent even if the table already emitted `EFFECT_ACTIVATED`
      // before asking for its target) so the engine opens the exact reaction
      // card OPlayTCG is asking about without an `order-reactions` collision.
      state.oncePerTurn = state.oncePerTurn.filter(
        (key) =>
          key !==
            `${state.turn}:${defenderPlayer}:${sourceId}:on-opponent-attack` &&
          key !== `${state.turn}:${defenderPlayer}:${sourceId}:leader-watcher`,
      );
      const defenderStage = state.players[defenderPlayer].stage;
      for (const candidate of [
        `${defenderPlayer}-leader`,
        ...state.players[defenderPlayer].board.map((c) => c.instanceId),
        ...(defenderStage ? [defenderStage.instanceId] : []),
      ]) {
        if (candidate !== sourceId) {
          state.oncePerTurn.push(
            `${state.turn}:${defenderPlayer}:${candidate}:on-opponent-attack`,
            `${state.turn}:${defenderPlayer}:${candidate}:leader-watcher`,
          );
        }
      }

      const bonus =
        battle.attackPower - currentPower(state, attackerPlayer, attackerId);
      if (bonus !== 0) {
        const mod = {
          amount: bonus,
          expiresAtTurn: state.turn,
          battleScoped: true as const,
        };
        if (attackerId === `${attackerPlayer}-leader`) {
          state.players[attackerPlayer].leaderPowerModifiers.push(mod);
        } else {
          const attackerCard = state.players[attackerPlayer].board.find(
            (c) => c.instanceId === attackerId,
          );
          if (attackerCard) {
            attackerCard.powerModifiers = [
              ...(attackerCard.powerModifiers ?? []),
              mod,
            ];
          }
        }
      }

      // The battle-scoped power already on the defender (a `[On Your
      // Opponent's Attack]` pump the table has applied since the attack was
      // declared) is not on the snapshot's cards: `tableSnapshot` reports it
      // only as `step.battle.counterPower`, after subtracting it from the
      // leader's field power. `importPosition` builds the defender at its
      // printed 5000, so replaying the attack would tell the model the battle
      // is still a hit and it will pay another pump into one the table has
      // already stopped. Re-apply the counter power the frame reports.
      const counterPower = battle.counterPower ?? 0;
      if (counterPower > 0) {
        const counterMod = {
          amount: counterPower,
          expiresAtTurn: state.turn,
          battleScoped: true as const,
        };
        if (targetId === `${defenderPlayer}-leader`) {
          state.players[defenderPlayer].leaderPowerModifiers.push(counterMod);
        } else {
          const targetCard = state.players[defenderPlayer].board.find(
            (c) => c.instanceId === targetId,
          );
          if (targetCard) {
            targetCard.powerModifiers = [
              ...(targetCard.powerModifiers ?? []),
              counterMod,
            ];
          }
        }
      }

      const paidCostIds: string[] = [];
      if (
        step.prompt === "target" &&
        this.#lastPaidCost &&
        this.#lastPaidCost.turn === snapshot.turn &&
        this.#lastPaidCost.source === step.source
      ) {
        const defender = state.players[defenderPlayer];
        for (const simCardId of this.#lastPaidCost.cards) {
          const eid = engineOf.get(simCardId);
          if (!eid) continue;
          const trashIdx = defender.trash.findIndex(
            (c) => c.instanceId === eid,
          );
          if (trashIdx >= 0) {
            const [restored] = defender.trash.splice(trashIdx, 1);
            if (restored) {
              defender.hand.push(restored);
              paidCostIds.push(eid);
            }
          }
        }
      }

      const attackAction = getLegalActions(state, attackerPlayer).find(
        (a) =>
          a.type === "attack" &&
          a.attackerInstanceId === attackerId &&
          a.targetInstanceId === targetId,
      );
      if (!attackAction) return undefined;
      let current = applyAction(state, {
        ...attackAction,
        revision: state.revision,
      }).state;

      // Advance past any attacker-side `[When Attacking]` prompts first.
      for (
        let guard = 0;
        guard < 6 && current.activePlayer !== defenderPlayer;
        guard++
      ) {
        const attackerActions = getLegalActions(current, current.activePlayer);
        const skipOrPass =
          attackerActions.find(
            (a) =>
              a.type === "resolve-effect" &&
              (a.option.kind === "skip" ||
                (a.option.kind === "confirm" && a.option.choice === "done")),
          ) ?? attackerActions[0];
        if (!skipOrPass) break;
        current = applyAction(current, {
          ...skipOrPass,
          revision: current.revision,
        }).state;
      }

      // If OPlayTCG already collected the activation cost in the prior frame,
      // replay the opt-in and exact paid cost card(s) so the engine lands on
      // the target-selection prompt with the policy head.
      if (paidCostIds.length > 0 && current.activePlayer === defenderPlayer) {
        const remainingCost = [...paidCostIds];
        for (let guard = 0; guard < 6; guard++) {
          const acts = observe(current, defenderPlayer).legalActions;
          const applyOpt = acts.find(
            (a) =>
              a.type === "resolve-effect" &&
              a.option.kind === "confirm" &&
              a.option.choice !== "done",
          );
          if (applyOpt) {
            current = applyAction(current, {
              ...applyOpt,
              revision: current.revision,
            }).state;
            continue;
          }
          if (remainingCost.length === 0) break;
          const nextCostId = remainingCost[0]!;
          const costAct = acts.find(
            (a) =>
              a.type === "resolve-effect" &&
              a.option.kind === "card" &&
              a.option.card.instanceId === nextCostId,
          );
          if (!costAct) break;
          remainingCost.shift();
          current = applyAction(current, {
            ...costAct,
            revision: current.revision,
          }).state;
        }
      }

      const defenderOffers = observe(current, defenderPlayer).legalActions;
      if (
        !defenderOffers.some(
          (a) => a.type === "resolve-effect" || a.type === "resolve-trigger",
        )
      ) {
        return undefined;
      }
      const leader = snapshot.players[defenderPlayer].leader.cardNumber;
      return {
        state: current,
        simIds,
        seat: defenderPlayer,
        snapshotTurn: snapshot.turn,
        deck: { leader, cards: ownDeck },
      };
    } catch {
      return undefined;
    }
  }

  /**
   * Replays a Character's `[On Play]` when its prompt was not reached from
   * `#replay` -- either an opponent's `[On Play]` asking our seat for a choice
   * (`OP17-049` Charlotte Linlin) or a Character just put onto our board by
   * another effect (`OP15-061` Ohm via `pendingHandPlay`) -- so the policy
   * head answers the engine's real `resolve-effect`.
   */
  #reconstructCardEffect(
    snapshot: TableSnapshot,
    step: EffectStep,
  ): InEffect | undefined {
    if (!step.source || !step.sourceCard) return undefined;
    try {
      const { state, simIds, ownDeck } = importPosition({
        ...snapshot,
        step: { kind: "main" },
      });
      const casterPlayer = snapshot.turnPlayer;
      const mySeat = snapshot.seat;
      const engineOf = inverseMap(simIds);
      const sourceId = engineOf.get(step.source);
      if (!sourceId) return undefined;

      const caster = state.players[casterPlayer];
      const boardIdx = caster.board.findIndex((c) => c.instanceId === sourceId);
      if (boardIdx < 0) return undefined;
      if (
        casterPlayer === mySeat &&
        caster.board[boardIdx]!.playedTurn !== state.turn
      ) {
        return undefined;
      }
      const [onBoard] = caster.board.splice(boardIdx, 1);
      if (!onBoard) return undefined;
      caster.hand.push({
        instanceId: onBoard.instanceId,
        cardNumber: onBoard.cardNumber,
      });

      const printedCost = cards.get(onBoard.cardNumber)?.cost ?? 0;
      let borrowedFromDonDeck = 0;
      while (
        caster.activeDon.length < printedCost &&
        caster.restedDon.length > 0
      ) {
        caster.activeDon.push(caster.restedDon.pop()!);
      }
      while (
        caster.activeDon.length < printedCost &&
        caster.donDeck.length > 0
      ) {
        caster.activeDon.push(caster.donDeck.pop()!);
        borrowedFromDonDeck += 1;
      }

      const playAction = getLegalActions(state, casterPlayer).find(
        (a) => a.type === "play-card" && a.cardInstanceId === sourceId,
      );
      if (!playAction) return undefined;
      let current = applyAction(state, {
        ...playAction,
        revision: state.revision,
      }).state;
      while (
        borrowedFromDonDeck > 0 &&
        current.players[casterPlayer].restedDon.length > 0
      ) {
        current.players[casterPlayer].donDeck.push(
          current.players[casterPlayer].restedDon.pop()!,
        );
        borrowedFromDonDeck -= 1;
      }

      for (
        let guard = 0;
        guard < 4 && current.activePlayer !== mySeat;
        guard++
      ) {
        const oppActs = getLegalActions(current, current.activePlayer);
        const nextAct =
          oppActs.find(
            (a) =>
              a.type === "resolve-effect" &&
              (a.option.kind === "confirm" || a.option.kind === "skip"),
          ) ?? oppActs[0];
        if (!nextAct) break;
        current = applyAction(current, {
          ...nextAct,
          revision: current.revision,
        }).state;
      }

      const myOffers = observe(current, mySeat).legalActions;
      if (
        !myOffers.some(
          (a) => a.type === "resolve-effect" || a.type === "resolve-trigger",
        )
      ) {
        return undefined;
      }
      const leader = snapshot.players[mySeat].leader.cardNumber;
      return {
        state: current,
        simIds,
        seat: mySeat,
        snapshotTurn: snapshot.turn,
        deck: { leader, cards: ownDeck },
      };
    } catch {
      return undefined;
    }
  }

  /**
   * Evaluates candidate post-choice positions with `CompactModel`'s PPO value
   * head when the prompt cannot be reached by replaying our own prior action.
   */
  async #decideByValue(
    snapshot: TableSnapshot,
    step: EffectStep,
  ): Promise<Decision | undefined> {
    let imported: ReturnType<typeof importPosition>;
    try {
      imported = importPosition({ ...snapshot, step: { kind: "main" } });
    } catch {
      return undefined;
    }
    const { state, simIds, ownDeck } = imported;
    const seat = snapshot.seat;
    const leader = snapshot.players[seat].leader.cardNumber;
    const deck = { leader, cards: ownDeck };
    const engineOf = inverseMap(simIds);

    if (step.prompt === "mode" && step.modes && step.modes.length > 0) {
      const available = step.modes
        .map((mode, idx) => ({ ...mode, idx }))
        .filter((mode) => mode.available);
      if (available.length === 0) return undefined;
      if (available.length === 1) {
        return {
          move: { kind: "choose", cards: [], modeIndex: available[0]!.idx },
          summary: `evaluated mode ${available[0]!.idx}`,
          offered: available.map((m) => m.text),
        };
      }
      const states: GameState[] = [];
      for (const mode of available) {
        const next = structuredClone(state);
        await this.#applyApproximateMode(next, simIds, seat, deck, mode.text);
        states.push(next);
      }
      const values = await this.#scoreStates(
        states,
        seat,
        deck,
        step.sourceCard ?? leader,
      );
      let best = 0;
      for (let i = 1; i < values.length; i++) {
        if (values[i]! > values[best]!) best = i;
      }
      const bestVal = values[best];
      return {
        move: { kind: "choose", cards: [], modeIndex: available[best]!.idx },
        summary: `evaluated mode: ${available[best]!.text}`,
        ...(bestVal === undefined ? {} : { value: bestVal }),
        offered: available.map((m) => m.text),
      };
    }

    if (step.prompt === "replacement" && step.replacement) {
      const rep = step.replacement;
      const targetEngineId = engineOf.get(rep.target);
      if (!targetEngineId) return undefined;

      const declined = structuredClone(state);
      this.#removeBoardCard(
        declined,
        seat,
        targetEngineId,
        rep.removal ?? "trash",
      );

      if (rep.costKind === "trashFromHand") {
        if (step.candidates.length < rep.count) {
          return {
            move: { kind: "choose", cards: [], decline: true },
            summary: "evaluated replacement: insufficient cards to pay",
            offered: ["decline"],
          };
        }
        const costCards = await this.#pickCardsToSpendByValue(
          state,
          simIds,
          seat,
          deck,
          step.candidates,
          rep.count,
        );
        const saved = structuredClone(state);
        for (const simId of costCards) {
          const eid = engineOf.get(simId);
          if (eid) this.#moveHandCardToTrash(saved, seat, eid);
        }
        const [vDecline, vSave] = await this.#scoreStates(
          [declined, saved],
          seat,
          deck,
          step.sourceCard ?? leader,
        );
        if ((vSave ?? -2) > (vDecline ?? -2)) {
          return {
            move: { kind: "choose", cards: costCards },
            summary: `evaluated replacement: save ${rep.target}`,
            ...(vSave === undefined ? {} : { value: vSave }),
            offered: ["save", "decline"],
          };
        }
        return {
          move: { kind: "choose", cards: [], decline: true },
          summary: `evaluated replacement: let ${rep.target} leave`,
          ...(vDecline === undefined ? {} : { value: vDecline }),
          offered: ["save", "decline"],
        };
      }

      if (rep.costKind === "trashToDeck") {
        if (step.candidates.length < rep.count) {
          return {
            move: { kind: "choose", cards: [], decline: true },
            summary: "evaluated replacement: insufficient trash cards",
            offered: ["decline"],
          };
        }
        const chosen = step.candidates.slice(0, rep.count);
        const saved = structuredClone(state);
        for (const simId of chosen) {
          const eid = engineOf.get(simId);
          const idx = saved.players[seat].trash.findIndex(
            (c) => c.instanceId === eid,
          );
          if (idx >= 0) {
            const [moved] = saved.players[seat].trash.splice(idx, 1);
            if (moved) saved.players[seat].deck.push(moved);
          }
        }
        const [vDecline, vSave] = await this.#scoreStates(
          [declined, saved],
          seat,
          deck,
          step.sourceCard ?? leader,
        );
        return (vSave ?? -2) >= (vDecline ?? -2)
          ? {
              move: { kind: "choose", cards: chosen },
              summary: `evaluated replacement: save ${rep.target}`,
              ...(vSave === undefined ? {} : { value: vSave }),
              offered: ["save", "decline"],
            }
          : {
              move: { kind: "choose", cards: [], decline: true },
              summary: `evaluated replacement: let ${rep.target} leave`,
              ...(vDecline === undefined ? {} : { value: vDecline }),
              offered: ["save", "decline"],
            };
      }
    }

    if (
      (step.prompt === "discard" || step.prompt === "cost") &&
      step.candidates.length > 0
    ) {
      const count = Math.max(step.min ?? 1, 1);
      if (step.candidates.length < count) {
        return step.optional
          ? {
              move: { kind: "choose", cards: [], decline: true },
              summary: "evaluated cost: cannot pay required count",
              offered: ["decline"],
            }
          : undefined;
      }
      const chosen = await this.#pickCardsToSpendByValue(
        state,
        simIds,
        seat,
        deck,
        step.candidates,
        count,
      );
      return {
        move: { kind: "choose", cards: chosen },
        summary: `evaluated ${step.prompt}: ${chosen.join(", ")}`,
        offered: step.candidates,
      };
    }

    if (step.prompt === "search" && step.candidates.length === 0) {
      return {
        move: { kind: "choose", cards: [], decline: step.optional !== false },
        summary: "evaluated search: none",
        offered: ["none"],
      };
    }

    if (step.prompt === "search" && step.candidates.length > 0) {
      const count = Math.min(
        Math.max(1, step.remaining),
        step.candidates.length,
      );
      const revealedById = new Map(
        step.revealed.map((card) => [card.id, card.cardNumber]),
      );
      for (const side of [snapshot.players.p1, snapshot.players.p2]) {
        for (const card of side.trash)
          revealedById.set(card.id, card.cardNumber);
      }
      const chosen: string[] = [];
      let current = structuredClone(state);
      for (let pickIdx = 0; pickIdx < count; pickIdx++) {
        const pool = step.candidates.filter(
          (id) => !chosen.includes(id) && revealedById.has(id),
        );
        if (pool.length === 0) break;
        const states: GameState[] = [];
        for (const id of pool) {
          const next = structuredClone(current);
          const cardNumber = engineCardNumber(revealedById.get(id)!);
          next.players[seat].hand.push({
            instanceId: `${seat}-eval-${pickIdx}-${id}`,
            cardNumber,
          });
          states.push(next);
        }
        const includeNone =
          step.optional !== false && chosen.length >= (step.min ?? 0);
        if (includeNone) states.push(structuredClone(current));
        const values = await this.#scoreStates(
          states,
          seat,
          deck,
          step.sourceCard ?? leader,
        );
        let best = 0;
        for (let i = 1; i < values.length; i++) {
          if (values[i]! > values[best]!) best = i;
        }
        if (includeNone && best === pool.length) break;
        chosen.push(pool[best]!);
        current = states[best]!;
      }
      return {
        move:
          chosen.length > 0
            ? { kind: "choose", cards: chosen }
            : { kind: "choose", cards: [], decline: step.optional !== false },
        summary: `evaluated search: ${chosen.join(", ") || "none"}`,
        offered: step.candidates,
      };
    }

    if (step.prompt === "play" && step.candidates.length > 0) {
      const cardNumberOf = new Map<string, string>();
      const ownSide = snapshot.players[seat];
      if (Array.isArray(ownSide.hand)) {
        for (const c of ownSide.hand) cardNumberOf.set(c.id, c.cardNumber);
      }
      for (const c of ownSide.trash) cardNumberOf.set(c.id, c.cardNumber);
      for (const c of step.revealed) cardNumberOf.set(c.id, c.cardNumber);

      const pool = step.candidates.filter((id) => cardNumberOf.has(id));
      if (pool.length > 0) {
        const states: GameState[] = [];
        for (const id of pool) {
          const next = structuredClone(state);
          const eid = engineOf.get(id);
          if (eid) {
            next.players[seat].hand = next.players[seat].hand.filter(
              (c) => c.instanceId !== eid,
            );
            next.players[seat].trash = next.players[seat].trash.filter(
              (c) => c.instanceId !== eid,
            );
          }
          if (next.players[seat].board.length >= 5) {
            next.players[seat].board.sort(
              (a, b) =>
                currentPower(next, seat, a.instanceId) -
                currentPower(next, seat, b.instanceId),
            );
            const removed = next.players[seat].board.shift();
            if (removed) {
              next.players[seat].trash.push({
                instanceId: removed.instanceId,
                cardNumber: removed.cardNumber,
              });
            }
          }
          next.players[seat].board.push({
            instanceId: eid ?? `${seat}-eval-play-${id}`,
            cardNumber: engineCardNumber(cardNumberOf.get(id)!),
            rested: false,
            playedTurn: next.turn,
            attachedDon: [],
          });
          states.push(next);
        }
        const includeNone = step.optional !== false && (step.min ?? 0) === 0;
        if (includeNone) states.push(structuredClone(state));
        const values = await this.#scoreStates(
          states,
          seat,
          deck,
          step.sourceCard ?? leader,
        );
        let best = 0;
        for (let i = 1; i < values.length; i++) {
          if (values[i]! > values[best]!) best = i;
        }
        const bestVal = values[best];
        if (includeNone && best === pool.length) {
          return {
            move: { kind: "choose", cards: [], decline: true },
            summary: "evaluated play: decline",
            ...(bestVal === undefined ? {} : { value: bestVal }),
            offered: pool,
          };
        }
        return {
          move: { kind: "choose", cards: [pool[best]!] },
          summary: `evaluated play: ${pool[best]!}`,
          ...(bestVal === undefined ? {} : { value: bestVal }),
          offered: pool,
        };
      }
    }

    if (step.prompt === "play-room" && step.candidates.length > 0) {
      if (step.candidates.length === 1) {
        return {
          move: { kind: "choose", cards: [step.candidates[0]!] },
          summary: `evaluated play-room: ${step.candidates[0]!}`,
          offered: step.candidates,
        };
      }
      const states: GameState[] = [];
      for (const id of step.candidates) {
        const next = structuredClone(state);
        const eid = engineOf.get(id);
        if (eid) this.#removeBoardCard(next, seat, eid, "trash");
        if (step.playRoomCard) {
          const incomingEid = engineOf.get(step.playRoomCard.id);
          if (incomingEid) {
            next.players[seat].hand = next.players[seat].hand.filter(
              (c) => c.instanceId !== incomingEid,
            );
            next.players[seat].trash = next.players[seat].trash.filter(
              (c) => c.instanceId !== incomingEid,
            );
          }
          next.players[seat].board.push({
            instanceId:
              incomingEid ?? `${seat}-eval-playroom-${step.playRoomCard.id}`,
            cardNumber: engineCardNumber(step.playRoomCard.cardNumber),
            rested: step.playRoomRested === true,
            playedTurn: next.turn,
            attachedDon: [],
          });
        }
        states.push(next);
      }
      const values = await this.#scoreStates(
        states,
        seat,
        deck,
        step.sourceCard ?? leader,
      );
      let best = 0;
      for (let i = 1; i < values.length; i++) {
        if (values[i]! > values[best]!) best = i;
      }
      const bestVal = values[best];
      return {
        move: { kind: "choose", cards: [step.candidates[best]!] },
        summary: `evaluated play-room: ${step.candidates[best]!}`,
        ...(bestVal === undefined ? {} : { value: bestVal }),
        offered: step.candidates,
      };
    }

    if (
      step.verbs?.some((v) => v.kind === "damageReplacement") &&
      step.candidates.length > 0
    ) {
      const states: GameState[] = [];
      const labels: string[] = [];
      for (const id of step.candidates) {
        const next = structuredClone(state);
        const eid = engineOf.get(id);
        if (eid) this.#removeBoardCard(next, seat, eid, "trash");
        states.push(next);
        labels.push(id);
      }
      const canTakeDamage = state.players[seat].life.length > 0;
      if (canTakeDamage) {
        const takeDamage = structuredClone(state);
        const topLife = takeDamage.players[seat].life.shift();
        if (topLife) {
          takeDamage.players[seat].hand.push({
            instanceId: topLife.instanceId,
            cardNumber: topLife.cardNumber,
          });
        }
        states.push(takeDamage);
        labels.push("decline");
      }
      const values = await this.#scoreStates(
        states,
        seat,
        deck,
        step.sourceCard ?? leader,
      );
      let best = 0;
      for (let i = 1; i < values.length; i++) {
        if (values[i]! > values[best]!) best = i;
      }
      const bestVal = values[best];
      if (canTakeDamage && best === step.candidates.length) {
        return {
          move: { kind: "choose", cards: [], decline: true },
          summary: "evaluated damage replacement: take Life damage",
          ...(bestVal === undefined ? {} : { value: bestVal }),
          offered: labels,
        };
      }
      return {
        move: { kind: "choose", cards: [step.candidates[best]!] },
        summary: `evaluated damage replacement: ${step.candidates[best]!}`,
        ...(bestVal === undefined ? {} : { value: bestVal }),
        offered: labels,
      };
    }

    if (step.prompt === "don-count") {
      const minCount = Math.max(0, step.min ?? 0);
      const maxCount = Math.max(minCount, step.remaining);
      const isDeckToLife = step.verbs?.some((v) => v.kind === "deckToLife");
      const isGiveDon = step.verbs?.some((v) => v.kind === "giveDon");
      if (isDeckToLife || isGiveDon) {
        const targetEngineId =
          (step.candidates[0] ? engineOf.get(step.candidates[0]) : undefined) ??
          `${seat}-leader`;
        const states: GameState[] = [];
        const counts: number[] = [];
        for (let count = minCount; count <= maxCount; count++) {
          const next = structuredClone(state);
          if (isDeckToLife) {
            const taken = next.players[seat].deck.splice(0, count);
            for (const card of taken) {
              next.players[seat].life.unshift({
                instanceId: card.instanceId,
                cardNumber: card.cardNumber,
                faceUp: false,
              });
            }
          } else if (count > 0) {
            this.#applyVerbsToTarget(next, seat, targetEngineId, [
              { kind: "giveDon", amount: count },
            ]);
          }
          states.push(next);
          counts.push(count);
        }
        const values = await this.#scoreStates(
          states,
          seat,
          deck,
          step.sourceCard ?? leader,
        );
        let best = 0;
        for (let i = 1; i < values.length; i++) {
          if (values[i]! > values[best]!) best = i;
        }
        const chosenCount = counts[best]!;
        const bestVal = values[best];
        return {
          move: {
            kind: "choose",
            cards: [],
            count: chosenCount,
            ...(chosenCount === 0 && minCount === 0 ? { decline: true } : {}),
          },
          summary: `evaluated count: ${chosenCount}`,
          ...(bestVal === undefined ? {} : { value: bestVal }),
          offered: counts.map(String),
        };
      }
    }

    if (step.prompt === "don-return") {
      const options: {
        pool: "rested" | "active" | "attached";
        hostSimId?: string;
        label: string;
        state: GameState;
      }[] = [];
      if (state.players[seat].restedDon.length > 0) {
        const next = structuredClone(state);
        const removed = next.players[seat].restedDon.pop();
        if (removed) next.players[seat].donDeck.push(removed);
        options.push({ pool: "rested", label: "rested", state: next });
      }
      if (state.players[seat].activeDon.length > 0) {
        const next = structuredClone(state);
        const removed = next.players[seat].activeDon.pop();
        if (removed) next.players[seat].donDeck.push(removed);
        options.push({ pool: "active", label: "active", state: next });
      }
      for (const simId of step.candidates) {
        const eid = engineOf.get(simId);
        if (!eid) continue;
        if (
          eid === `${seat}-leader` &&
          state.players[seat].leaderAttachedDon.length > 0
        ) {
          const next = structuredClone(state);
          const removed = next.players[seat].leaderAttachedDon.pop();
          if (removed) next.players[seat].donDeck.push(removed);
          options.push({
            pool: "attached",
            hostSimId: simId,
            label: `attached:${simId}`,
            state: next,
          });
        } else {
          const card = state.players[seat].board.find(
            (c) => c.instanceId === eid && (c.attachedDon?.length ?? 0) > 0,
          );
          if (card) {
            const next = structuredClone(state);
            const nextCard = next.players[seat].board.find(
              (c) => c.instanceId === eid,
            );
            const removed = nextCard?.attachedDon?.pop();
            if (removed) next.players[seat].donDeck.push(removed);
            options.push({
              pool: "attached",
              hostSimId: simId,
              label: `attached:${simId}`,
              state: next,
            });
          }
        }
      }
      if (options.length > 0) {
        const values = await this.#scoreStates(
          options.map((o) => o.state),
          seat,
          deck,
          step.sourceCard ?? leader,
        );
        let best = 0;
        for (let i = 1; i < values.length; i++) {
          if (values[i]! > values[best]!) best = i;
        }
        const pick = options[best]!;
        const bestVal = values[best];
        return {
          move: {
            kind: "choose",
            cards: pick.hostSimId ? [pick.hostSimId] : [],
            donPool: pick.pool,
          },
          summary: `evaluated don-return: ${pick.label}`,
          ...(bestVal === undefined ? {} : { value: bestVal }),
          offered: options.map((o) => o.label),
        };
      }
    }

    if (
      (step.prompt === "target" || step.prompt === undefined) &&
      step.candidates.length > 0 &&
      step.verbs &&
      step.verbs.length > 0
    ) {
      // A defensive battle-power buff (Counter Event or `[On Your Opponent's
      // Attack]` `+N` power) lasts only for the current battle, so buffing an
      // unattacked Character or declining after paying the cost wastes it.
      if (
        step.battle &&
        snapshot.turnPlayer !== snapshot.seat &&
        step.verbs.every((v) => v.kind === "power" && (v.amount ?? 0) > 0) &&
        step.candidates.includes(step.battle.target)
      ) {
        return {
          move: { kind: "choose", cards: [step.battle.target] },
          summary: `evaluated target: ${step.battle.target}`,
          offered: step.candidates,
        };
      }
      const targetMax = Math.min(
        Math.max(1, step.remaining),
        step.candidates.length,
      );
      const minNeeded = step.min ?? 0;
      const isHostile = step.verbs.every(
        (v) =>
          v.kind === "ko" ||
          v.kind === "trash" ||
          v.kind === "toHand" ||
          v.kind === "toDeckBottom" ||
          v.kind === "rest" ||
          (v.kind === "power" && (v.amount ?? 0) < 0) ||
          (v.kind === "cost" && (v.amount ?? 0) < 0),
      );
      const isRestOnly = step.verbs.every((v) => v.kind === "rest");
      const isMidBattlePowerDebuff =
        Boolean(step.battle) &&
        snapshot.turnPlayer !== snapshot.seat &&
        step.verbs.every((v) => v.kind === "power" && (v.amount ?? 0) < 0);
      const isRestedDonGift = step.verbs.every((v) => v.kind === "giveDon");
      const oppSide = snapshot.players[seat === "p1" ? "p2" : "p1"];
      const oppIds = new Set<string>([
        oppSide.leader.id,
        ...oppSide.characters.map((c) => c.id),
        ...(oppSide.stage ? [oppSide.stage.id] : []),
      ]);
      const isAlreadyRested = (id: string): boolean =>
        (oppSide.leader.id === id && oppSide.leader.rested) ||
        oppSide.characters.some((c) => c.id === id && c.rested);
      const isLiveBattleThreat = (id: string): boolean =>
        id === step.battle?.attacker || !isAlreadyRested(id);
      const chosen: string[] = [];
      let current = structuredClone(state);
      for (let pickIdx = 0; pickIdx < targetMax; pickIdx++) {
        const rawPool = step.candidates.filter((id) => !chosen.includes(id));
        if (rawPool.length === 0) break;
        const rawOppPool = isHostile
          ? rawPool.filter((id) => oppIds.has(id))
          : [];
        const oppPool =
          isRestOnly && rawOppPool.some((id) => !isAlreadyRested(id))
            ? rawOppPool.filter((id) => !isAlreadyRested(id))
            : isMidBattlePowerDebuff &&
                rawOppPool.some((id) => isLiveBattleThreat(id))
              ? rawOppPool.filter((id) => isLiveBattleThreat(id))
              : rawOppPool;
        const ownPool = isRestedDonGift
          ? rawPool.filter((id) => !oppIds.has(id))
          : [];
        const pool =
          oppPool.length > 0 ? oppPool : ownPool.length > 0 ? ownPool : rawPool;
        const states: GameState[] = [];
        const currentEngineOf = inverseMap(simIds);
        for (const id of pool) {
          const next = structuredClone(current);
          const eid = currentEngineOf.get(id);
          if (eid) this.#applyVerbsToTarget(next, seat, eid, step.verbs);
          states.push(next);
        }
        // Never decline the first target of a strictly hostile effect (e.g. an
        // already-paid `-3000` power debuff) when an opponent target exists, or
        // a rested-DON!! attachment (`OP13-120`, `ST21-001`) when rested DON!!
        // are available in the cost area -- matching the engine's unconditional
        // `attach-don` transition.
        const mustHitEnemy =
          isHostile && oppPool.length > 0 && chosen.length === 0;
        const mustAttachRestedDon =
          isRestedDonGift &&
          ownPool.length > 0 &&
          current.players[seat].restedDon.length > 0;
        const canStop =
          !mustHitEnemy &&
          !mustAttachRestedDon &&
          (step.optional !== false || minNeeded === 0) &&
          chosen.length >= minNeeded;
        if (canStop) states.push(structuredClone(current));
        const values = await this.#scoreStates(
          states,
          seat,
          deck,
          step.sourceCard ?? leader,
        );
        let best = 0;
        for (let i = 1; i < values.length; i++) {
          if (values[i]! > values[best]!) best = i;
        }
        if (canStop && best === pool.length) break;
        chosen.push(pool[best]!);
        current = states[best]!;
      }
      return {
        move:
          chosen.length > 0
            ? { kind: "choose", cards: chosen }
            : { kind: "choose", cards: [], decline: minNeeded === 0 },
        summary: `evaluated target: ${chosen.join(", ") || "none"}`,
        offered: step.candidates,
      };
    }

    if (step.prompt === "order" && step.candidates.length > 0) {
      if (step.revealed.length > 0) {
        const withTop = structuredClone(state);
        for (const rev of step.revealed) {
          withTop.players[seat].hand.push({
            instanceId: `${seat}-eval-scry-${rev.id}`,
            cardNumber: engineCardNumber(rev.cardNumber),
          });
        }
        const withUnknown = structuredClone(state);
        const fillers = withUnknown.players[seat].deck.slice(
          0,
          step.revealed.length,
        );
        withUnknown.players[seat].hand.push(...fillers);
        const [vKeepTop, vBottom] = await this.#scoreStates(
          [withTop, withUnknown],
          seat,
          deck,
          step.sourceCard ?? leader,
        );
        const position = (vKeepTop ?? 0) >= (vBottom ?? 0) ? "top" : "bottom";
        return {
          move: { kind: "choose", cards: [...step.candidates], position },
          summary: `evaluated order: ${position}`,
          offered: ["top", "bottom"],
        };
      }
      return {
        move: { kind: "choose", cards: [...step.candidates] },
        summary: "evaluated order",
        offered: step.candidates,
      };
    }

    if (step.prompt === "position") {
      const cardId = step.candidates[0];
      const ownSide = snapshot.players[seat];
      const knownCardNumber =
        (cardId && Array.isArray(ownSide.hand)
          ? ownSide.hand.find((c) => c.id === cardId)?.cardNumber
          : undefined) ??
        (cardId
          ? ownSide.trash.find((c) => c.id === cardId)?.cardNumber
          : undefined) ??
        (cardId
          ? step.revealed.find((c) => c.id === cardId)?.cardNumber
          : undefined);
      const topState = structuredClone(state);
      const bottomState = structuredClone(state);
      if (knownCardNumber) {
        const number = engineCardNumber(knownCardNumber);
        topState.players[seat].life.unshift({
          instanceId: `${seat}-eval-pos-top`,
          cardNumber: number,
          faceUp: true,
        });
        bottomState.players[seat].life.push({
          instanceId: `${seat}-eval-pos-bottom`,
          cardNumber: number,
          faceUp: true,
        });
      }
      const [vTop, vBottom] = await this.#scoreStates(
        [topState, bottomState],
        seat,
        deck,
        step.sourceCard ?? leader,
      );
      const position = (vTop ?? 0) >= (vBottom ?? 0) ? "top" : "bottom";
      const bestVal = position === "top" ? vTop : vBottom;
      return {
        move: {
          kind: "choose",
          cards: cardId ? [cardId] : [],
          position,
        },
        summary: `evaluated position: ${position}`,
        ...(bestVal === undefined ? {} : { value: bestVal }),
        offered: ["top", "bottom"],
      };
    }

    return undefined;
  }

  async #pickCardsToSpendByValue(
    baseState: GameState,
    simIds: ReadonlyMap<string, string>,
    seat: PlayerId,
    deck: Replay["deck"],
    candidates: readonly string[],
    count: number,
  ): Promise<string[]> {
    const engineOf = inverseMap(simIds);
    const chosen: string[] = [];
    let current = structuredClone(baseState);
    const sourceCard = deck.leader;
    for (let stepIdx = 0; stepIdx < count; stepIdx++) {
      const remaining = candidates.filter((id) => !chosen.includes(id));
      if (remaining.length === 0) break;
      if (remaining.length === 1) {
        chosen.push(remaining[0]!);
        break;
      }
      const states = remaining.map((simId) => {
        const next = structuredClone(current);
        const eid = engineOf.get(simId);
        if (eid) this.#moveHandCardToTrash(next, seat, eid);
        return next;
      });
      const values = await this.#scoreStates(states, seat, deck, sourceCard);
      let best = 0;
      for (let i = 1; i < values.length; i++) {
        if (values[i]! > values[best]!) best = i;
      }
      chosen.push(remaining[best]!);
      current = states[best]!;
    }
    return chosen;
  }

  #moveHandCardToTrash(
    state: GameState,
    player: PlayerId,
    engineId: string,
  ): void {
    const hand = state.players[player].hand;
    const idx = hand.findIndex((c) => c.instanceId === engineId);
    if (idx >= 0) {
      const [removed] = hand.splice(idx, 1);
      if (removed) state.players[player].trash.push(removed);
    }
  }

  #removeBoardCard(
    state: GameState,
    owner: PlayerId,
    engineId: string,
    destination: "trash" | "deck" | "hand",
  ): void {
    const board = state.players[owner].board;
    const idx = board.findIndex((c) => c.instanceId === engineId);
    if (idx < 0) return;
    const [removed] = board.splice(idx, 1);
    if (!removed) return;
    state.players[owner].restedDon.push(...(removed.attachedDon ?? []));
    const plain: CardInstance = {
      instanceId: removed.instanceId,
      cardNumber: removed.cardNumber,
    };
    if (destination === "hand") state.players[owner].hand.push(plain);
    else if (destination === "deck") state.players[owner].deck.push(plain);
    else state.players[owner].trash.push(plain);
  }

  #applyVerbsToTarget(
    state: GameState,
    viewer: PlayerId,
    engineId: string,
    verbs: readonly { kind: string; amount?: number }[],
  ): void {
    const owner: PlayerId =
      engineId === "p1-leader" ||
      state.players.p1.board.some((c) => c.instanceId === engineId)
        ? "p1"
        : "p2";
    const isLeader = engineId === `${owner}-leader`;
    const findBoard = (): BoardCard | undefined =>
      state.players[owner].board.find((c) => c.instanceId === engineId);

    for (const verb of verbs) {
      switch (verb.kind) {
        case "ko":
        case "trash":
          if (!isLeader) this.#removeBoardCard(state, owner, engineId, "trash");
          break;
        case "toHand":
          if (!isLeader) this.#removeBoardCard(state, owner, engineId, "hand");
          break;
        case "toDeckBottom":
          if (!isLeader) this.#removeBoardCard(state, owner, engineId, "deck");
          break;
        case "rest":
          if (isLeader) state.players[owner].leaderRested = true;
          else {
            const card = findBoard();
            if (card) card.rested = true;
          }
          break;
        case "setActive":
          if (isLeader) state.players[owner].leaderRested = false;
          else {
            const card = findBoard();
            if (card) card.rested = false;
          }
          break;
        case "power": {
          const amount = verb.amount ?? 1000;
          const mod = { amount, expiresAtTurn: state.turn };
          if (isLeader) state.players[owner].leaderPowerModifiers.push(mod);
          else {
            const card = findBoard();
            if (card) {
              card.powerModifiers = [...(card.powerModifiers ?? []), mod];
            }
          }
          break;
        }
        case "cost": {
          const amount = verb.amount ?? -1;
          const card = findBoard();
          if (card) {
            card.costModifiers = [
              ...(card.costModifiers ?? []),
              { amount, expiresAtTurn: state.turn },
            ];
          }
          break;
        }
        case "giveDon": {
          const donPool = state.players[viewer].restedDon;
          const count = Math.min(verb.amount ?? 1, donPool.length);
          const taken = donPool.splice(0, count);
          if (isLeader) {
            state.players[owner].leaderAttachedDon.push(...taken);
          } else {
            const card = findBoard();
            if (card) {
              card.attachedDon = [...(card.attachedDon ?? []), ...taken];
            }
          }
          break;
        }
        default:
          break;
      }
    }
  }

  async #applyApproximateMode(
    state: GameState,
    simIds: ReadonlyMap<string, string>,
    seat: PlayerId,
    deck: Replay["deck"],
    text: string,
  ): Promise<void> {
    const lower = text.toLowerCase();
    const numMatch = /(\d+)/.exec(lower);
    const n = numMatch ? Number(numMatch[1]) : 1;
    const opp = other(seat);
    if (
      (lower.includes("opponent") || lower.includes("rival")) &&
      (lower.includes("draw") || lower.includes("roba"))
    ) {
      const drawn = state.players[opp].deck.splice(0, n);
      state.players[opp].hand.push(...drawn);
      return;
    }
    if (
      (lower.includes("you discard") ||
        lower.includes("trash") ||
        lower.includes("descartas")) &&
      !(lower.includes("opponent") || lower.includes("rival"))
    ) {
      const handSimIds = state.players[seat].hand
        .map((c) => simIds.get(c.instanceId))
        .filter((id): id is string => Boolean(id));
      const count = Math.min(n, handSimIds.length);
      if (count > 0) {
        const picked = await this.#pickCardsToSpendByValue(
          state,
          simIds,
          seat,
          deck,
          handSimIds,
          count,
        );
        const engineOf = inverseMap(simIds);
        for (const id of picked) {
          const eid = engineOf.get(id);
          if (eid) this.#moveHandCardToTrash(state, seat, eid);
        }
      }
      return;
    }
    if (
      (lower.includes("draw") || lower.includes("robas")) &&
      !(lower.includes("opponent") || lower.includes("rival"))
    ) {
      const drawn = state.players[seat].deck.splice(0, n);
      state.players[seat].hand.push(...drawn);
      return;
    }
    if (
      (lower.includes("opponent") || lower.includes("rival")) &&
      (lower.includes("discard") ||
        lower.includes("trash") ||
        lower.includes("descarta"))
    ) {
      const removed = state.players[opp].hand.splice(0, n);
      state.players[opp].trash.push(...removed);
    }
  }

  async #scoreStates(
    states: readonly GameState[],
    seat: PlayerId,
    deck: Replay["deck"],
    sourceCardNumber: string,
  ): Promise<number[]> {
    const loaded = this.#loadedModel(deck);
    const fallbackOffer: LegalAction = {
      actionId: "eval:done",
      type: "resolve-effect",
      optionId: "skip",
      effectKind: "mechanic-choice",
      sourceCardNumber,
      option: { kind: "skip" },
      summary: "Done",
    };
    const decisions = states.map((candidate) => {
      const copy = structuredClone(candidate);
      copy.pendingEffect = null;
      copy.pendingTrigger = null;
      if (copy.turnPlayerId === seat) {
        copy.phase = "main";
        copy.activePlayer = seat;
        copy.activeAttack = null;
      }
      const obs = observe(copy, seat);
      const offered =
        obs.legalActions.length > 0 ? obs.legalActions : [fallbackOffer];
      return compactDecision(obs, offered, loaded.compact.rows, {
        ownDeck: deck.cards,
      });
    });
    const scores = await loaded.compact.scoreMany(decisions, (stage) =>
      loaded.compact.runOnCpu(stage),
    );
    return scores.map((score) => score.value);
  }

  /**
   * An effect choice without the engine or value head: the strongest of the
   * opponent's Characters for an effect aimed at them, the first revealed card
   * for a search, and otherwise the first card the sim offers.
   */
  #guess(snapshot: TableSnapshot, step: EffectStep, why: string): Decision {
    const opponent = other(snapshot.seat);
    const theirs = snapshot.players[opponent].characters
      .filter((card) => step.candidates.includes(card.id))
      .sort((a, b) => (b.power ?? 0) - (a.power ?? 0));
    const revealed = step.revealed.find((card) =>
      step.candidates.includes(card.id),
    );
    const pick = theirs[0]?.id ?? revealed?.id ?? step.candidates[0];
    return {
      move: { kind: "choose", cards: pick ? [pick] : [] },
      summary: `guessed (${why})`,
      offered: [],
    };
  }

  #loadedModel(deck: {
    leader: string;
    cards: Record<string, number>;
  }): LoadedSeatModel {
    const adapter = adapterFor(this.#adapters, deck);
    const key = adapter?.deck.id ?? "";
    let loaded = this.#models.get(key);
    if (!loaded) {
      const compact = loadCompact(this.#pack, adapter);
      loaded = { compact, agent: new CompactScorerAgent(compact) };
      this.#models.set(key, loaded);
    }
    return loaded;
  }

  #seat(deck: {
    leader: string;
    cards: Record<string, number>;
  }): CompactScorerAgent {
    return this.#loadedModel(deck).agent.withDeck(deck.cards);
  }

  async #chooseWithCliff(
    state: GameState,
    viewer: PlayerId,
    deck: { leader: string; cards: Record<string, number> },
    observation: GameObservation,
  ): Promise<{ action: LegalAction; value?: number }> {
    const seat = this.#seat(deck);
    const baseAction = await seat.chooseAction(observation);
    if (!isCliffDecision(observation)) {
      return {
        action: baseAction,
        ...(seat.lastValue === undefined ? {} : { value: seat.lastValue }),
      };
    }
    const pilotModel = this.#loadedModel(deck).compact;
    const oppModel = this.#loadedModel({ leader: "", cards: {} }).compact;
    const picked = await chooseWithCliffLookahead(
      state,
      viewer,
      observation,
      pilotModel,
      oppModel,
      deck.cards,
    );
    return {
      action: picked.action,
      ...(picked.value === undefined ? {} : { value: picked.value }),
    };
  }
}

/**
 * The engine's action in the sim's terms. Anything inside a pending effect
 * defers: the plugin performs table actions, and an effect's choices are
 * prompts the sim draws its own way.
 */
export function simMove(
  action: LegalAction,
  simIds: ReadonlyMap<string, string>,
  phase: Phase,
): SimMove {
  const sim = (instanceId: string): string => {
    const id = simIds.get(instanceId);
    if (!id) throw new Error(`no sim card for ${instanceId}`);
    return id;
  };
  switch (action.type) {
    case "mulligan-decision":
      return { kind: action.decision };
    case "play-card":
      return { kind: "play", card: sim(action.cardInstanceId) };
    case "attach-don":
      return { kind: "attach-don", target: sim(action.targetInstanceId) };
    case "attack":
      return {
        kind: "attack",
        attacker: sim(action.attackerInstanceId),
        target: sim(action.targetInstanceId),
      };
    case "block":
      return { kind: "block", blocker: sim(action.blockerInstanceId) };
    case "counter":
      return {
        kind: "counter",
        card: sim(action.cardInstanceId),
        ...(action.targetInstanceId
          ? { target: sim(action.targetInstanceId) }
          : {}),
      };
    case "activate-counter-event":
      return { kind: "counter", card: sim(action.eventInstanceId) };
    case "activate-main":
      return {
        kind: "activate",
        card: sim(action.sourceInstanceId),
        ...(action.targetInstanceId
          ? { target: sim(action.targetInstanceId) }
          : {}),
      };
    case "pass":
      if (phase === "block") return { kind: "no-block" };
      if (phase === "counter") return { kind: "no-counter" };
      if (phase === "main") return { kind: "end-turn" };
      return { kind: "defer", reason: action.summary };
    default:
      return { kind: "defer", reason: action.summary };
  }
}
