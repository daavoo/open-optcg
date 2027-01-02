import type { z } from "zod";
import {
  conformanceCaseSchema,
  isExtensionEffect,
  gameRecordSchema,
  leaderId,
  positionSchema,
  SEATS,
  type ConformanceCase,
  type GameRecord,
  type Position,
  type Seat,
  type SettledPosition,
} from "./schema.js";

export interface StateFormatIssue {
  path: string;
  message: string;
}

export class StateFormatError extends Error {
  readonly issues: readonly StateFormatIssue[];

  constructor(what: string, issues: readonly StateFormatIssue[]) {
    super(
      `INVALID_${what.toUpperCase()}: ${issues
        .slice(0, 5)
        .map((issue) => `${issue.path || "(root)"}: ${issue.message}`)
        .join(
          "; ",
        )}${issues.length > 5 ? ` (+${issues.length - 5} more)` : ""}`,
    );
    this.name = "StateFormatError";
    this.issues = issues;
  }
}

function schemaIssues(error: z.ZodError): StateFormatIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

export function otherSeat(seat: Seat): Seat {
  return seat === "p1" ? "p2" : "p1";
}

interface Located {
  seat: Seat;
  zone: "leader" | "character" | "stage" | "hand" | "deck" | "life" | "trash";
}

// Every instance id in the position, with where it is. The Trigger card is in
// no zone, so it is not listed here.
export function locateCards(
  position: Position | SettledPosition,
): Map<string, Located> {
  const located = new Map<string, Located>();
  for (const seat of SEATS) {
    const player = position.players[seat];
    located.set(leaderId(seat), { seat, zone: "leader" });
    for (const card of player.characters) {
      located.set(card.id, { seat, zone: "character" });
    }
    if (player.stage) located.set(player.stage.id, { seat, zone: "stage" });
    for (const zone of ["hand", "deck", "life", "trash"] as const) {
      for (const card of player[zone]) located.set(card.id, { seat, zone });
    }
  }
  return located;
}

