import { describe, expect, it } from "vitest";
import { clockFace, HumanClock } from "../packages/web/src/ladder.js";

describe("ladder clock", () => {
  it("spends the bank only while the decision is the human's", () => {
    const clock = new HumanClock(15 * 60 * 1000);
    clock.update(true, 0);
    clock.update(false, 60_000);
    // The bot thinks for ten minutes; none of it is charged.
    clock.update(true, 660_000);
    expect(clock.remaining(690_000)).toBe(15 * 60 * 1000 - 90_000);
    expect(clock.running).toBe(true);
  });

  it("runs out at zero and stays there", () => {
    const clock = new HumanClock(1_000);
    clock.update(true, 0);
    expect(clock.expired(999)).toBe(false);
    expect(clock.expired(1_000)).toBe(true);
    expect(clock.remaining(5_000)).toBe(0);
  });

  it("draws minutes and seconds, rounding a part second up", () => {
    expect(clockFace(15 * 60 * 1000)).toBe("15:00");
    expect(clockFace(59_001)).toBe("1:00");
    expect(clockFace(9_000)).toBe("0:09");
  });
});
