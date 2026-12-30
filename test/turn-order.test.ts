import { describe, expect, it } from "vitest";
import type { MatchConfig } from "../packages/web/src/controller.js";
import {
  settleTurnOrder,
  startingPlayerFor,
  turnOrderChooser,
} from "../packages/web/src/turn-order.js";

function config(overrides: Partial<MatchConfig> = {}): MatchConfig {
  return {
    p1Deck: "ST21-001#20",
    p2Deck: "OP10-099#12",
    p1Controller: "rules",
    p2Controller: "rules",
    seed: "turn-order-a",
    startingPlayer: "random",
    ...overrides,
  };
}

describe("turn order", () => {
  it("rolls the chooser from the seed, and either seat can win it", () => {
    expect(turnOrderChooser("turn-order-a")).toBe("p1");
    expect(turnOrderChooser("turn-order-b")).toBe("p2");
    expect(turnOrderChooser("turn-order-a")).toBe("p1");
  });

  it("puts the chooser first or the other seat first", () => {
    expect(startingPlayerFor("p1", "first")).toBe("p1");
    expect(startingPlayerFor("p1", "second")).toBe("p2");
    expect(startingPlayerFor("p2", "first")).toBe("p2");
    expect(startingPlayerFor("p2", "second")).toBe("p1");
  });

  it("leaves a pinned starting seat alone", async () => {
    const pinned = config({ startingPlayer: "p2", p1Controller: "human" });
    expect(await settleTurnOrder(pinned)).toBe(pinned);
  });

  it("records the seat an agent's roll produced, so a replay is not rolled again", async () => {
    const settled = await settleTurnOrder(config());
    expect(settled.startingPlayer).not.toBe("random");
    expect(await settleTurnOrder(settled)).toBe(settled);
  });

  it("sends a rules agent second where the record puts the second seat ahead", async () => {
    const teach = "OP16-080#14";
    expect(
      (await settleTurnOrder(config({ p1Deck: teach }))).startingPlayer,
    ).toBe("p2");
  });

  it("keeps a rules agent on first where the record makes no call", async () => {
    expect((await settleTurnOrder(config())).startingPlayer).toBe("p1");
  });

  it("sends the learned model second for the same Leader", async () => {
    const teach = "OP16-080#14";
    const scored = config({ p1Deck: teach, p1Controller: "scorer" });
    expect((await settleTurnOrder(scored)).startingPlayer).toBe("p2");
  });

  it("leaves a test pilot on first, whatever its Leader's record", async () => {
    const teach = "OP16-080#14";
    const seeded = config({ p1Deck: teach, p1Controller: "random" });
    expect((await settleTurnOrder(seeded)).startingPlayer).toBe("p1");
  });

  it("sends a list the catalog does not know first", async () => {
    const unknown = config({ p1Deck: "sealed-unknown-list" });
    expect((await settleTurnOrder(unknown)).startingPlayer).toBe("p1");
  });
});
