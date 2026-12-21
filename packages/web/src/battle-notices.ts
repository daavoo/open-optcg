/**
 * Pure, DOM-free formatters for opponent-action and spectator notices on the
 * battle screen.
 */
import { requireKnownCard } from "@one-piece-sim/cards";
import {
  cardLabel,
  formatCompactStat,
  gameEndText,
  restrictionClause,
  seat,
  seatOwns,
} from "@one-piece-sim/engine-core";
import type {
  GameObservation,
  LifeCardObservation,
  PlayerId,
  PublicEvent,
} from "@one-piece-sim/protocol";
import { assetUrl } from "./assets.js";
import { escapeHtml } from "./card-text.js";
import { icon } from "./icons.js";

/** Zone names with no dedicated phrase of their own. */
const ZONE_LABEL: Readonly<Record<string, string>> = {
  stage: "the Stage",
  leader: "the Leader",
  revealed: "the revealed cards",
};

const EVENT_ICON: Partial<Record<PublicEvent["type"], string>> = {
  "game-created": "play",
  "mulligan-decided": "rotate-ccw",
  "setup-complete": "check",
  "card-played": "plus",
  "stage-played": "plus",
  "event-activated": "zap",
  "ability-triggered": "sparkles",
  "ability-activated": "zap",
  "card-revealed": "eye",
  "cards-drawn": "hand",
  "character-ko": "skull",
  "character-trashed": "trash-2",
  "character-rested": "refresh-cw",
  "characters-refreshed": "refresh-cw",
  "don-attached": "coins",
  "don-activated": "coins",
  "don-added": "coins",
  "don-returned": "coins",
  "attack-declared": "swords",
  "attack-blocked": "shield",
  "attack-redirected": "shield",
  "counter-used": "shield",
  "damage-taken": "heart",
  "life-flipped": "eye",
  "power-changed": "zap",
  "base-power-set": "zap",
  "keyword-granted": "zap",
  "attack-active-granted": "zap",
  "attack-prevented": "ban",
  "refresh-prevented": "ban",
  "rest-prevented": "ban",
  "effect-negated": "ban",
  "player-restricted": "ban",
  "turn-ended": "check",
  "extra-turn-granted": "rotate-ccw",
  "time-called": "hourglass",
  "game-ended": "crown",
};

function eventIcon(type: PublicEvent["type"]): string {
  return EVENT_ICON[type] ?? "sparkles";
}

function powerDeltaText(amount: number): string {
  return `${amount > 0 ? "+" : "−"}${formatCompactStat(Math.abs(amount))} power`;
}

/**
 * "Base power 8000", or "Base power stays 7000" when a higher "becomes"
 * effect already in force outranked this one (rule 4-9-2-1).
 */
function basePowerSetLabel(
  event: Extract<PublicEvent, { type: "base-power-set" }>,
  lead: string,
): string {
  return event.outrankedBy === undefined
    ? `${lead} ${formatCompactStat(event.basePower)}`
    : `${lead} stays ${formatCompactStat(event.outrankedBy)}`;
}

function cardMovedMeta(event: Extract<PublicEvent, { type: "card-moved" }>): {
  icon: string;
  destination: string;
  actionVerb: string;
} {
  switch (event.to) {
    case "deck": {
      const position = event.position ?? "top";
      return {
        icon: "layers",
        destination: `To the ${position} of the deck`,
        actionVerb: `Put on ${position} of deck`,
      };
    }
    case "life": {
      const position = event.position ?? "top";
      return {
        icon: "heart",
        destination: `To the ${position} of Life`,
        actionVerb: `Put on ${position} of Life`,
      };
    }
    case "hand":
      return {
        icon: "hand",
        destination: "To hand",
        actionVerb: "Added to hand",
      };
    case "trash":
      return {
        icon: "trash-2",
        destination: "To trash",
        actionVerb: "Sent to trash",
      };
    case "board":
      return {
        icon: "plus",
        destination: "To the field",
        actionVerb: "Put onto the field",
      };
    default: {
      const label = ZONE_LABEL[event.to] ?? event.to;
      return {
        icon: "plus",
        destination: `To ${label}`,
        actionVerb: `Moved to ${label}`,
      };
    }
  }
}

