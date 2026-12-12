import type { CardRecord } from "./index.js";
import { st37CardRecords } from "./generated-st37.js";

/**
 * STARTER DECK -Alabasta- [ST-37] identities: the Red/Yellow {Alabasta}
 * product.
 *
 * Printed data comes from Bandai's own card list, through
 * `pnpm reference:fetch` + `pnpm reference:audit` into `generated-st37.ts`
 * like every other set.
 */
export const st37Cards: readonly CardRecord[] = st37CardRecords;
