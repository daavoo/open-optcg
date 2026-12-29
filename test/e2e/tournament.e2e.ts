import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "./fixtures.js";

const appUrl = pathToFileURL(
  resolve(process.cwd(), "dist/open-optcg.html"),
).href;

async function settleTurnOrder(page: Page): Promise<void> {
  const firstBtn = page.getByRole("button", { name: /Go first/i });
  const continueBtn = page.getByRole("button", { name: /Continue/i });
  await expect(firstBtn.or(continueBtn)).toBeVisible();
  if (await firstBtn.isVisible()) {
    await firstBtn.click();
  } else {
    await continueBtn.click();
  }
}

test.describe.configure({ mode: "serial" });

test("tournament flow: side-by-side setup, pick leader, size (1/7/31), edit opponents, play round, continue/abandon after loss", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(appUrl);

  // Unified setup: Your Deck on the left, Opponents on the right with 7 shuffled opponents by default
  const brand = page.locator(".tournament-brand");
  await expect(brand).toBeVisible();
  const brandBox = await brand.boundingBox();
  expect(brandBox).not.toBeNull();
  expect(Math.abs(brandBox!.x + brandBox!.width / 2 - 640)).toBeLessThanOrEqual(
    2,
  );

  const setupGrid = page.locator(".tournament-setup-grid");
  const selfPane = page.locator(".tournament-setup-self");
  const opponentsPane = page.locator(".tournament-setup-opponents");
  await expect(selfPane).toBeVisible();
  await expect(opponentsPane).toBeVisible();
  const selfBox = await selfPane.boundingBox();
  const oppBox = await opponentsPane.boundingBox();
  expect(selfBox).not.toBeNull();
  expect(oppBox).not.toBeNull();
  expect(selfBox!.x + selfBox!.width).toBeLessThanOrEqual(oppBox!.x + 2);

  // Pane headings are vertically aligned
  const selfTitleBox = await selfPane
    .locator(".tournament-pane-title")
    .boundingBox();
  const oppTitleBox = await opponentsPane
    .locator(".tournament-pane-title")
    .boundingBox();
  expect(selfTitleBox).not.toBeNull();
  expect(oppTitleBox).not.toBeNull();
  expect(
    Math.abs(
      selfTitleBox!.y +
        selfTitleBox!.height / 2 -
        (oppTitleBox!.y + oppTitleBox!.height / 2),
    ),
  ).toBeLessThanOrEqual(2);

  await expect(page.locator("#tournament-hero-edit")).toHaveCount(0);
  await expect(page.locator(".tournament-stepper")).toHaveCount(0);
  await expect(page.locator("#tournament-leader-button")).toBeVisible();
  const startButton = page.locator("#tournament-start");
  await expect(startButton).toBeVisible();
  const initialGridBox = await setupGrid.boundingBox();
  const initialStartBox = await startButton.boundingBox();
  expect(initialGridBox).not.toBeNull();
  expect(initialStartBox).not.toBeNull();
  expect(initialStartBox!.y).toBeGreaterThanOrEqual(
    initialGridBox!.y + initialGridBox!.height - 1,
  );
  expect(
    Math.abs(initialStartBox!.x + initialStartBox!.width / 2 - 640),
  ).toBeLessThanOrEqual(2);
  await expect(page.locator("#tournament-reroll")).toBeVisible();
  await expect(page.locator(".tournament-opponent-card")).toHaveCount(7);

  const oneCard = page.locator('[data-opponent-count="1"]');
  const sevenCard = page.locator('[data-opponent-count="7"]');
  const thirtyOneCard = page.locator('[data-opponent-count="31"]');
  await expect(oneCard).toBeVisible();
  await expect(oneCard).toContainText("1");
  await expect(oneCard).toContainText("AI Opponent");
  await expect(oneCard).not.toContainText("Swiss");
  await expect(sevenCard).toBeVisible();
  await expect(sevenCard).toContainText("7");
  await expect(sevenCard).toContainText("3 Swiss Rounds");
  await expect(thirtyOneCard).toBeVisible();
  await expect(thirtyOneCard).toContainText("31");
  await expect(thirtyOneCard).toContainText("5 Swiss Rounds");

  // Pick your Leader / deck without resetting the opponent count
  const selfPicker = page.locator("#self-deck-picker");
  await expect(selfPicker).toBeHidden();
  await page.locator("#tournament-leader-button").click();
  await expect(selfPicker).toBeVisible();
  await selfPicker
    .locator('[data-pick-deck="self"][data-leader="OP17-039"]')
    .first()
    .click();
  await expect(selfPicker).toBeHidden();
  await expect(page.locator("#tournament-leader-button")).toHaveAttribute(
    "aria-label",
    /Rocks\.D\.Xebec/,
  );
  await expect(page.locator(".tournament-opponent-card")).toHaveCount(7);

  // Switch opponent counts (1, 31, 7) without shifting the outer layout
  await oneCard.click();
  await expect(page.locator(".tournament-opponent-card")).toHaveCount(1);
  const viewportBox = await page
    .locator(".tournament-opponent-viewport")
    .boundingBox();
  const singleCardBox = await page
    .locator(".tournament-opponent-card")
    .first()
    .boundingBox();
  expect(viewportBox).not.toBeNull();
  expect(singleCardBox).not.toBeNull();
  expect(singleCardBox!.x).toBeGreaterThanOrEqual(viewportBox!.x - 1);
  expect(singleCardBox!.x + singleCardBox!.width).toBeLessThanOrEqual(
    viewportBox!.x + viewportBox!.width + 1,
  );
  expect(singleCardBox!.y).toBeGreaterThanOrEqual(viewportBox!.y - 1);
  expect(singleCardBox!.y + singleCardBox!.height).toBeLessThanOrEqual(
    viewportBox!.y + viewportBox!.height + 1,
  );
  expect(
    Math.abs(
      singleCardBox!.x +
        singleCardBox!.width / 2 -
        (viewportBox!.x + viewportBox!.width / 2),
    ),
  ).toBeLessThanOrEqual(16);
  const oneGridBox = await setupGrid.boundingBox();
  const oneStartBox = await startButton.boundingBox();
  expect(Math.abs(oneGridBox!.y - initialGridBox!.y)).toBeLessThanOrEqual(2);
  expect(
    Math.abs(oneGridBox!.height - initialGridBox!.height),
  ).toBeLessThanOrEqual(2);
  expect(Math.abs(oneStartBox!.y - initialStartBox!.y)).toBeLessThanOrEqual(2);

  await thirtyOneCard.click();
  await expect(page.locator(".tournament-opponent-card")).toHaveCount(31);
  const thirtyOneGridBox = await setupGrid.boundingBox();
  const thirtyOneStartBox = await startButton.boundingBox();
  expect(Math.abs(thirtyOneGridBox!.y - initialGridBox!.y)).toBeLessThanOrEqual(
    2,
  );
  expect(
    Math.abs(thirtyOneGridBox!.height - initialGridBox!.height),
  ).toBeLessThanOrEqual(2);
  expect(
    Math.abs(thirtyOneStartBox!.y - initialStartBox!.y),
  ).toBeLessThanOrEqual(2);

  await sevenCard.click();
  await expect(page.locator(".tournament-opponent-card")).toHaveCount(7);
  const sevenGridBox = await setupGrid.boundingBox();
  const sevenStartBox = await startButton.boundingBox();
  expect(Math.abs(sevenGridBox!.y - initialGridBox!.y)).toBeLessThanOrEqual(2);
  expect(
    Math.abs(sevenGridBox!.height - initialGridBox!.height),
  ).toBeLessThanOrEqual(2);
  expect(Math.abs(sevenStartBox!.y - initialStartBox!.y)).toBeLessThanOrEqual(
    2,
  );

  // Edit an auto-selected meta opponent
  await expect(page.locator("body")).not.toContainText(
    "Review & Edit Opponents",
  );
  await expect(page.locator("body")).not.toContainText("OPlayTCG Ranked");
  await expect(page.locator("body")).not.toContainText("% meta");
  await expect(page.locator("body")).not.toContainText("Surprise");
  await page.locator('[data-edit-opponent="0"]').click();
  const picker = page.locator("#opponent-deck-picker");
  await expect(picker).toBeVisible();
  await picker
    .locator('[data-pick-deck][data-leader="OP09-042"]')
    .first()
    .click();
  await expect(picker).toBeHidden();
  await expect(
    page.locator(".tournament-opponent-card").first(),
  ).toHaveAttribute("aria-label", /Buggy/);

  // Re-roll regenerates opponents
  await page.locator("#tournament-reroll").click();
  await expect(page.locator(".tournament-opponent-card")).toHaveCount(7);

  // Start Bandai Swiss tournament
  await page.locator("#tournament-start").click();
  await expect(page.locator(".tournament-standings")).toContainText("OMW%");
  await expect(page.locator(".tournament-standings")).toContainText("OOMW%");
  await expect(page.locator("body")).not.toContainText(
    "Leaving a match before it finishes counts as a loss.",
  );
  await expect(page.locator(".tournament-pairing-seat > span")).toHaveCount(0);
  await expect(
    page.locator(".tournament-standings-leader .deck-select-leader-card"),
  ).toHaveCount(8);
  await expect(
    page.locator(".swiss-seat .deck-select-leader-card"),
  ).toHaveCount(8);
  await expect(page.locator("#tournament-play-round")).toContainText(
    "Play Round 1",
  );

  // Launch Round 1 into the Arena tabletop
  await page.locator("#tournament-play-round").click();
  await settleTurnOrder(page);
  await expect(page.locator(".game-shell")).toBeVisible();

  // Leaving before the match ends concedes it (with confirmation)
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#new-game").click();

  // Post-loss decision prompt appears with Continue / Abandon
  await expect(page.locator("#tournament-loss-prompt")).toBeVisible();
  await expect(page.locator("#tournament-continue-loss")).toBeVisible();
  await expect(page.locator("#tournament-abandon-loss")).toBeVisible();

  // Continue advances to Round 2 once the other AI table finishes
  await page.locator("#tournament-continue-loss").click();
  await expect(page.locator("#tournament-loss-prompt")).toHaveCount(0);
  await expect(page.locator("#tournament-play-round")).toContainText(
    "Play Round 2",
    { timeout: 90_000 },
  );
});