/**
 * The Life cards a viewer may name, in the `{instanceId, cardNumber, name}`
 * shape the card-lookup helpers index on. Face-down slots carry no identity.
 */
export function faceUpLifeCards(
  life: readonly LifeCardObservation[],
): Array<{ instanceId: string; cardNumber: string; name: string }> {
  return life.flatMap((card) =>
    card.faceUp && card.instanceId && card.cardNumber && card.name
      ? [
          {
            instanceId: card.instanceId,
            cardNumber: card.cardNumber,
            name: card.name,
          },
        ]
      : [],
  );
}

export function visibleObservationCard(
  instanceId: string,
  observation: GameObservation,
) {
  if (instanceId === `${observation.viewer}-leader`) {
    return {
      instanceId,
      ...observation.self.leader,
    };
  }
  if (instanceId.endsWith("-leader")) {
    return {
      instanceId,
      ...observation.opponent.leader,
    };
  }
  return (
    [
      ...observation.self.hand,
      ...observation.self.board,
      ...(observation.self.stage ? [observation.self.stage] : []),
      ...faceUpLifeCards(observation.self.life),
      ...observation.opponent.board,
      ...(observation.opponent.stage ? [observation.opponent.stage] : []),
      ...faceUpLifeCards(observation.opponent.life),
    ].find((card) => card.instanceId === instanceId) ?? null
  );
}

export function observationCardName(
  observation: GameObservation,
  instanceId: string,
): string {
  if (instanceId === `${observation.viewer}-leader`)
    return `${observation.self.leader.name} (Leader)`;
  if (instanceId.endsWith("-leader"))
    return `${observation.opponent.leader.name} (Leader)`;
  const card = [...observation.self.board, ...observation.opponent.board].find(
    (candidate) => candidate.instanceId === instanceId,
  );
  return card ? `${card.name} (Character)` : "Card";
}

export function renderOpponentNotice(
  events: readonly PublicEvent[],
  viewer: PlayerId,
  observation: GameObservation,
  title: string,
): string {
  // Separate scrolling body from footer so OK stays visible on long turns.
  return `<div class="opponent-action-content"><div class="opponent-action-body"><h2 id="opponent-action-title">${escapeHtml(title)}</h2>${renderOpponentActionSteps(events, observation, viewer)}</div><div class="opponent-action-footer"><button class="primary" id="acknowledge-opponent-action">OK</button></div></div>`;
}

/**
 * Passive report for spectators: anchored on the acting half of the table, no
 * OK button, and inert so it never takes focus or blocks the board.
 */
export function renderSpectatorNotice(
  notice: { actor: PlayerId; events: readonly PublicEvent[] },
  viewer: PlayerId,
  observation: GameObservation,
): string {
  const side = notice.actor === viewer ? "on-self" : "on-opponent";
  return `<aside class="spectator-notice ${side}" aria-live="polite">
      <p class="spectator-notice-seat">${escapeHtml(seat(notice.actor, viewer))}</p>
      ${renderOpponentActionSteps(notice.events, observation, viewer)}
    </aside>`;
}

/**
 * A step with no card face of its own (turn end, DON!! set active, Life spent,
 * or hidden cards drawn/moved represented as card backs).
 */
function renderNoticeNote(step: NoticeStep): string {
  const covers = step.covers
    ? `<span class="notice-covers" aria-hidden="true">${Array.from(
        { length: Math.min(step.covers, 6) },
        () => `<span class="physical-card-back opponent-cover"></span>`,
      ).join("")}${step.covers > 6 ? `<b>×${step.covers}</b>` : ""}</span>`
    : "";
  return `<div class="notice-step"><span class="notice-step-mark">${icon(step.icon, "")}</span><span class="notice-step-label">${escapeHtml(step.label)}</span>${covers}</div>`;
}

