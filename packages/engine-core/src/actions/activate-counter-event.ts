import {
  dispatchMechanicInvocations,
  getCounterEventProgram,
} from "../card-mechanics.js";
import { returnDonToDeck } from "../don.js";
import { mechanicPendingEffect } from "../effects.js";
import { counterEventPower } from "../board.js";
import { handOverPendingEffect } from "../pending.js";
import { eventActivationCost } from "../hand-price.js";
import { type ActionContext } from "./context.js";

export function applyActivateCounterEvent({
  state,
  events,
  activePlayer,
  offered,
  db,
}: ActionContext<"activate-counter-event">): void {
  const player = state.players[activePlayer];
  const eventIndex = player.hand.findIndex(
    (card) => card.instanceId === offered.eventInstanceId,
  );
  const [eventCard] = player.hand.splice(eventIndex, 1);
  const program = eventCard
    ? getCounterEventProgram(eventCard.cardNumber)
    : undefined;
  if (!eventCard || !state.activeAttack || !program) {
    throw new Error("INVALID_COUNTER_EVENT");
  }
  player.trash.push(eventCard);
  events.push({
    type: "event-activated",
    playerId: activePlayer,
    cardNumber: eventCard.cardNumber,
  });
  player.restedDon.push(
    ...player.activeDon.splice(
      0,
      eventActivationCost(
        state,
        activePlayer,
        eventCard.cardNumber,
        program.cost,
        db,
      ),
    ),
  );
  if (program.donMinus) {
    returnDonToDeck(state, activePlayer, program.donMinus, eventCard, events);
  }
  const power = counterEventPower(
    state,
    activePlayer,
    eventCard.cardNumber,
    db,
  );
  if (power !== undefined && power > 0) {
    state.activeAttack.counterPower += power;
    events.push({
      type: "counter-used",
      playerId: activePlayer,
      cardNumber: eventCard.cardNumber,
      power,
    });
  }
  if (program.program) {
    const dispatched = dispatchMechanicInvocations(state, [
      {
        context: { sourcePlayerId: activePlayer, source: eventCard },
        program: program.program,
      },
    ]);
    events.push(...dispatched.events);
    if (dispatched.pending && dispatched.invocation) {
      state.pendingEffectResume = {
        phase: "counter",
        playerId: activePlayer,
      };
      state.pendingEffect = mechanicPendingEffect(
        dispatched.invocation,
        dispatched.pending,
        dispatched.continuations,
      );
      handOverPendingEffect(state);
    }
  }
}