function positionIssues(
  position: Position | SettledPosition,
  path = "",
): StateFormatIssue[] {
  const issues: StateFormatIssue[] = [];
  const at = (suffix: string) => (path ? `${path}.${suffix}` : suffix);
  const fail = (suffix: string, message: string) =>
    issues.push({ path: at(suffix), message });

  const seen = new Set<string>([leaderId("p1"), leaderId("p2")]);
  const full = (position.view ?? "full") === "full";
  const claim = (id: string, where: string) => {
    if (seen.has(id)) fail(where, `instance id ${id} is used twice`);
    if (full && id.startsWith("hidden-")) {
      fail(where, "ids starting with hidden- are reserved for redacted views");
    }
    seen.add(id);
  };
  for (const seat of SEATS) {
    const player = position.players[seat];
    player.characters.forEach((card, index) => {
      claim(card.id, `players.${seat}.characters.${index}.id`);
    });
    if (player.stage) claim(player.stage.id, `players.${seat}.stage.id`);
    for (const zone of ["hand", "deck", "life", "trash"] as const) {
      player[zone].forEach((card, index) => {
        claim(card.id, `players.${seat}.${zone}.${index}.id`);
        if (card.card === null && full) {
          fail(
            `players.${seat}.${zone}.${index}.card`,
            "hidden in a full view",
          );
        }
      });
    }
    const inMulligan = position.step === "mulligan";
    if (inMulligan !== (player.mulligan !== undefined)) {
      fail(
        `players.${seat}.mulligan`,
        inMulligan
          ? "required during the mulligan"
          : "only present during the mulligan",
      );
    }
  }
  if (position.trigger) {
    claim(position.trigger.id, "trigger.id");
    if (position.trigger.card === null && full) {
      fail("trigger.card", "hidden in a full view");
    }
  }

  const located = locateCards(position);
  const onField = (id: string) => {
    const where = located.get(id);
    return where?.zone === "leader" || where?.zone === "character"
      ? where
      : undefined;
  };

  const over = position.step === "game-over";
  if (over !== (position.decider === null)) {
    fail("decider", over ? "must be null once the game is over" : "required");
  }
  if (over !== (position.result !== undefined)) {
    fail("result", over ? "required once the game is over" : "only once over");
  }
  const pending = "pending" in position ? position.pending : undefined;
  // Mid-effect, the decider is whoever the effect asks.
  const settled = pending === undefined;
  if (
    settled &&
    position.step === "main" &&
    position.decider !== position.turnPlayer
  ) {
    fail("decider", "the turn player decides in the main step");
  }
  if (position.step === "mulligan" && position.battle) {
    fail("battle", "no battle during the mulligan");
  }
  if (
    settled &&
    (position.step === "block" || position.step === "counter") &&
    position.decider !== otherSeat(position.turnPlayer)
  ) {
    fail("decider", `the defender decides in the ${position.step} step`);
  }
  if (
    (position.step === "block" || position.step === "counter") &&
    !position.battle
  ) {
    fail("battle", `required in the ${position.step} step`);
  }
  if ((position.step === "trigger") !== (position.trigger !== null)) {
    fail(
      "trigger",
      position.step === "trigger"
        ? "required in the trigger step"
        : "only in the trigger step",
    );
  }
  const resume = position.trigger?.resume;
  if (resume && !["main", "block", "counter"].includes(resume.step)) {
    fail("trigger.resume.step", "play resumes in main, block or counter");
  }

  if (position.battle) {
    const attacker = onField(position.battle.attacker);
    const target = onField(position.battle.target);
    if (attacker?.seat !== position.turnPlayer) {
      fail("battle.attacker", "must be the turn player's Leader or Character");
    }
    if (target?.seat !== otherSeat(position.turnPlayer)) {
      fail("battle.target", "must be the opponent's Leader or Character");
    }
    position.battle.offeredAbilities?.forEach((entry, index) => {
      if (!located.has(entry.card)) {
        fail(`battle.offeredAbilities.${index}.card`, "unknown instance id");
      }
    });
  }

  position.effects.forEach((effect, index) => {
    if (effect.until !== undefined && effect.until < position.turn) {
      fail(`effects.${index}.until`, "expired effects are omitted");
    }
    if ("card" in effect && effect.card !== undefined) {
      // Negation outlasts leaving the field: [On K.O.] abilities check it.
      if (effect.type === "negated" || isExtensionEffect(effect)) {
        if (!located.has(effect.card)) {
          fail(`effects.${index}.card`, "unknown instance id");
        }
      } else if (!onField(effect.card)) {
        fail(`effects.${index}.card`, "must be a Leader or Character in play");
      }
    }
    if ("battle" in effect && effect.battle && !position.battle) {
      fail(`effects.${index}.battle`, "no battle is in progress");
    }
  });

  const uses = new Set<string>();
  position.usedAbilities.forEach((use, index) => {
    const key = `${use.player}|${use.card ?? ""}|${use.cardNumber ?? ""}|${use.ability}`;
    if (uses.has(key)) fail(`usedAbilities.${index}`, "listed twice");
    uses.add(key);
    if (
      use.card !== undefined &&
      !located.has(use.card) &&
      use.card !== position.trigger?.id
    ) {
      fail(`usedAbilities.${index}.card`, "unknown instance id");
    }
  });

  if (pending) {
    const { from, actions } = pending;
    if (full && (from === undefined || actions === undefined)) {
      fail("pending", "a full view needs from and actions");
    }
    if (!full && (from ?? actions ?? pending.shuffles) !== undefined) {
      fail(
        "pending",
        "a redacted view carries none of from, actions or shuffles",
      );
    }
    if (from) {
      if ((from.view ?? "full") !== "full") {
        fail("pending.from.view", "must be a full view");
      }
      issues.push(...positionIssues(from, at("pending.from")));
    }
  }
  return issues;
}

function parseWith<T>(
  what: string,
  schema: z.ZodType<T>,
  value: unknown,
  semantic: (parsed: T) => StateFormatIssue[],
): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new StateFormatError(what, schemaIssues(result.error));
  }
  const issues = semantic(result.data);
  if (issues.length > 0) throw new StateFormatError(what, issues);
  return result.data;
}

export function validatePosition(value: unknown): StateFormatIssue[] {
  const result = positionSchema.safeParse(value);
  return result.success
    ? positionIssues(result.data)
    : schemaIssues(result.error);
}

export function parsePosition(value: unknown): Position {
  return parseWith("position", positionSchema, value, (position) =>
    positionIssues(position),
  );
}

function recordIssues(record: GameRecord): StateFormatIssue[] {
  const issues: StateFormatIssue[] = [];
  for (const seat of SEATS) {
    const deck = record.players[seat].deck;
    const ids = new Set(deck.map((_, index) => `${seat}-card-${index + 1}`));
    record.shuffles[seat].forEach((shuffle, index) => {
      const distinct = new Set(shuffle);
      if (distinct.size !== shuffle.length) {
        issues.push({
          path: `shuffles.${seat}.${index}`,
          message: "lists a card twice",
        });
      }
      for (const id of shuffle) {
        if (!ids.has(id)) {
          issues.push({
            path: `shuffles.${seat}.${index}`,
            message: `${id} is not one of ${seat}'s deck cards`,
          });
          break;
        }
      }
    });
  }
  return issues;
}

export function parseGameRecord(value: unknown): GameRecord {
  return parseWith("game_record", gameRecordSchema, value, recordIssues);
}

export function parseConformanceCase(value: unknown): ConformanceCase {
  return parseWith("conformance_case", conformanceCaseSchema, value, (c) => [
    ...positionIssues(c.position, "position"),
    ...(c.after ? positionIssues(c.after.position, "after.position") : []),
  ]);
}