function viaSource(
  cardNumber: string | null,
  sourceCardNumber: string,
): string {
  return sourceCardNumber && sourceCardNumber !== cardNumber
    ? ` · via ${cardLabel(sourceCardNumber)}`
    : "";
}

/** A cause → effect row pairing a source card face with its subject. */
interface NoticePair {
  sourceCardNumber: string;
  affected: NoticeSubject;
  icon: string;
  label: string;
  roles: readonly [string, string];
}

/** Right-hand side of a pair: a visible face, or covers for hidden cards. */
type NoticeSubject =
  { kind: "card"; cardNumber: string } | { kind: "covers"; count: number };

function noticePair(
  event: PublicEvent,
  observation: GameObservation,
): NoticePair | null {
  if (event.type === "attack-declared") {
    const attacker = visibleObservationCard(
      event.attackerInstanceId,
      observation,
    );
    const target = visibleObservationCard(event.targetInstanceId, observation);
    if (!attacker || !target) return null;
    return {
      sourceCardNumber: attacker.cardNumber,
      affected: { kind: "card", cardNumber: target.cardNumber },
      icon: eventIcon(event.type),
      label: `Attacked for ${formatCompactStat(event.power)}`,
      roles: ["Attacker", "Target"],
    };
  }
  // Optional source fields are omitted rather than set to undefined.
  if (!("sourceCardNumber" in event) || !event.sourceCardNumber) return null;
  const verb = pairVerb(event);
  if (!verb) return null;
  const affected = pairSubject(event, observation);
  if (!affected) return null;
  // A card acting on itself renders as a single card rather than a pair.
  if (
    affected.kind === "card" &&
    (affected.cardNumber === event.sourceCardNumber ||
      !isPrintableCard(affected.cardNumber))
  )
    return null;
  if (!isPrintableCard(event.sourceCardNumber)) return null;
  return {
    sourceCardNumber: event.sourceCardNumber,
    affected,
    roles: ["Source", "Affected"],
    ...verb,
  };
}

function pairSubject(
  event: PublicEvent,
  observation: GameObservation,
): NoticeSubject | null {
  if (event.type === "cards-drawn")
    return { kind: "covers", count: event.count };
  if (event.type === "card-moved" && event.cardNumber === null)
    return { kind: "covers", count: 1 };
  if ("targetCardNumber" in event)
    return { kind: "card", cardNumber: event.targetCardNumber };
  if ("cardNumber" in event && typeof event.cardNumber === "string")
    return { kind: "card", cardNumber: event.cardNumber };
  if ("targetInstanceId" in event) {
    const card = visibleObservationCard(event.targetInstanceId, observation);
    return card ? { kind: "card", cardNumber: card.cardNumber } : null;
  }
  return null;
}

function pairVerb(
  event: PublicEvent,
): Pick<NoticePair, "icon" | "label"> | null {
  switch (event.type) {
    case "character-ko":
      return { icon: eventIcon(event.type), label: "K.O.'d" };
    case "character-rested":
      return { icon: eventIcon(event.type), label: "Rested" };
    case "card-revealed":
      return { icon: eventIcon(event.type), label: "Revealed" };
    case "power-changed":
      return {
        icon: eventIcon(event.type),
        label: powerDeltaText(event.amount),
      };
    case "base-power-set":
      return {
        icon: eventIcon(event.type),
        label: basePowerSetLabel(event, "Base power"),
      };
    case "keyword-granted":
      return {
        icon: eventIcon(event.type),
        label: `Granted [${event.keyword}]`,
      };
    case "attack-active-granted":
      return {
        icon: eventIcon(event.type),
        label: "Can attack active Characters",
      };
    case "attack-prevented":
      return {
        icon: eventIcon(event.type),
        label: "Stopped from attacking",
      };
    case "refresh-prevented":
      return { icon: eventIcon(event.type), label: "Kept rested" };
    case "rest-prevented":
      return { icon: eventIcon(event.type), label: "Barred from resting" };
    case "effect-negated":
      return { icon: eventIcon(event.type), label: "Negated" };
    case "cards-drawn":
      return { icon: eventIcon(event.type), label: `Drew ${event.count}` };
    case "card-moved": {
      const meta = cardMovedMeta(event);
      return { icon: meta.icon, label: meta.actionVerb };
    }
    default:
      return null;
  }
}

