/**
 * Offered actions that are provably worse than passing, which the scorer's
 * seat never plays.
 *
 * Pruned before the model's choice rather than learned: these are facts about
 * the rules, not judgement, and a small model trained mostly by imitation and
 * win/loss reward can keep a rare mistake for a long time. Every entry needs a
 * dominance argument, and each is checked against the engine itself: the
 * attack rule by `ml/bridge/attack-audit.ts`, which declares
 * every candidate on a copy of the state and reports anything that fired, and
 * the rest by playing both answers in `test/scorer-dominance.test.ts`.
 */
import { isAsideCounter } from "../aside-counters.js";
import {
  damageReplacementCards,
  donCountReaders,
  leaderWatcherCards,
  onOpponentAttackCards,
  selfWhenRestedCards,
} from "@one-piece-sim/engine-core";
import type { GameObservation, LegalAction } from "@one-piece-sim/protocol";
import { turnStart } from "./render.js";

const LEGACY_REST_ATTACK_TRIGGERS: ReadonlySet<string> = new Set([
  "ST32-003",
  "EB04-026",
]);
let restAttackTriggers: ReadonlySet<string> | undefined;
let oppAttackReactions: ReadonlySet<string> | undefined;
let ownLeaderWatchers: ReadonlySet<string> | undefined;

/**
 * An attack that fails against the board as it stands and whose declaration
 * can trigger nothing on the attacker's side.
 *
 * For a Character, strictly worse than not attacking: the defender spends
 * nothing, and the attacker is left rested -- unable to block on the next turn
 * and a legal attack target itself. For a Leader, a sure-fail swing with no
 * `[When Attacking]`, no friendly `leaderWatcher`, and no Green rested-card
 * reader is pruned whenever the opponent fields an unnegated `[On Your
 * Opponent's Attack]` source, where declaring only hands the defender a free
 * reaction window. Exempt:
 * - an attacker whose derived rules print `[When Attacking]` (the clause can
 *   raise its power or do something else worth the swing), unless the engine
 *   reports the clause inert for this declaration (`whenAttackingInert`):
 *   OP14-002 Urouge's "if this Character has 5000 power or more" swinging
 *   at 2000 resolves nothing, and the attacker is left rested all the same;
 * - a Character whose own rest triggers a clause (`selfWhenRestedCards` plus
 *   the legacy rest-draw pair `ST32-003` / `EB04-026`).
 */
export function isDoomedAttack(
  action: LegalAction,
  observation: GameObservation,
): boolean {
  if (action.type !== "attack") return false;
  if (action.counterShortfall !== 0) return false;
  if (action.attackerIsLeader) {
    const leaderNum = observation.self.leader.cardNumber;
    if (leaderNum === "OP11-062") return false;
    const leaderFacts = observation.cardFacts[leaderNum];
    if (leaderFacts?.colors.includes("Green")) return false;
    const leaderClauses = leaderFacts?.rules.clauses;
    if (
      action.whenAttackingInert !== true &&
      leaderClauses?.some((clause) => clause.includes("When Attacking"))
    ) {
      return false;
    }
    ownLeaderWatchers ??= leaderWatcherCards();
    if (
      observation.self.board.some(
        (card) => !card.negated && ownLeaderWatchers!.has(card.cardNumber),
      ) ||
      (observation.self.stage !== null &&
        ownLeaderWatchers.has(observation.self.stage.cardNumber))
    ) {
      return false;
    }
    oppAttackReactions ??= onOpponentAttackCards();
    const oppHasReaction =
      oppAttackReactions.has(observation.opponent.leader.cardNumber) ||
      observation.opponent.board.some(
        (card) => !card.negated && oppAttackReactions!.has(card.cardNumber),
      ) ||
      (observation.opponent.stage !== null &&
        oppAttackReactions.has(observation.opponent.stage.cardNumber));
    return oppHasReaction;
  }
  const attacker = observation.self.board.find(
    (card) => card.instanceId === action.attackerInstanceId,
  );
  if (!attacker) return false;
  if (attacker.negated) return true;
  restAttackTriggers ??= new Set([
    ...selfWhenRestedCards(),
    ...LEGACY_REST_ATTACK_TRIGGERS,
  ]);
  if (restAttackTriggers.has(attacker.cardNumber)) return false;
  const clauses = observation.cardFacts[attacker.cardNumber]?.rules.clauses;
  if (!clauses) return false;
  return (
    action.whenAttackingInert === true ||
    !clauses.some((clause) => clause.includes("When Attacking"))
  );
}

