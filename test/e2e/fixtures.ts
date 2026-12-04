import { test as base } from "@playwright/test";

export { expect } from "@playwright/test";
export type { Browser, Page } from "@playwright/test";

/**
 * The page under test carries its assets at build time. `web:e2e` and
 * `web:e2e:ci` (package.json) build with `--test-hooks --with-art=...`, so
 * `TEST-001` has a face and a test can set a card's printed text through the
 * `__openOptcgLoadText` hook. There is no runtime pack to seed.
 */
export const test = base;