function isPrintableCard(cardNumber: string): boolean {
  try {
    requireKnownCard(cardNumber);
    return true;
  } catch {
    return false;
  }
}

function renderNoticePair(pair: NoticePair, times: number): string {
  const affected =
    pair.affected.kind === "card"
      ? `${times > 1 ? `${times} × ` : ""}${cardLabel(pair.affected.cardNumber)}`
      : pair.affected.count === 1
        ? "a card the opponent did not show"
        : `${pair.affected.count} cards the opponent did not show`;
  return `<div class="opponent-action-pair" role="group" aria-label="${escapeHtml(`${cardLabel(pair.sourceCardNumber)} — ${pair.label} — ${affected}`)}">${renderOpponentActionCard(pair.sourceCardNumber, pair.roles[0])}<span class="pair-direction" aria-hidden="true"><span class="pair-direction-mark">${icon(pair.icon, "")}</span><b>${escapeHtml(pair.label)}</b><i>→</i></span>${renderNoticeSubject(pair.affected, pair.roles[1], times)}</div>`;
}

function renderNoticeSubject(
  subject: NoticeSubject,
  role: string,
  times: number,
): string {
  if (subject.kind === "card")
    return renderOpponentActionCard(subject.cardNumber, role, times);
  const label =
    subject.count === 1
      ? "One card the opponent did not show"
      : `${subject.count} cards the opponent did not show`;
  return `<figure class="opponent-action-card opponent-cover-card" role="img" aria-label="${escapeHtml(label)}"><span class="cover-stack" aria-hidden="true">${Array.from(
    { length: Math.min(subject.count, 4) },
    () => `<span class="physical-card-back opponent-cover"></span>`,
  ).join(
    "",
  )}${subject.count > 1 ? `<b class="opponent-action-count">×${subject.count}</b>` : ""}</span></figure>`;
}

interface NoticeStep {
  icon: string;
  label: string;
  covers?: number;
}

/**
 * Icon and concise phrase for a step whose cards are already rendered on the
 * notice surface (distinct from `eventText`, which writes full log sentences).
 */