/**
 * A Character Counter from hand that cannot save the battle, even with every
 * other Counter on offer played beside it.
 *
 * Strictly worse than passing: the attack lands either way, and the card goes
 * to the trash instead of staying in hand as a later Counter or a body. The
 * test is the whole offer rather than this card alone, so a pair of 2000s
 * against a 3001 shortfall is kept -- the first of them only looks wasted.
 * Exempt:
 * - any position offering a [Counter] Event, whose program can do more than
 *   the `counterPower` it reports (or reports none) and so can bridge a gap
 *   the sum says is out of reach;
 * - any position offering something other than a Counter or the pass, which
 *   this rule has not argued about.
 */
export function isWastedCounter(
  action: LegalAction,
  observation: GameObservation,
): boolean {
  if (action.type !== "counter") return false;
  const battle = observation.activeBattle;
  if (!battle || battle.counterShortfall === 0) return false;
  let reachable = 0;
  for (const offered of observation.legalActions) {
    // A Counter onto another card is the same hand card offered again: it adds
    // nothing to this defense.
    if (offered.type === "pass" || isAsideCounter(offered)) continue;
    if (offered.type !== "counter" || offered.counterPower === undefined) {
      return false;
    }
    reachable += offered.counterPower;
  }
  return reachable < battle.counterShortfall;
}

let damageProtectors: ReadonlySet<string> | undefined;

/**
 * Passing the Counter step onto an immediate 0-Life defeat when offered
 * Counters can deterministically stop the hit.
 *
 * Strictly worse than defending: on 0 Life with no active player-damage
 * replacement protector (`damageReplacementCards`, EB05-052 Gloriosa), passing
 * against a lethal shortfall on the Leader ends the game on the spot (`winner`
 * becomes the attacker), whereas stopping the battle keeps play alive.
 * Checked conservatively so multi-card resource conflicts cannot false-fire:
 * - pure Character Counters cost 0 DON!! and discard nothing, so their
 *   `counterPower` totals always combine; or
 * - a single already-legal `[Counter]` Event whose guaranteed `counterPower`
 *   covers `counterShortfall` on its own stops the battle in one action.
 */
export function isLethalCounterPass(
  action: LegalAction,
  observation: GameObservation,
): boolean {
  if (action.type !== "pass" || observation.phase !== "counter") return false;
  if (observation.self.lifeCount > 0) return false;
  const battle = observation.activeBattle;
  if (
    !battle ||
    battle.counterShortfall === 0 ||
    battle.targetInstanceId !== `${observation.viewer}-leader`
  ) {
    return false;
  }
  damageProtectors ??= damageReplacementCards();
  if (
    observation.self.board.some(
      (card) => !card.negated && damageProtectors!.has(card.cardNumber),
    )
  ) {
    return false;
  }
  let charReachable = 0;
  for (const offered of observation.legalActions) {
    if (offered.type === "pass" || isAsideCounter(offered)) continue;
    if (offered.type === "counter" && offered.counterPower !== undefined) {
      charReachable += offered.counterPower;
    } else if (
      offered.type === "activate-counter-event" &&
      offered.counterPower !== undefined &&
      offered.counterPower >= battle.counterShortfall
    ) {
      return true;
    }
  }
  return charReachable >= battle.counterShortfall;
}

/**
 * The optional `DON!! −N` clauses whose whole payoff is setting their
 * controller's Leader to a base power, keyed by card, with that power.
 *
 * ST26-005 Monkey.D.Luffy prints the clause in two windows, `[On Play]` and
 * `[When Attacking]`, and "becomes 7000" replaces rather than adds, so a second
 * payment in one turn writes a setter identical to the first: same value, same
 * "until the end of your opponent's next End Phase".
 */