test("tournament setup stacks as 2 rows on mobile (deck top, opponents bottom)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(appUrl);

  const selfPane = page.locator(".tournament-setup-self");
  const opponentsPane = page.locator(".tournament-setup-opponents");
  await expect(selfPane).toBeVisible();
  await expect(opponentsPane).toBeVisible();
  await expect(page.locator(".tournament-opponent-card")).toHaveCount(7);

  const selfBox = await selfPane.boundingBox();
  const oppBox = await opponentsPane.boundingBox();
  const startBox = await page.locator("#tournament-start").boundingBox();
  expect(selfBox).not.toBeNull();
  expect(oppBox).not.toBeNull();
  expect(startBox).not.toBeNull();
  expect(selfBox!.y + selfBox!.height).toBeLessThanOrEqual(oppBox!.y + 2);
  expect(startBox!.y).toBeGreaterThanOrEqual(oppBox!.y + oppBox!.height - 1);

  const overflow = await page.evaluate(() => {
    const shell = document.querySelector(".setup-shell");
    if (!shell) return 0;
    return shell.scrollWidth - shell.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test("tournament flow: abandon after a loss ends the event as dropped", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(appUrl);
  await page.locator("#tournament-start").click();
  await page.locator("#tournament-play-round").click();
  await settleTurnOrder(page);
  await expect(page.locator(".game-shell")).toBeVisible();

  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#new-game").click();

  await expect(page.locator("#tournament-loss-prompt")).toBeVisible();
  await page.locator("#tournament-abandon-loss").click();
  await expect(page.locator(".tournament-complete-card")).toContainText(
    "Tournament abandoned",
  );
  await expect(page.locator(".tournament-standings")).toContainText("Dropped");
});