function noticeStep(
  event: PublicEvent,
  observation: GameObservation,
  viewer: PlayerId,
): NoticeStep {
  switch (event.type) {
    case "game-created":
      return { icon: eventIcon(event.type), label: "Game started" };
    case "mulligan-decided":
      return {
        icon: eventIcon(event.type),
        label: event.decision === "keep" ? "Kept their hand" : "Mulliganed",
      };
    case "setup-complete":
      return { icon: eventIcon(event.type), label: "Setup complete" };
    case "card-played":
      return {
        icon: eventIcon(event.type),
        label: `Played ${cardLabel(event.cardNumber)}`,
      };
    case "stage-played":
      return {
        icon: eventIcon(event.type),
        label: `Played ${cardLabel(event.cardNumber)} as a Stage`,
      };
    case "event-activated":
      return {
        icon: eventIcon(event.type),
        label: `Activated ${cardLabel(event.cardNumber)}`,
      };
    case "ability-triggered":
      return {
        icon: eventIcon(event.type),
        label: event.noEffect
          ? `${cardLabel(event.sourceCardNumber)} fired with nothing to do`
          : `${cardLabel(event.sourceCardNumber)} fired on its own`,
      };
    case "ability-activated":
      return {
        icon: eventIcon(event.type),
        label: `Activated ${cardLabel(event.sourceCardNumber)}`,
      };
    case "card-revealed":
      return {
        icon: eventIcon(event.type),
        label: `Revealed ${cardLabel(event.cardNumber)}${viaSource(event.cardNumber, event.sourceCardNumber)}`,
      };
    case "cards-drawn":
      return {
        icon: eventIcon(event.type),
        label: "Drew",
        covers: event.count,
      };
    case "card-moved":
      return cardMovedStep(event);
    case "character-ko":
      return {
        icon: eventIcon(event.type),
        label: `K.O.'d ${cardLabel(event.cardNumber)}${viaSource(event.cardNumber, event.sourceCardNumber)}`,
      };
    case "character-trashed":
      return {
        icon: eventIcon(event.type),
        label: `Trashed ${cardLabel(event.cardNumber)} to make room`,
      };
    case "character-rested":
      return {
        icon: eventIcon(event.type),
        label: `Rested ${cardLabel(event.cardNumber)}${viaSource(event.cardNumber, event.sourceCardNumber)}`,
      };
    case "characters-refreshed":
      return {
        icon: eventIcon(event.type),
        label: `Refreshed ${event.cardInstanceIds.length}`,
      };
    case "don-attached":
      return {
        icon: eventIcon(event.type),
        label: `Attached ${event.count} DON!! to ${observationCardName(observation, event.targetInstanceId)}`,
      };
    case "don-activated":
      return {
        icon: eventIcon(event.type),
        label: `${event.count} DON!! set active`,
      };
    case "don-added":
      // `don-added` is always an effect (the DON!! phase emits no event).
      return {
        icon: eventIcon(event.type),
        label: `Added ${event.count} ${event.rested ? "rested" : "active"} DON!!${viaSource(null, event.sourceCardNumber)}`,
      };
    case "don-returned":
      return {
        icon: eventIcon(event.type),
        label: `Returned ${event.count} DON!! to the DON!! deck${viaSource(null, event.sourceCardNumber)}`,
      };
    case "attack-declared":
      return {
        icon: eventIcon(event.type),
        label: `Attacked for ${formatCompactStat(event.power)}`,
      };
    case "attack-blocked":
      return { icon: eventIcon(event.type), label: "Blocked the attack" };
    case "attack-redirected":
      return {
        icon: eventIcon(event.type),
        label: "Changed the attack target",
      };
    case "counter-used":
      return {
        icon: eventIcon(event.type),
        label: `Countered for ${formatCompactStat(event.power)}`,
      };
    case "battle-resolved":
      return {
        icon: event.outcome === "defended" ? "shield" : "swords",
        label:
          event.outcome === "defended"
            ? `Attack stopped (${formatCompactStat(event.attackPower)} vs ${formatCompactStat(event.defensePower)})`
            : event.outcome === "character-ko"
              ? "Attack K.O.'d a Character"
              : event.outcome === "game-win"
                ? "The final hit"
                : "Attack dealt 1 damage",
      };
    case "damage-taken":
      return {
        icon: eventIcon(event.type),
        label: `${seat(event.playerId, viewer)} took damage — ${event.lifeRemaining} Life left`,
      };
    case "life-flipped":
      return {
        icon: eventIcon(event.type),
        label: `Life card turned ${event.faceUp ? "face-up" : "face-down"}`,
      };
    case "power-changed":
      return {
        icon: eventIcon(event.type),
        label: `${observationCardName(observation, event.targetInstanceId)} ${powerDeltaText(event.amount)}`,
      };
    case "base-power-set":
      return {
        icon: eventIcon(event.type),
        label: `${observationCardName(observation, event.targetInstanceId)} ${basePowerSetLabel(event, "base power")}`,
      };
    case "keyword-granted":
      return {
        icon: eventIcon(event.type),
        label: `${observationCardName(observation, event.targetInstanceId)} gained [${event.keyword}]`,
      };
    case "attack-active-granted":
      return {
        icon: eventIcon(event.type),
        label: `${observationCardName(observation, event.targetInstanceId)} can attack active Characters this turn`,
      };
    case "attack-prevented":
      return {
        icon: eventIcon(event.type),
        label: `${observationCardName(observation, event.targetInstanceId)} cannot attack through turn ${event.expiresAtTurn}`,
      };
    case "refresh-prevented":
      return {
        icon: eventIcon(event.type),
        label: `${observationCardName(observation, event.targetInstanceId)} stays rested through turn ${event.expiresAtTurn}`,
      };
    case "rest-prevented":
      return {
        icon: eventIcon(event.type),
        label: `${observationCardName(observation, event.targetInstanceId)} cannot be rested through turn ${event.expiresAtTurn} — so it can neither attack nor block`,
      };
    case "effect-negated":
      return {
        icon: eventIcon(event.type),
        label: `${cardLabel(event.targetCardNumber)}'s effects negated`,
      };
    case "player-restricted":
      return {
        icon: eventIcon(event.type),
        label: `${restrictionClause(event, seat(event.playerId, viewer), seatOwns(event.playerId, viewer))} through turn ${event.untilTurn}`,
      };
    case "turn-ended":
      return { icon: eventIcon(event.type), label: "Ended the turn" };
    case "extra-turn-granted":
      return {
        icon: eventIcon(event.type),
        label: `${seat(event.playerId, viewer)} will take an extra turn`,
      };
    case "time-called":
      return {
        icon: eventIcon(event.type),
        label: `Time called: decided at the end of turn ${event.finalTurn}`,
      };
    case "game-ended":
      return {
        icon: eventIcon(event.type),
        label: `${seat(event.winner, viewer)} won ${gameEndText(event.reason, event.procedure)}`,
      };
  }
}

