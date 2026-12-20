/**
 * Version string `createGame` stamps into every state and `provenance.ts`
 * stamps onto traces. Lives in a dependency-free leaf module to avoid a cycle
 * between `model.ts` and `provenance.ts`. Bump when an action-list change would
 * otherwise diverge without changing card data or program hashes.
 */
export const RULES_VERSION = "st31-st32-st33-st34-st35-st36-1.17";
