import { describe, expect, it } from "vitest";
import { SELECTABLE_DECK_IDS, validateDeck } from "@one-piece-sim/decks";
import {
  TRAINING_DECK_IDS,
  TRAINING_DECK_VARIANTS,
  trainingManifest,
} from "../ml/bridge/decks.js";

/**
 * System-1 trains on lists no player is shown: the training-only decks and
 * every variant of a training deck (`ml/bridge/decks.ts`,
 * `ml/bridge/deck-variants.ts`, `ml/bridge/deck-pool-scan.ts`). A list there
 * that a tournament could not register -- a rotated card, a banned pair --
 * teaches the model a game the format does not play, and nothing else in the
 * suite reads these lists, so this is where they are held to Standard.
 *
 * Selectable decks are the catalog's and are held by its own tests.
 */
describe("training lists", () => {
  const selectable = new Set<string>(SELECTABLE_DECK_IDS);
  const ids = [
    ...TRAINING_DECK_IDS.filter((id) => !selectable.has(id)),
    ...Object.values(TRAINING_DECK_VARIANTS).flat(),
  ];

  it("are all Standard-legal fifties", () => {
    const invalid = ids.flatMap((id) => {
      const manifest = trainingManifest(id);
      if (!manifest) return [`${id}: unresolved`];
      const { errors } = validateDeck(manifest);
      return errors.map((error) => `${id}: ${error}`);
    });
    expect(ids.length).toBeGreaterThan(0);
    expect(invalid).toEqual([]);
  });

  /**
   * A list named `"<base> ~ <label>"` is another build of `<base>`, and
   * `sys1.best_variants` reads it that way to measure it against the shipped
   * list it would replace. A base that does not resolve, or a build under the
   * wrong Leader's base, would either be skipped or move another Leader's
   * shelf on a win.
   */
  it("are builds of a shipped list, under its Leader", () => {
    const problems = ids.flatMap((id) => {
      const [base, label] = id.split(" ~ ");
      if (label === undefined) return [];
      const shipped = trainingManifest(base!);
      const build = trainingManifest(id);
      if (!shipped) return [`${id}: no base deck ${base}`];
      return build && build.leader !== shipped.leader
        ? [`${id}: leads ${build.leader}, ${base} leads ${shipped.leader}`]
        : [];
    });
    expect(problems).toEqual([]);
  });
});
