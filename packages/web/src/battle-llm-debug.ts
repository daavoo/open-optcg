/**
 * What a model call says, for the match history to show under the step it chose.
 *
 * A call's full request and response are large -- a 400KB observation, the whole
 * conversation replayed -- and the question a reader brings to a step is "why
 * that move?". So this reads out the parts that answer it and leaves the bodies
 * to the exported trace, which is the artefact for a bug report anyway.
 *
 * Pure: a record in, a value out, so it can be unit-tested without a match.
 */
import {
  asStepList,
  asString,
  isRecord,
  joinLegacyReasoning,
  parseExchange,
  type RawLlmRecord,
} from "./diagnostics.js";

/** One model call a trace carries, loaded from an evaluation tool trace. */
export type LlmDebugRecord = RawLlmRecord;

/** The part of a call worth reading beside the move it produced. */
export interface LlmCallSummary {
  turn: number;
  player: string;
  actionId?: string;
  error?: string;
  /** What the model wrote in its answer before naming the action. */
  reasoning?: string;
  /**
   * The turn plan the answer carried: the steps of that turn still to come.
   *
   * Worth reading beside the sentence rather than instead of it, because the
   * two answer different questions -- the plan is the turn the seat believes it
   * is playing, and the reasoning is why this step of it is the one being taken
   * now. A turn that went wrong usually shows it as a plan that changed between
   * consecutive steps with nothing on the board to explain the change, which is
   * only visible if both are in the history.
   */
  plan?: readonly string[];
  /** The provider's own thinking summary, when it returned one. */
  reasoningSummary?: string;
}

/** What a call says, without its payloads. */
export function callSummary(record: LlmDebugRecord): LlmCallSummary {
  const parsed = record.rawExchange
    ? parseExchange(record.rawExchange)
    : undefined;
  // A legacy trace's normalized response carries the fields at its top level,
  // where the provider-shaped parse does not look for them. `rationale` and
  // `turnPlan` are what the one reasoning field was split across before; a
  // trace exported then still reads, with the plan ahead of the sentence it
  // was written to support.
  const response = isRecord(record.rawExchange?.response)
    ? record.rawExchange.response
    : undefined;
  const written =
    parsed?.reasoning ??
    asString(response?.["reasoning"]) ??
    joinLegacyReasoning(
      asString(response?.["turnPlan"]),
      asString(response?.["rationale"]),
    );
  const summary = record.reasoning === written ? undefined : record.reasoning;
  const plan = parsed?.plan ?? asStepList(response?.["turnPlan"]);
  return {
    turn: record.turn,
    player: record.player,
    ...(record.actionId ? { actionId: record.actionId } : {}),
    ...(record.error ? { error: record.error } : {}),
    ...(plan ? { plan } : {}),
    ...(written ? { reasoning: written } : {}),
    ...(summary ? { reasoningSummary: summary } : {}),
  };
}

export function hasNormalizedPayloads(
  records: readonly LlmDebugRecord[],
): boolean {
  return records.some((record) => record.payloadSource === "normalized");
}
