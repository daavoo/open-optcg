import {
  dispatchMechanicInvocations,
  whenRestedInvocation,
} from "../card-mechanics.js";
import { mechanicPendingEffect } from "../effects.js";
import {
  eligibleWhenAttackingProgram,
  offerAttackReactions,
} from "../battle.js";
import { leaderInstanceId, opponentOf } from "../board.js";
import { type CardInstance } from "../model.js";
import { handOverPendingEffect } from "../pending.js";
import { battleAttackPower } from "../queries.js";
import { effectsNegated } from "../static-abilities.js";
import { conditionMatches, SOURCE_BINDING } from "../mechanics.js";
import { type MechanicEffect } from "../mechanic-dsl.js";
import { type ActionContext } from "./context.js";

export function applyAttack({
  state,
  events,
  activePlayer,
  offered,
  db,
}: ActionContext<"attack">): void {
  const defenderPlayerId = opponentOf(activePlayer);
  const attackingCharacter = state.players[activePlayer].board.find(
    (card) => card.instanceId === offered.attackerInstanceId,
  );
  if (offered.attackerInstanceId === leaderInstanceId(activePlayer)) {
    state.players[activePlayer].leaderRested = true;
  } else if (attackingCharacter) {
    attackingCharacter.rested = true;
  }
  const attackerCard: CardInstance | undefined = effectsNegated(
    state,
    offered.attackerInstanceId,
  )
    ? undefined
    : offered.attackerInstanceId === leaderInstanceId(activePlayer)
      ? {
          instanceId: offered.attackerInstanceId,
          cardNumber: state.players[activePlayer].leaderCardNumber,
        }
      : attackingCharacter;
  // Assign state.activeAttack before reading declared power so 'while attacking' statics see the live attack.
  state.activeAttack = {
    attackerPlayerId: activePlayer,
    defenderPlayerId,
    attackerInstanceId: offered.attackerInstanceId,
    targetInstanceId: offered.targetInstanceId,
    battleAttackBonus: 0,
    counterPower: 0,
    defenderLeaderDonAtDeclaration:
      state.players[defenderPlayerId].leaderAttachedDon.length,
  };
  events.push({
    type: "attack-declared",
    playerId: activePlayer,
    attackerInstanceId: offered.attackerInstanceId,
    targetInstanceId: offered.targetInstanceId,
    power: battleAttackPower(state, db),
  });
  const taxedAttacker =
    attackingCharacter &&
    (attackingCharacter.attackTaxUntilTurn ?? -1) >= state.turn
      ? attackingCharacter
      : undefined;
  if (taxedAttacker) {
    const cost = taxedAttacker.attackTaxHandCards ?? 1;
    const whenAttacking = attackerCard
      ? eligibleWhenAttackingProgram(state, activePlayer, attackerCard)
      : undefined;
    const dispatched = dispatchMechanicInvocations(
      state,
      [
        {
          context: {
            sourcePlayerId: activePlayer,
            source: {
              instanceId: taxedAttacker.instanceId,
              cardNumber: taxedAttacker.cardNumber,
            },
          },
          program: {
            effect: {
              kind: "choose",
              selector: { player: "self", zone: "hand" },
              bind: "attack-tax",
              min: cost,
              max: cost,
              effect: {
                kind: "move",
                binding: "attack-tax",
                to: { player: "self", zone: "trash" },
              },
            },
          },
        },
        ...(whenAttacking && attackerCard
          ? [
              {
                context: {
                  sourcePlayerId: activePlayer,
                  source: attackerCard,
                },
                program: whenAttacking.program.program,
              },
            ]
          : []),
      ],
      db,
    );
    events.push(...dispatched.events);
    if (dispatched.pending && dispatched.invocation) {
      state.pendingEffect = mechanicPendingEffect(
        dispatched.invocation,
        dispatched.pending,
        dispatched.continuations,
      );
      state.pendingEffectResume = {
        phase: "block",
        playerId: defenderPlayerId,
      };
      state.phase = "main";
      state.activePlayer = activePlayer;
    }
    if (whenAttacking?.program.oncePerTurn) {
      state.oncePerTurn.push(whenAttacking.oncePerTurnKey);
    }
  } else if (
    attackerCard &&
    eligibleWhenAttackingProgram(state, activePlayer, attackerCard)
  ) {
    const { program, oncePerTurnKey } = eligibleWhenAttackingProgram(
      state,
      activePlayer,
      attackerCard,
    )!;
    // Check outer gate failure before dispatch (firing mutates state); a failed gate must not spend [Once Per Turn].
    const effect = program.program.effect;
    const gateFailed =
      effect.kind === "if" &&
      effect.else === undefined &&
      !conditionMatches(
        state,
        { sourcePlayerId: activePlayer, source: attackerCard },
        effect.condition,
        { [SOURCE_BINDING]: [attackerCard.instanceId] },
        db,
      );
    const dispatched = dispatchMechanicInvocations(
      state,
      [
        {
          context: { sourcePlayerId: activePlayer, source: attackerCard },
          program: program.program,
        },
      ],
      db,
    );
    events.push(...dispatched.events);
    if (dispatched.pending && dispatched.invocation) {
      state.pendingEffect = mechanicPendingEffect(
        dispatched.invocation,
        dispatched.pending,
        dispatched.continuations,
      );
      state.pendingEffectResume = {
        phase: "block",
        playerId: defenderPlayerId,
      };
      state.phase = "main";
      state.activePlayer = activePlayer;
      handOverPendingEffect(state);
      if (program.oncePerTurn && !declinedBySkip(program.program.effect)) {
        // Only leading 'you may' defers OPT; 'skip' on a mandatory effect answers an inner 'up to' while the rest still resolves.
        state.oncePerTurn.push(oncePerTurnKey);
      } else if (program.oncePerTurn) {
        // Reuses onOpponentAttackPending so resolve-effect marks the shared [Once Per Turn] key only if the player accepts, not on decline.
        state.activeAttack.onOpponentAttackPending = {
          sourceInstanceId: attackerCard.instanceId,
          oncePerTurnKey,
        };
      }
    } else if (program.oncePerTurn && !gateFailed) {
      state.oncePerTurn.push(oncePerTurnKey);
    }
  } else if (
    attackingCharacter &&
    attackerCard &&
    whenRestedInvocation(state, activePlayer, attackingCharacter)
  ) {
    const dispatched = dispatchMechanicInvocations(
      state,
      [whenRestedInvocation(state, activePlayer, attackingCharacter)!],
      db,
    );
    events.push(...dispatched.events);
    if (dispatched.pending && dispatched.invocation) {
      state.pendingEffect = mechanicPendingEffect(
        dispatched.invocation,
        dispatched.pending,
        dispatched.continuations,
      );
      state.pendingEffectResume = {
        phase: "block",
        playerId: defenderPlayerId,
      };
      state.phase = "main";
      state.activePlayer = activePlayer;
      handOverPendingEffect(state);
    }
  }
  if (!state.pendingEffect) {
    if (!offerAttackReactions(state, events)) {
      state.phase = "block";
      state.activePlayer = defenderPlayerId;
    }
  }
}

function declinedBySkip(effect: MechanicEffect): boolean {
  if (effect.kind === "optional") return true;
  if (effect.kind === "if")
    return (
      declinedBySkip(effect.then) &&
      (effect.else === undefined || declinedBySkip(effect.else))
    );
  return false;
}
