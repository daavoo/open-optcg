/**
 * CPU URL validation for the OPlayTCG Playwright runner (`tools/oplaytcg/page.ts`).
 */
import { describe, expect, it } from "vitest";
import { parseCpuPlayUrl } from "../tools/oplaytcg/page.js";

describe("parseCpuPlayUrl", () => {
  it("extracts deck, cpudeck, and level from valid CPU URLs", () => {
    expect(
      parseCpuPlayUrl(
        "https://oplaytcg.com/play?cpu=1&deck=1075526&cpudeck=op09-062&level=expert",
      ),
    ).toEqual({
      deck: "1075526",
      cpuDeck: "op09-062",
      level: "expert",
    });
    expect(parseCpuPlayUrl("/play?cpu=1&level=expert")).toEqual({
      level: "expert",
    });
  });

  it("rejects non-CPU URLs, wrong paths, and wrong origins", () => {
    expect(() => parseCpuPlayUrl("https://oplaytcg.com/play")).toThrow(/cpu=1/);
    expect(() => parseCpuPlayUrl("https://oplaytcg.com/play?cpu=0")).toThrow(
      /cpu=1/,
    );
    expect(() =>
      parseCpuPlayUrl("https://oplaytcg.com/es/deck-builder?cpu=1"),
    ).toThrow(/\/play\?cpu=1/);
    expect(() => parseCpuPlayUrl("https://example.com/play?cpu=1")).toThrow(
      /oplaytcg\.com/,
    );
  });
});