function cardMovedStep(
  event: Extract<PublicEvent, { type: "card-moved" }>,
): NoticeStep {
  const covers = event.cardNumber === null ? 1 : 0;
  const meta = cardMovedMeta(event);
  return {
    icon: meta.icon,
    label: meta.destination,
    ...(covers ? { covers } : {}),
  };
}

function renderOpponentActionCard(
  cardNumber: string,
  role?: string,
  times = 1,
): string {
  // Falls back to the drawn CSS face when art is absent (e.g., --no-art builds).
  const art = assetUrl(cardNumber);
  const card = requireKnownCard(cardNumber);
  const color = card.colors?.[0]?.toLowerCase() ?? "neutral";
  return `<figure class="opponent-action-card"><button class="game-card ${art ? "has-art" : ""}" type="button" style="--card-color:var(--${color})${art ? `;--card-art:url('${art}')` : ""}" data-inspect-card="${escapeHtml(card.cardNumber)}" aria-label="View ${escapeHtml(card.name)} details"><span class="card-top"><small>${card.cardNumber}</small></span><strong>${escapeHtml(card.name)}</strong>${times > 1 ? `<b class="opponent-action-count">×${times}</b>` : ""}</button><figcaption>${role ? `<span>${role}</span>` : ""}<small>${card.cardNumber}</small></figcaption></figure>`;
}

interface NoticeSingle {
  cardNumber: string;
  icon: string;
  label: string;
}

function noticeSingle(
  event: PublicEvent,
  observation: GameObservation,
  viewer: PlayerId,
): NoticeSingle | null {
  const single = singleStep(event, observation, viewer);
  return single && isPrintableCard(single.cardNumber) ? single : null;
}