const LEADER_BASE_POWER_PAYMENTS: Readonly<Record<string, number>> = {
  "ST26-005": 7000,
};

let readers: ReturnType<typeof donCountReaders> | undefined;

/**
 * Accepting a Leader base-power payment that this turn has already made.
 *
 * Strictly no better than declining: the Leader's base power and its expiry
 * are unchanged, and the N DON!! leave the field. What the return could still
 * buy is ruled out case by case, from what the observation shows
 * (`donCountReaders()` sorts the cards):
 * - the Leader's own once-per-turn reaction -- OP09-061 refunds the first two
 *   DON!! returned each turn -- must already be spent (`leaderReactionSpent`)
 *   if the Leader is one that watches DON!!;
 * - the payer holds enough DON!! in the cost area that none comes off a card
 *   it was given to, which would cost that card power or a `[DON!! xN]`;
 * - no Character or Stage of the payer's reacts to the return (`reactions`);
 *   one in hand cannot, since it is not on the field when the DON!! leave;
 * - no card in the payer's hand or play is gated on holding at most N DON!!
 *   or on out-counting the opponent (`ceilings`);
 * - the DON!! deck already holds whatever the payer's ramps in hand and play
 *   could take from it (`ramps`), so refilling it feeds none of them. A ramp
 *   that pays its own `DON!! −N` refills the deck itself and is not one;
 * - no card on the opponent's field reads the payer's DON!! count
 *   (`opponent`), such as an opposing ST26-005's "your opponent has 5 or more
 *   DON!!".
 *
 * The opponent's hand is the one place left unargued, because it is hidden: a
 * Counter there that reads the payer's count could in principle care.
 * `test/scorer-dominance.test.ts` plays both answers in the engine and checks
 * they leave the Leader alike.
 */
export function isSpentLeaderOverride(
  action: LegalAction,
  observation: GameObservation,
): boolean {
  if (action.type !== "resolve-effect") return false;
  if (action.option.kind !== "confirm" || action.option.choice !== "apply") {
    return false;
  }
  const value = LEADER_BASE_POWER_PAYMENTS[action.sourceCardNumber];
  const returned = action.cost?.returnsDon;
  if (value === undefined || !returned) return false;
  const { self, opponent, viewer, publicEvents } = observation;
  if (observation.turnPlayer !== viewer) return false;
  const leaderId = `${viewer}-leader`;
  const alreadyPaid = publicEvents
    .slice(turnStart(publicEvents, viewer))
    .some(
      (event) =>
        event.type === "base-power-set" &&
        event.targetInstanceId === leaderId &&
        event.sourceCardNumber === action.sourceCardNumber &&
        event.basePower === value,
    );
  if (!alreadyPaid) return false;
  if (self.activeDon + self.restedDon < returned) return false;
  readers ??= donCountReaders();
  const { reactions, ceilings, ramps, opponent: watching } = readers;
  if (
    reactions.has(self.leader.cardNumber) &&
    !self.leader.leaderReactionSpent
  ) {
    return false;
  }
  const inPlay = [
    ...self.board.map((card) => card.cardNumber),
    ...(self.stage ? [self.stage.cardNumber] : []),
  ];
  if (inPlay.some((card) => reactions.has(card))) return false;
  const held = [
    self.leader.cardNumber,
    ...inPlay,
    ...self.hand.map((card) => card.cardNumber),
  ];
  if (held.some((card) => ceilings.has(card))) return false;
  const rampDemand = held.reduce(
    (sum, card) => sum + (ramps.get(card) ?? 0),
    0,
  );
  if (rampDemand > self.donDeckCount) return false;
  const theirs = [
    opponent.leader.cardNumber,
    ...opponent.board.map((card) => card.cardNumber),
    ...(opponent.stage ? [opponent.stage.cardNumber] : []),
  ];
  return !theirs.some((card) => watching.has(card));
}

/**
 * The once-per-turn `DON!! −N` debuffs a Leader offers on each of the
 * opponent's attacks, keyed by card, with the power they take off one opposing
 * Character for the turn.
 *
 * OP17-058 Kaido prints the clause in two windows, `[When Attacking]` and
 * `[On Your Opponent's Attack]`; only the second is argued here.
 */
