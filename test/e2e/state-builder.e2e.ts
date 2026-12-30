import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "./fixtures.js";

const stateBuilderUrl = pathToFileURL(
  resolve(process.cwd(), "dist/state-builder.html"),
).href;

test("full-bleed main-phase board: click any zone to edit, step turn to update DON!!, and export JSON", async ({
  page,
}) => {
  await page.goto(stateBuilderUrl);

  // Full-bleed tabletop board: no sidebar, no floating zone bars, no phase dropdown, no dataset UI
  await expect(page.locator(".game-shell.sb-board-shell")).toBeVisible();
  await expect(page.locator(".sb-eval-drawer")).toHaveCount(0);
  await expect(page.locator(".sb-zone-bar")).toHaveCount(0);
  await expect(page.locator(".sb-hand-bar")).toHaveCount(0);
  await expect(page.locator(".sb-leader-pill")).toHaveCount(0);
  await expect(page.locator("#sb-phase-select")).toHaveCount(0);
  await expect(page.locator(".sb-battle-pill")).toHaveCount(0);
  await expect(page.locator("#sb-open-dataset")).toHaveCount(0);
  await expect(page.locator(".board-hub")).toHaveCount(0);
  await expect(page.locator("#sb-open-scenario")).toHaveCount(0);

  // Controls live in the left rail while the board uses the full viewport height beside it
  await expect(page.locator(".sb-rail")).toBeVisible();
  const railBox = await page.locator(".sb-rail").boundingBox();
  const stageBox = await page.locator(".sb-table-stage").boundingBox();
  expect(railBox).toBeTruthy();
  expect(stageBox).toBeTruthy();
  expect(railBox!.x).toBe(0);
  expect(stageBox!.x).toBeGreaterThanOrEqual(railBox!.width - 1);
  expect(stageBox!.y).toBeLessThanOrEqual(1);

  // Both DON!! deck cards must be vertically centered inside their zone
  for (const side of [".self-board", ".opponent-board"]) {
    const zoneBox = await page.locator(`${side} .don-deck-zone`).boundingBox();
    const cardBox = await page
      .locator(`${side} .don-deck-zone .don-card`)
      .boundingBox();
    expect(zoneBox).toBeTruthy();
    expect(cardBox).toBeTruthy();
    const zoneCenterY = zoneBox!.y + zoneBox!.height / 2;
    const cardCenterY = cardBox!.y + cardBox!.height / 2;
    expect(Math.abs(cardCenterY - zoneCenterY)).toBeLessThan(4);
    expect(cardBox!.y).toBeGreaterThanOrEqual(zoneBox!.y - 2);
    expect(cardBox!.y + cardBox!.height).toBeLessThanOrEqual(
      zoneBox!.y + zoneBox!.height + 2,
    );
  }

  // Click P1 Hand -> Random Fill -> inspect card tile -> remove via top-right trash -> refill 1 -> Close
  await page.locator('.self-board [data-sb-open-zone="p1:hand"]').click();
  await expect(page.locator(".sb-modal")).toBeVisible();
  await page.locator('[data-sb-random-fill="p1:hand"]').click();
  await expect(page.locator(".sb-card-grid .sb-card-tile")).toHaveCount(5);
  await expect(page.locator(".sb-zcard")).toHaveCount(0);

  await page.locator(".sb-card-tile .sb-tile-card").first().click();
  await expect(page.locator(".card-detail-backdrop")).toBeVisible();
  await page.locator(".card-detail-backdrop .card-detail-close").click();
  await expect(page.locator(".card-detail-backdrop")).toHaveCount(0);

  await page.locator(".sb-card-tile .sb-tile-trash").first().click();
  await expect(page.locator(".sb-card-grid .sb-card-tile")).toHaveCount(4);
  await expect(page.locator(".card-detail-backdrop")).toHaveCount(0);

  await page.locator('[data-sb-fill-count="p1:hand"]').fill("1");
  await page.locator('[data-sb-random-fill="p1:hand"]').click();
  await expect(page.locator(".sb-card-grid .sb-card-tile")).toHaveCount(5);

  await page.locator(".sb-modal .card-detail-close").click();
  await expect(page.locator(".self-board .hand-zone .game-card")).toHaveCount(
    5,
  );

  // Click P1 empty Character slot -> Random Fill -> Close
  await page
    .locator('.self-board [data-sb-open-zone="p1:board"]')
    .first()
    .click();
  await expect(page.locator(".sb-modal")).toBeVisible();
  await page.locator('[data-sb-random-fill="p1:board"]').click();
  await page.locator(".sb-modal .card-detail-close").click();
  await expect(
    page.locator(".self-board .character-row .game-card"),
  ).toHaveCount(2);

  // Click P1 Life stack -> Random Fill -> Close
  await page.locator('.self-board [data-sb-open-zone="p1:life"]').click();
  await expect(page.locator(".sb-modal")).toBeVisible();
  await page.locator('[data-sb-random-fill="p1:life"]').click();
  await page.locator(".sb-modal .card-detail-close").click();
  await expect(page.locator(".self-board .life-stack > b")).toHaveText("4");

  // Click P1 Deck pile -> Fill Rest (to 50) -> Close
  await page.locator('.self-board [data-sb-open-zone="p1:deck"]').click();
  await expect(page.locator(".sb-modal")).toBeVisible();
  await page.locator('[data-sb-fill-rest="p1"]').click();
  await page.locator(".sb-modal .card-detail-close").click();
  await expect(page.locator(".self-board .deck-pile > b")).toHaveText("39");

  // Click first P1 Board Character directly on the mat -> Rest + 1 DON!!
  await page.locator(".self-board .character-row .game-card").first().click();
  await expect(page.locator(".sb-modal")).toBeVisible();
  await page.locator('[data-sb-board-toggle$=":rested"]').click();
  await page.locator('[data-sb-board-don$=":1"]').click();
  await page.locator(".sb-modal .card-detail-close").click();
  const firstChar = page
    .locator(".self-board .character-row .game-card")
    .first();
  await expect(firstChar).toHaveClass(/rested/);
  await expect(firstChar).toHaveClass(/has-don/);

  // Stepping Turn automatically updates both players' DON!!
  await page.locator('[data-sb-turn-delta="1"]').click();
  await expect(page.locator(".sb-tb-stepper span")).toHaveText("Turn 8");
  await expect(page.locator(".self-board .don-deck-zone > b")).toHaveText("2");
  await expect(page.locator(".opponent-board .don-deck-zone > b")).toHaveText(
    "3",
  );

  // Export with blank name defaults to a timestamped .json filename
  await page.locator("#sb-export-state").click();
  await expect(page.locator(".sb-modal")).toBeVisible();
  const [tsDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#sb-confirm-export").click(),
  ]);
  expect(tsDownload.suggestedFilename()).toMatch(/^state-\d{8}-\d{6}\.json$/);
  const tsPath = await tsDownload.path();
  expect(tsPath).toBeTruthy();
  const tsExported = JSON.parse(await readFile(tsPath, "utf8")) as {
    version: number;
    id: string;
    state: { phase: string };
    observation: { activePlayer: string };
    offeredActions: unknown[];
  };
  expect(tsExported.version).toBe(1);
  expect(tsExported.id).toMatch(/^state-\d{8}-\d{6}$/);
  expect(tsExported.state.phase).toBe("main");
  expect(tsExported.observation.activePlayer).toBe("p1");
  expect(tsExported.offeredActions.length).toBeGreaterThan(0);

  // Export with optional custom name
  await page.locator("#sb-export-state").click();
  await expect(page.locator(".sb-modal")).toBeVisible();
  await page.locator("#sb-export-name").fill("e2e-clean-state");
  const [namedDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#sb-confirm-export").click(),
  ]);
  expect(namedDownload.suggestedFilename()).toBe("e2e-clean-state.json");
  const namedPath = await namedDownload.path();
  expect(namedPath).toBeTruthy();
  const namedExported = JSON.parse(await readFile(namedPath, "utf8")) as {
    id: string;
  };
  expect(namedExported.id).toBe("e2e-clean-state");

  // Clear board, import exported state, and resume it in a live match vs Learned Model
  await page.locator("#sb-reset-blank").click();
  await expect(page.locator(".sb-tb-stepper span")).toHaveText("Turn 7");
  await expect(
    page.locator(".self-board .character-row .game-card"),
  ).toHaveCount(0);

  await page.locator("#sb-import-input").setInputFiles(namedPath);
  await expect(page.locator(".sb-tb-stepper span")).toHaveText("Turn 8");
  await expect(page.locator(".self-board .hand-zone .game-card")).toHaveCount(
    5,
  );
  await expect(
    page.locator(".self-board .character-row .game-card"),
  ).toHaveCount(2);

  await page.locator("#sb-play-state").click();
  await expect(page.locator(".sb-modal")).toBeVisible();
  const scorerBtn = page.locator('[data-sb-play-opp="scorer"]');
  if (await scorerBtn.isEnabled()) {
    await expect(scorerBtn).toHaveClass(/active/);
  } else {
    await expect(page.locator('[data-sb-play-opp="rules"]')).toHaveClass(
      /active/,
    );
  }
  await page.locator("#sb-confirm-play").click();

  await expect(page.locator(".game-shell:not(.sb-board-shell)")).toBeVisible();
  await expect(page.locator(".turn-status")).toContainText("Turn 8");
  await expect(
    page.locator(".self-board .character-row .game-card"),
  ).toHaveCount(2);

  await page.locator("#new-game").click();
  await expect(page.locator(".game-shell.sb-board-shell")).toBeVisible();
  await expect(page.locator(".sb-tb-stepper span")).toHaveText("Turn 8");
});
