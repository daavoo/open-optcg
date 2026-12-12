import type { CardRecord } from "./index.js";
import { st38CardRecords } from "./generated-st38.js";

/**
 * STARTER DECK -Baroque Works- [ST-38] identities: the Blue/Black
 * {Baroque Works} product.
 *
 * Printed data comes from Bandai's own card list, through
 * `pnpm reference:fetch` + `pnpm reference:audit` into `generated-st38.ts`
 * like every other set. This file only declares what the engine does with
 * them; edit the pipeline, not the records.
 */
export const st38Cards: readonly CardRecord[] = st38CardRecords;
