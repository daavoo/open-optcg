import { z } from "zod";
import {
  abilityUseSchema,
  actionSchema,
  battleSchema,
  choiceSchema,
  conformanceCaseSchema,
  effectSchema,
  gameRecordSchema,
  playerSchema,
  positionSchema,
  recordedActionSchema,
  settledPositionSchema,
  STATE_FORMAT_VERSION,
} from "./schema.js";

export * from "./schema.js";
export * from "./validate.js";
export * from "./view.js";

// One JSON Schema for every document the format defines. It checks shape only;
// the semantic rules (README, "Validity") need `validatePosition` or an
// equivalent.
export function stateFormatJsonSchema(): Record<string, unknown> {
  const registry = z.registry<{ id: string }>();
  registry.add(positionSchema, { id: "Position" });
  registry.add(settledPositionSchema, { id: "SettledPosition" });
  registry.add(recordedActionSchema, { id: "RecordedAction" });
  registry.add(playerSchema, { id: "Player" });
  registry.add(battleSchema, { id: "Battle" });
  registry.add(effectSchema, { id: "Effect" });
  registry.add(abilityUseSchema, { id: "AbilityUse" });
  registry.add(actionSchema, { id: "Action" });
  registry.add(choiceSchema, { id: "Choice" });
  registry.add(gameRecordSchema, { id: "GameRecord" });
  registry.add(conformanceCaseSchema, { id: "ConformanceCase" });
  const { schemas } = z.toJSONSchema(registry, {
    uri: (id) => `#/$defs/${id}`,
  });
  const defs = Object.fromEntries(
    // Each definition is a fragment of this one document: no dialect or id of
    // its own.
    Object.entries(schemas).map(([id, schema]) => [
      id,
      Object.fromEntries(
        Object.entries(schema).filter(
          ([key]) => key !== "$schema" && key !== "$id",
        ),
      ),
    ]),
  );
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: `OPTCG state format v${STATE_FORMAT_VERSION}`,
    description:
      "Positions, actions, game records and conformance cases for the One Piece Card Game, independent of any engine.",
    $defs: defs,
  };
}
