import { describe, expect, it } from "vitest";
import { loadBuiltInPrintedText } from "../packages/web/src/assets.js";

/**
 * A build without `--with-text` carries no printed text, and the hook that
 * would read it looks at a build-time global esbuild substitutes only for a
 * `--with-text` build. Here, as in a unit test and as in any environment that
 * is not the bundle, that global does not exist.
 *
 * What is under test is the `typeof` guard that makes that safe. A direct
 * reference to an unsubstituted global throws a ReferenceError, and this runs
 * during startup, so losing the guard does not degrade an artifact, it stops
 * it booting.
 */
describe("a build with nothing inlined", () => {
  it("loads no printed text rather than throwing", () => {
    expect(loadBuiltInPrintedText()).toBe(0);
  });
});
