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

test("tournament flow: pick leader, size (1/7/31), edit opponents, play round, continue/abandon after loss", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(appUrl);

  // Step 1: Select your Leader / deck (picker starts closed and opens on Leader click)
  await expect(page.locator(".tournament-brand")).toBeVisible();
  const selfPicker = page.locator("#self-deck-picker");
  await expect(selfPicker).toBeHidden();
  await expect(page.locator("#tournament-leader-button")).toBeVisible();
  await expect(page.locator("#tournament-next-size")).toBeVisible();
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
  await page.locator("#tournament-next-size").click();

  // Step 2: Pick AI opponent count (1, 7, 31); top-left brand stays visible and stepper navigates
  await expect(page.locator(".tournament-brand")).toBeVisible();
  await expect(page.locator(".tournament-size-grid")).toBeVisible();
  await page.locator('[data-tournament-step="deck"]').click();
  await expect(page.locator("#tournament-leader-button")).toBeVisible();
  await page.locator('[data-tournament-step="size"]').click();
  await expect(page.locator(".tournament-size-grid")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("How many AI opponents?");
  await expect(page.locator("body")).not.toContainText("Quick bracket");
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
  await sevenCard.click();

  // Step 3: Review and edit auto-selected meta opponents
  await expect(page.locator(".tournament-brand")).toBeVisible();
  await expect(page.locator(".tournament-opponent-card")).toHaveCount(7);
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

  // Step 4: Start Bandai Swiss tournament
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

test("tournament flow: abandon after a loss ends the event as dropped", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(appUrl);
  await page.locator("#tournament-next-size").click();
  await page.locator('[data-opponent-count="7"]').click();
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