function singleStep(
  event: PublicEvent,
  observation: GameObservation,
  viewer: PlayerId,
): NoticeSingle | null {
  switch (event.type) {
    case "card-played":
      return {
        cardNumber: event.cardNumber,
        icon: eventIcon(event.type),
        label: "Played",
      };
    case "stage-played":
      return {
        cardNumber: event.cardNumber,
        icon: eventIcon(event.type),
        label: "Played as a Stage",
      };
    case "event-activated":
      return {
        cardNumber: event.cardNumber,
        icon: eventIcon(event.type),
        label: "Activated",
      };
    case "ability-triggered":
      return {
        cardNumber: event.sourceCardNumber,
        icon: eventIcon(event.type),
        label: event.noEffect ? "Fired with nothing to do" : "Fired on its own",
      };
    case "ability-activated":
      return {
        cardNumber: event.sourceCardNumber,
        icon: eventIcon(event.type),
        label: "Activated",
      };
    case "counter-used":
      return {
        cardNumber: event.cardNumber,
        icon: eventIcon(event.type),
        label: `Countered for ${formatCompactStat(event.power)}`,
      };
    case "character-trashed":
      return {
        cardNumber: event.cardNumber,
        icon: eventIcon(event.type),
        label: "Trashed to make room",
      };
    case "character-ko":
      return {
        cardNumber: event.cardNumber,
        icon: eventIcon(event.type),
        label: "K.O.'d",
      };
    case "character-rested":
      return {
        cardNumber: event.cardNumber,
        icon: eventIcon(event.type),
        label: "Rested",
      };
    case "card-revealed":
      return {
        cardNumber: event.cardNumber,
        icon: eventIcon(event.type),
        label: "Revealed",
      };
    case "card-moved": {
      if (event.cardNumber === null) return null;
      const step = cardMovedStep(event);
      return {
        cardNumber: event.cardNumber,
        icon: step.icon,
        label: step.label,
      };
    }
    case "life-flipped":
      // Only a face-up Life card publishes its identity.
      return event.cardNumber === null
        ? null
        : {
            cardNumber: event.cardNumber,
            icon: eventIcon(event.type),
            label: "Turned face-up in Life",
          };
    case "attack-blocked": {
      const blocker = visibleObservationCard(
        event.blockerInstanceId,
        observation,
      );
      return blocker
        ? {
            cardNumber: blocker.cardNumber,
            icon: eventIcon(event.type),
            label: "Blocked the attack",
          }
        : null;
    }
    case "attack-redirected":
      return {
        cardNumber: event.sourceCardNumber,
        icon: eventIcon(event.type),
        label: "Changed the attack target",
      };
    case "don-attached": {
      const target = visibleObservationCard(
        event.targetInstanceId,
        observation,
      );
      return target
        ? {
            cardNumber: target.cardNumber,
            icon: eventIcon(event.type),
            label: `Given ${event.count} DON!!`,
          }
        : null;
    }
    case "don-activated":
      return {
        cardNumber: event.sourceCardNumber,
        icon: eventIcon(event.type),
        label: `Set ${event.count} DON!! active`,
      };
    case "don-added":
      return {
        cardNumber: event.sourceCardNumber,
        icon: eventIcon(event.type),
        label: `Added ${event.count} ${event.rested ? "rested" : "active"} DON!!`,
      };
    case "don-returned":
      return {
        cardNumber: event.sourceCardNumber,
        icon: eventIcon(event.type),
        label: `Returned ${event.count} DON!!`,
      };
    case "power-changed": {
      const target = visibleObservationCard(
        event.targetInstanceId,
        observation,
      );
      return target
        ? {
            cardNumber: target.cardNumber,
            icon: eventIcon(event.type),
            label: powerDeltaText(event.amount),
          }
        : null;
    }
    case "base-power-set": {
      const target = visibleObservationCard(
        event.targetInstanceId,
        observation,
      );
      return target
        ? {
            cardNumber: target.cardNumber,
            icon: eventIcon(event.type),
            label: basePowerSetLabel(event, "Base power"),
          }
        : null;
    }
    case "keyword-granted":
      return {
        cardNumber: event.targetCardNumber,
        icon: eventIcon(event.type),
        label: `Gained [${event.keyword}]`,
      };
    case "attack-active-granted":
      return {
        cardNumber: event.targetCardNumber,
        icon: eventIcon(event.type),
        label: "Can attack active Characters this turn",
      };
    case "attack-prevented":
      return {
        cardNumber: event.targetCardNumber,
        icon: eventIcon(event.type),
        label: `Cannot attack through turn ${event.expiresAtTurn}`,
      };
    case "refresh-prevented":
      return {
        cardNumber: event.targetCardNumber,
        icon: eventIcon(event.type),
        label: `Stays rested through turn ${event.expiresAtTurn}`,
      };
    case "rest-prevented":
      return {
        cardNumber: event.targetCardNumber,
        icon: eventIcon(event.type),
        label: `Cannot be rested through turn ${event.expiresAtTurn}`,
      };
    case "effect-negated":
      return {
        cardNumber: event.targetCardNumber,
        icon: eventIcon(event.type),
        label: "Effects negated",
      };
    // Player restrictions target a player rather than a card, so show the source card.
    case "player-restricted":
      return {
        cardNumber: event.sourceCardNumber,
        icon: eventIcon(event.type),
        label: `${restrictionClause(event, seat(event.playerId, viewer), seatOwns(event.playerId, viewer))} through turn ${event.untilTurn}`,
      };
    default:
      return null;
  }
}

