import type {
  Agent,
  GameObservation,
  LegalAction,
} from "@one-piece-sim/protocol";
import {
  nextInt,
  seedRng,
  type Plan,
  type RngState,
  type Simulate,
} from "@one-piece-sim/engine-core";
import { chooseGenericRules, type PolicyDecision } from "./generic-policy.js";
import { chooseWithModules, type RulesPolicy } from "./policy-chain.js";
import { createDonLookaheadModule } from "./modules/lookahead-module.js";
import { createDonSequenceModule } from "./modules/don-sequence-module.js";
import { decideModule, type PolicyModule } from "./policy-module.js";
import { LEADERS, policiesForDeck } from "./registry.js";
import { withoutAsideCounters } from "../aside-counters.js";

export { isAsideCounter } from "../aside-counters.js";

export type { Agent } from "@one-piece-sim/protocol";

/**
 * Runners call this before each decision when they can offer lookahead. Agents
 * that do not implement it are unaffected, so this is additive.
 */
export interface SimulatingAgent {
  useSimulator(simulate: Simulate | undefined): void;
  /** Optional deeper hook, for agents that search more than one action ahead. */
  usePlanner?(plan: Plan | undefined): void;
}

export function acceptsSimulator(agent: object): agent is SimulatingAgent {
  return typeof (agent as SimulatingAgent).useSimulator === "function";
}

export class FirstLegalAgent implements Agent {
  async chooseAction(observation: GameObservation): Promise<LegalAction> {
    const action = observation.legalActions[0];
    if (!action) throw new Error("NO_LEGAL_ACTION");
    return action;
  }
}

export class SeededRandomAgent implements Agent {
  #rng: RngState;

  constructor(seed: string) {
    this.#rng = seedRng(seed);
  }

  async chooseAction(observation: GameObservation): Promise<LegalAction> {
    if (observation.legalActions.length === 0)
      throw new Error("NO_LEGAL_ACTION");
    const result = nextInt(this.#rng, observation.legalActions.length);
    this.#rng = result.state;
    return observation.legalActions[result.value]!;
  }
}

export class GenericRulesAgent implements Agent {
  async chooseAction(observation: GameObservation): Promise<LegalAction> {
    return chooseGenericRules(withoutAsideCounters(observation)).action;
  }
}

export class RulesFirstAgent extends GenericRulesAgent {}

abstract class ComposedRulesAgent implements Agent, SimulatingAgent {
  #lastDecision: PolicyDecision | undefined;
  #simulate: Simulate | undefined;
  #plan: Plan | undefined;

  useSimulator(simulate: Simulate | undefined): void {
    this.#simulate = simulate;
  }

  usePlanner(plan: Plan | undefined): void {
    this.#plan = plan;
  }

  protected simulate(): Simulate | undefined {
    return this.#simulate;
  }

  protected plan(): Plan | undefined {
    return this.#plan;
  }

  /** Legacy hook. Subclasses that use the registry override `modules` instead. */
  protected policies(): readonly RulesPolicy[] {
    return [];
  }

  protected modules(): readonly PolicyModule[] {
    return this.policies().map((policy, index) =>
      decideModule(`policy-${index}`, policy),
    );
  }

  async chooseAction(observation: GameObservation): Promise<LegalAction> {
    const policyDecision = chooseWithModules(
      withoutAsideCounters(observation),
      this.modules(),
    );
    this.#lastDecision = policyDecision;
    return policyDecision.action;
  }

  get lastDecision(): PolicyDecision | undefined {
    return this.#lastDecision ? structuredClone(this.#lastDecision) : undefined;
  }
}

/**
 * Agent whose behaviour comes entirely from the policy registry. Adding a
 * matchup means adding one `registerPolicy` entry, not editing this class.
 */
export interface RegistryAgentOptions {
  /**
   * Enable one-ply DON!! lookahead.
   *
   * Off by default: it changes most games it touches and moves no deck. The
   * simulator and the module are kept because the mechanism is sound and
   * cheap; what is missing is a better objective than "count the viable
   * attacks after this attachment". Turn it on to iterate on that.
   */
  donLookahead?: boolean;
  /**
   * Enable multi-ply DON!! sequencing, which replaces that objective with the
   * Counter-card demand of the whole resulting attack sequence. Requires a
   * runner that supplies a planner via `usePlanner`.
   *
   * Also off by default: deeper search and a resource-based objective still
   * do not beat the deck policies' own attachment heuristics. The shortfall
   * is scope, not scalar -- the playout prices only this turn's *attacks* and
   * never branches over further attachments or `[Activate: Main]` abilities.
   */
  donSequence?: boolean;
  /**
   * Registered module ids to leave out of this agent.
   *
   * This exists for measurement. A format-wide heuristic makes *both* seats play
   * better, so a symmetric benchmark cannot see it: the win rates move together
   * and the delta reads as zero even when the rule is a real improvement. Being
   * able to switch one module off for one seat turns that into a direct A/B, which
   * is what `pnpm heuristic:ab` does.
   *
   * An entry also matches as a prefix before a `#`, so `strategy:red-aggro`
   * disables every rule compiled from that profile layer while
   * `strategy:red-aggro#prefer-rush` disables just the one.
   */
  disableModules?: readonly string[];
}

export class RegistryRulesAgent extends ComposedRulesAgent {
  readonly #modules: readonly PolicyModule[];

