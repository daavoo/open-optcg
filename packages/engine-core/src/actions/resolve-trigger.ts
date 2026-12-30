import {
  getMechanicSignalInvocations,
  getTriggerMechanicProgram,
} from "../card-mechanics.js";
import { createTriggerResult } from "../effects.js";
import { bankDamagedLifeCard } from "../life.js";
import { resumeAfterTrigger } from "../pending.js";
import { type ActionContext } from "./context.js";

export function applyResolveTrigger({
  state,
  events,
  offered,
  db,
}: ActionContext<"resolve-trigger">): void {
  const trigger = state.pendingTrigger;
  const attack = state.activeAttack;
  if (!trigger) throw new Error("NO_PENDING_TRIGGER");
  const resume =
    trigger.resume ??
    (attack
      ? { phase: "main" as const, playerId: attack.attackerPlayerId }
      : undefined);
  if (!resume) throw new Error("NO_PENDING_TRIGGER");
  if (offered.optionId === "skip") {
    events.push(
      ...bankDamagedLifeCard(state, trigger.playerId, trigger.card, db),
    );
    resumeAfterTrigger(state);
    return;
  }
  if (!getTriggerMechanicProgram(trigger.card.cardNumber)) {
    throw new Error("NO_PENDING_TRIGGER");
  }
  const opposingPlayerId = resume.playerId;
  const effectResumePhase = resume.phase === "counter" ? "main" : resume.phase;
  const player = state.players[trigger.playerId];
  // Activating reveals the Trigger card publicly; the prior card-revealed when the window opened was visibleTo the damaged player only.
  events.push({
    type: "card-revealed",
    playerId: trigger.playerId,
    cardNumber: trigger.card.cardNumber,
    sourceCardNumber: trigger.card.cardNumber,
  });
  const reactions = getMechanicSignalInvocations(state, [
    { kind: "trigger-activated", playerId: trigger.playerId },
  ]);
  // Withhold pendingDamageReactions while pendingBattleDamage still owes a second Double Attack damage point (Bandai Q&A OP05-098#4).
  const held = state.pendingBattleDamage
    ? []
    : (state.pendingDamageReactions ?? []);
  if (held.length > 0) delete state.pendingDamageReactions;
  const triggered = createTriggerResult(
    state,
    trigger.playerId,
    trigger.card,
    db,
    reactions,
    held,
  );
  const relocated = [
    ...player.board,
    ...player.hand,
    ...player.trash,
    ...player.deck,
    ...player.life,
    ...(player.stage ? [player.stage] : []),
  ].some((card) => card.instanceId === trigger.card.instanceId);
  if (!relocated) {
    player.trash.push({
      instanceId: trigger.card.instanceId,
      cardNumber: trigger.card.cardNumber,
    });
  }
  events.push(...triggered.events);
  if (!trigger.resume) state.activeAttack = null;
  state.pendingTrigger = null;
  state.phase = resume.phase;
  state.activePlayer = triggered.pending?.playerId ?? trigger.playerId;
  state.pendingEffect = triggered.pending;
  if (triggered.pending) {
    state.pendingEffectResume = {
      phase: effectResumePhase,
      playerId: opposingPlayerId,
    };
  } else {
    state.activePlayer = opposingPlayerId;
  }
}
