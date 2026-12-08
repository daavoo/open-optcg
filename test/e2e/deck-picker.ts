import type { Page } from "@playwright/test";

/**
 * Show one list of a Leader in an open picker's builds view. A Leader's tile
 * deals whichever of its lists the model ranks first, so a test that needs a
 * particular list -- a starter deck a seeded game was written against -- goes
 * through the Leader's builds and presses that one.
 */
export async function showBuild(
  page: Page,
  seat: "p1" | "p2",
  leader: string,
  deckId: string,
): Promise<void> {
  const picker = page.locator(`#${seat}-deck-picker`);
  await picker
    .locator(`[data-builds-deck="${seat}"][data-leader="${leader}"]`)
    .click();
  await picker
    .locator(`#${seat}-deck-builds [data-build-option="${deckId}"]`)
    .click();
}

/** Open a copy of a Leader's first build in the deck editor. */
export async function editBuild(
  page: Page,
  seat: "p1" | "p2",
  leader: string,
): Promise<void> {
  await page.locator(`[data-open-picker="${seat}"]`).click();
  await page
    .locator(
      `#${seat}-deck-picker [data-builds-deck="${seat}"][data-leader="${leader}"]`,
    )
    .click();
  await page.locator(`#${seat}-deck-builds [data-edit-build]`).click();
}