  constructor(leaderCardNumber: string, options: RegistryAgentOptions = {}) {
    super();
    const disabled = new Set(options.disableModules ?? []);
    // Matched as a prefix as well as exactly, so one `--disable` entry can name a
    // whole strategy layer (`strategy:red-aggro`) or a single rule inside it
    // (`strategy:aggro#press-leader`). Every other module id has no `#`, so this
    // is inert for them.
    const isDisabled = (id: string): boolean =>
      disabled.has(id) ||
      [...disabled].some((entry) => id.startsWith(`${entry}#`));
    this.#modules = [
      // Placed first so its veto is collected before any policy decides. Inert
      // unless a runner has supplied a simulator.
      ...(options.donLookahead
        ? [createDonLookaheadModule(() => this.simulate())]
        : []),
      ...(options.donSequence
        ? [createDonSequenceModule(() => this.plan())]
        : []),
      ...policiesForDeck(leaderCardNumber),
    ].filter((module) => !isDisabled(module.id));
  }

  protected override modules(): readonly PolicyModule[] {
    return this.#modules;
  }
}

export class St31RulesAgent extends RegistryRulesAgent {
  constructor(options?: RegistryAgentOptions) {
    super(LEADERS.ST31, options);
  }
}

export class St32RulesAgent extends RegistryRulesAgent {
  constructor(options?: RegistryAgentOptions) {
    super(LEADERS.ST32, options);
  }
}

export class St33RulesAgent extends RegistryRulesAgent {
  constructor(options?: RegistryAgentOptions) {
    super(LEADERS.ST33, options);
  }
}

export class St34RulesAgent extends RegistryRulesAgent {
  constructor(options?: RegistryAgentOptions) {
    super(LEADERS.ST34, options);
  }
}

export class St35RulesAgent extends RegistryRulesAgent {
  constructor(options?: RegistryAgentOptions) {
    super(LEADERS.ST35, options);
  }
}

export class St36RulesAgent extends RegistryRulesAgent {
  constructor(options?: RegistryAgentOptions) {
    super(LEADERS.ST36, options);
  }
}

export {
  chooseGenericRules,
  chooseKeywordGrantTarget,
  isSearchResult,
} from "./generic-policy.js";
export {
  chooseWithModules,
  chooseWithPolicies,
  type RulesPolicy,
} from "./policy-chain.js";
export {
  avoid,
  heuristics,
  prefer,
  preferAmong,
  type Heuristic,
  mustAct,
} from "./heuristics.js";
export { DECKS_ON_THE_GENERIC_MULLIGAN } from "./mulligan.js";
export { race } from "./race.js";
export { BUILT_IN_STRATEGY_PROFILES } from "./strategy/archetypes.js";
export {
  compileProfile,
  DEFAULT_STRATEGY_PARAMS,
  registerStrategyProfile,
  resolveProfile,
  strategyProfile,
  type StrategyParams,
} from "./strategy/profile.js";
export { leadersWithPattern, patternOf } from "./strategy/patterns.js";
export {
  createSearchValueModule,
  REJECTED_SEARCH_TABLES,
  SEARCH_TABLES,
  tabledCards,
} from "./search-values.js";
export {
  createAreaReplacementChoiceModule,
  createSearchBlockerModule,
  createAttackOrderModule,
  createAuraAttachmentModule,
  createBoardReplacementModule,
  createReplacementBlockerModule,
  createCounterOverDyingBlockModule,
  createCounterBudgetModule,
  createDeadAttachmentModule,
  createPreCombatAttachmentModule,
  createDeadOpeningPlayModule,
  createPressThroughBlockersModule,
  createDeadBuffTriggerModule,
  createDeadTriggerModule,
  createDeadKeywordGrantModule,
  createDeadRampModule,
  createCappedRampModule,
  createInertActivationModule,
  createInertTriggerModule,
  createDeadRampTriggerModule,
  createDonReservationModule,
  createKoReachAttachmentModule,
  createLethalCloseModule,
  createKoPayoffTargetModule,
  createThreatRemovalModule,
  createTriggerDebuffTargetModule,
  createMainDebuffTargetModule,
  createStageReplacementModule,
} from "./format-heuristics.js";
export { tactics, tacticsFor } from "./tactics.js";
export {
  archetypeOf,
  decideModule,
  policyContext,
  resolveWithModules,
  type PolicyModule,
} from "./policy-module.js";
export {
  attacksAreLethal,
  incomingLeaderDamages,
  nextTurnLeaderThreats,
} from "./combat.js";
export {
  LEADERS,
  moduleScopes,
  policiesForDeck,
  registeredDecks,
  type ModuleScope,
} from "./registry.js";

export { chooseSt31Rules } from "./decks/st31-policy.js";

export {
  LEADER_TURN_ORDER,
  TURN_ORDER_GAMES,
  TURN_ORDER_MEASURED,
  TURN_ORDER_MIN_GAP,
  TURN_ORDER_MIN_GAMES,
  TURN_ORDER_MIN_Z,
  leaderWantsSecond,
  secondSeatEdge,
  secondSeatEdgeError,
  turnOrderChoice,
  type LeaderTurnOrderRecord,
  type TurnOrderChoice,
} from "./turn-order.js";