function renderNoticeSingleGroup(
  cardNumber: string,
  entries: readonly { icon: string; label: string; times: number }[],
): string {
  const label = `${cardLabel(cardNumber)} — ${entries
    .map(
      (entry) => `${entry.label}${entry.times > 1 ? ` ×${entry.times}` : ""}`,
    )
    .join(", ")}`;
  // Put the count on the verb once there are multiple distinct verbs on one face.
  const cardTimes = entries.length === 1 ? (entries[0]?.times ?? 1) : 1;
  const actions = entries
    .map(
      (entry) =>
        `<span class="single-action"><span class="pair-direction-mark">${icon(entry.icon, "")}</span><b>${escapeHtml(entry.label)}${entries.length > 1 && entry.times > 1 ? ` ×${entry.times}` : ""}</b></span>`,
    )
    .join("");
  return `<div class="opponent-action-single" role="group" aria-label="${escapeHtml(label)}">${renderOpponentActionCard(cardNumber, undefined, cardTimes)}<span class="single-actions" aria-hidden="true">${actions}</span></div>`;
}

type NoticeRow = { key: string; times: number } & (
  | { kind: "pair"; pair: NoticePair }
  | {
      kind: "single";
      cardNumber: string;
      entries: { icon: string; label: string; times: number }[];
    }
  | { kind: "note"; step: NoticeStep }
);

export function renderOpponentActionSteps(
  events: readonly PublicEvent[],
  observation: GameObservation,
  viewer: PlayerId,
): string {
  const rows: NoticeRow[] = [];
  for (const event of events) {
    // The engine follows this outcome with the `character-ko` event that already draws it.
    if (event.type === "battle-resolved" && event.outcome === "character-ko")
      continue;
    const pair = noticePair(event, observation);
    if (pair) {
      const subject =
        pair.affected.kind === "card" ? pair.affected.cardNumber : "covers";
      const key = `pair|${pair.sourceCardNumber}|${pair.icon}|${pair.label}|${subject}`;
      const seen = rows.find((row) => row.key === key);
      if (!seen || seen.kind !== "pair") {
        rows.push({ kind: "pair", key, pair, times: 1 });
        continue;
      }
      seen.times += 1;
      if (
        seen.pair.affected.kind === "covers" &&
        pair.affected.kind === "covers"
      ) {
        seen.pair = {
          ...seen.pair,
          affected: {
            kind: "covers",
            count: seen.pair.affected.count + pair.affected.count,
          },
        };
      }
      continue;
    }
    const single = noticeSingle(event, observation, viewer);
    if (single) {
      const key = `single|${single.cardNumber}`;
      const seen = rows.find((row) => row.key === key);
      if (seen && seen.kind === "single") {
        const entry = seen.entries.find(
          (candidate) =>
            candidate.icon === single.icon && candidate.label === single.label,
        );
        if (entry) entry.times += 1;
        else
          seen.entries.push({
            icon: single.icon,
            label: single.label,
            times: 1,
          });
        continue;
      }
      rows.push({
        kind: "single",
        key,
        cardNumber: single.cardNumber,
        entries: [{ icon: single.icon, label: single.label, times: 1 }],
        times: 1,
      });
      continue;
    }
    rows.push({
      kind: "note",
      key: `note|${rows.length}`,
      step: noticeStep(event, observation, viewer),
      times: 1,
    });
  }
  if (rows.length === 0) return "";
  return `<div class="opponent-action-steps" aria-label="Steps in opponent action">${rows
    .map((row) =>
      row.kind === "pair"
        ? renderNoticePair(row.pair, row.times)
        : row.kind === "single"
          ? renderNoticeSingleGroup(row.cardNumber, row.entries)
          : renderNoticeNote(row.step),
    )
    .join("")}</div>`;
}
