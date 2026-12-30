export const SOURCE_BINDING = "source";

export {
  OWN_CARDS_ZONES,
  restableCards,
  type BattleTargetFilter,
  type CardSelector,
  type CardZone,
  type MechanicCondition,
  type MechanicContext,
  type MechanicEffect,
  type MechanicInvocation,
  type MechanicPendingChoice,
  type MechanicProgram,
  type MechanicProgramInvocation,
  type MechanicResult,
  type MechanicSignal,
  type MoveDestination,
  type PlayerRef,
  type ZonePosition,
} from "./mechanic-dsl.js";

export function registerEventMainPrograms(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _programs: ReadonlyMap<string, unknown>,
): void {}

export function registerReplacementPrograms(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _programs: ReadonlyMap<string, unknown>,
): void {}

export function registerTriggerPrograms(
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _programs: ReadonlyMap<string, unknown>,
): void {}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function registerWhenRestedCards(_cards: ReadonlySet<string>): void {}