const DEFENDING_LEADER_DEBUFFS: Readonly<Record<string, number>> = {
  "OP17-058": 2000,
};

/**
 * Paying a defending Leader debuff in a battle it cannot change.
 *
 * Weakly worse than declining. The window reopens on every attack the
 * opponent declares, and declining does not spend the `[Once Per Turn]`, so
 * a seat that declines can still pay later in the turn, against the
 * Character that is actually attacking, with the DON!! still on its field.
 * Paying now buys only a −2000 on a body whose battle is already decided:
 * - the attacker is the opposing Leader, which the clause cannot target; or
 * - the attack lands even after −2000 and every Counter in hand, with no
 *   active Blocker to take the hit. Any Event in hand keeps the offer: a
 *   `[Counter]` Event can do more than the `currentCounter` it reports.
 *
 * Later in the turn the seat may also know more. Life cards taken in this
 * battle come to hand, and they can be the Counters that make the next
 * battle one the −2000 changes.
 *
 * Not argued: an opposing effect that reads a Character's power outside a
 * battle, which a −2000 paid now could switch off. `test/scorer-dominance.test.ts`
 * plays the declined offer forward and checks that the window opens again
 * on the next attack.
 */
export function isDebuffForADecidedBattle(
  action: LegalAction,
  observation: GameObservation,
): boolean {
  if (action.type !== "resolve-effect") return false;
  if (action.option.kind !== "confirm" || action.option.choice !== "apply") {
    return false;
  }
  const amount = DEFENDING_LEADER_DEBUFFS[action.sourceCardNumber];
  const battle = observation.activeBattle;
  if (amount === undefined || !battle) return false;
  const { self, turnPlayer, viewer, cardFacts } = observation;
  if (turnPlayer === viewer) return false;
  if (battle.attackerInstanceId === `${turnPlayer}-leader`) return true;
  if (
    self.board.some(
      (card) => !card.rested && card.effectiveKeywords.includes("Blocker"),
    )
  ) {
    return false;
  }
  if (
    self.hand.some((card) => cardFacts[card.cardNumber]?.category === "event")
  ) {
    return false;
  }
  const counters = self.hand.reduce(
    (sum, card) => sum + card.currentCounter,
    0,
  );
  return (
    battle.attackPower - amount >=
    battle.targetPower + battle.counterPower + counters
  );
}

/**
 * An ability on the field that would change nothing however it resolved,
 * offered for free.
 *
 * Weakly worse than declining: the engine reports `changesNothing` only for a
 * program with no price step and no outcome that moves a card or a number,
 * so taking it leaves the game as it was apart from a spent `[Once Per Turn]`
 * -- and declining keeps that use for later in the turn, when a Character
 * played since may give the same ability something to do. OP14-001 Trafalgar
 * Law's Leader is the case: with every eligible Character on the same base
 * power, each swap it could make writes back the numbers already there.
 * `action.cost` is checked as well, so a DON!! or hand price the program does
 * not spell out as a step still keeps the offer.
 */
export function isNoOpActivation(action: LegalAction): boolean {
  return (
    action.type === "activate-main" &&
    action.changesNothing === true &&
    action.cost === undefined
  );
}

/** Indices of the offered actions the seat never plays. */
export function prunedActions(observation: GameObservation): Set<number> {
  const pruned = new Set<number>();
  observation.legalActions.forEach((action, index) => {
    if (
      isAsideCounter(action) ||
      isDoomedAttack(action, observation) ||
      isWastedCounter(action, observation) ||
      isLethalCounterPass(action, observation) ||
      isSpentLeaderOverride(action, observation) ||
      isDebuffForADecidedBattle(action, observation) ||
      isNoOpActivation(action)
    ) {
      pruned.add(index);
    }
  });
  // Never prune everything; passing is always offered where an attack or a
  // Counter is, and an optional clause always offers its skip, but a filter
  // should not be the thing that finds out otherwise.
  return pruned.size === observation.legalActions.length ? new Set() : pruned;
}
