import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "./fixtures.js";

const appUrl = pathToFileURL(
  resolve(process.cwd(), "dist/open-optcg.html"),
).href;
const seed = "match-f27275158584c9c5";

async function startArenaMatch(page: Page): Promise<void> {
  await page.goto(`${appUrl}?skin=arena#1v1`);
  await expect(page.locator("#setup-form")).toBeVisible();
  await page.locator("#open-matchup-config").click();
  await page.locator("#starting-player").selectOption("p1");
  await page.locator("#seed").fill(seed);
  await page.locator("#matchup-config [data-close-dialog]").last().click();
  await page.getByRole("button", { name: /Start match/ }).click();
  const mulliganModal = page.locator(".decision-modal.arena-mulligan");
  await expect(mulliganModal).toBeVisible();
  await expect(mulliganModal).toContainText("You play first");
  await expect(mulliganModal.locator(".mulligan-hand-preview")).toBeHidden();
  await expect(page.locator(".self-board .hand-zone")).toBeVisible();
  await expect(page.locator(".self-board .hand-zone .game-card")).toHaveCount(5);
  const mulliganBox = await mulliganModal.boundingBox();
  expect(mulliganBox).not.toBeNull();
  expect(mulliganBox!.y + mulliganBox!.height / 2).toBeGreaterThan(450);
  await page.screenshot({
    path: "/Users/davidd/.gemini/antigravity/brain/727f5aac-a1fe-4cb7-93a9-3f231b0f1d96/scratch/arena-mulligan.png",
  });
  await page.getByRole("button", { name: /Keep these cards/ }).click();
  await expect(page.locator(".game-shell")).toHaveClass(/phase-main/);
  const opponentNotice = page.locator(".opponent-action-modal");
  if (await opponentNotice.isVisible()) {
    await opponentNotice
      .getByRole("button", { name: "OK", exact: true })
      .click();
  }
}

test("published page and lobby allow switching between Default and OPlayTCG UI", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(appUrl);

  const picker = page.locator(".board-skin-picker");
  await expect(picker).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-board-skin", "classic");
  const defaultOption = picker.locator('[data-switch-board-skin="classic"]');
  await expect(defaultOption).toHaveText("Default");
  await expect(defaultOption).toHaveAttribute("aria-pressed", "true");

  await picker.locator('[data-switch-board-skin="arena"]').click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-board-skin",
    "arena",
  );
  expect(
    await page.evaluate(() => localStorage.getItem("open-optcg.board-skin")),
  ).toBe("arena");

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute(
    "data-board-skin",
    "arena",
  );

  await page.goto(`${appUrl}#1v1`);
  await expect(page.locator("#setup-form")).toBeVisible();
  const lobbyPicker = page.locator(".lobby-skin-bar .board-skin-picker");
  await expect(lobbyPicker).toBeVisible();
  await expect(
    lobbyPicker.locator('[data-switch-board-skin="arena"]'),
  ).toHaveAttribute("aria-pressed", "true");
  await lobbyPicker.locator('[data-switch-board-skin="classic"]').click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-board-skin",
    "classic",
  );
  expect(
    await page.evaluate(() => localStorage.getItem("open-optcg.board-skin")),
  ).toBe("classic");
});

test("arena tabletop renders OPlayTCG layout, day/night toggle, floating hands, and side panel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await startArenaMatch(page);

  await expect(page.locator(".game-shell")).toHaveAttribute(
    "data-board-skin",
    "arena",
  );
  await expect(page.locator("html")).toHaveAttribute(
    "data-arena-theme",
    "light",
  );
  await expect(page.locator(".arena-fullscreen-btn")).toBeVisible();
  await expect(page.locator(".self-board .arena-player-chip")).toBeVisible();
  await expect(page.locator(".opponent-board .arena-player-chip")).toBeVisible();
  await expect(page.locator(".self-board .arena-don-stats")).toContainText(
    "Active:",
  );
  await expect(page.locator(".self-board .arena-don-panel")).toHaveCount(0);
  await expect(page.locator(".self-board .arena-hand-fan")).toBeVisible();
  await expect(page.locator(".self-board .arena-life-title")).toContainText(
    "Life · 5",
  );

  // Self hand floats outside LEFT of Self mat; Opponent hand outside RIGHT of Opp mat.
  const selfMatBox = await page.locator(".self-board .player-mat").boundingBox();
  const selfHandBox = await page.locator(".self-board .hand-zone").boundingBox();
  const oppMatBox = await page.locator(".opponent-board .player-mat").boundingBox();
  const oppHandBox = await page
    .locator(".opponent-board .hand-zone")
    .boundingBox();
  expect(selfMatBox && selfHandBox && oppMatBox && oppHandBox).toBeTruthy();
  expect(selfHandBox!.x + selfHandBox!.width).toBeLessThanOrEqual(
    selfMatBox!.x + 4,
  );
  expect(oppHandBox!.x).toBeGreaterThanOrEqual(
    oppMatBox!.x + oppMatBox!.width - 4,
  );

  // Always-visible floating right side panel, active mat glow, and stacked deck edges.
  const sidePanel = page.locator(".arena-side-panel");
  await expect(sidePanel).toBeVisible();
  await expect(page.locator(".self-board .player-mat")).toHaveClass(
    /sim-active-mat/,
  );
  expect(
    await page.locator(".self-board .deck-pile .arena-pile-edge").count(),
  ).toBeGreaterThanOrEqual(2);
  await page.screenshot({
    path: "/Users/davidd/.gemini/antigravity/brain/727f5aac-a1fe-4cb7-93a9-3f231b0f1d96/scratch/arena-turn-banner.png",
  });
  await page.waitForTimeout(1300);
  await page.screenshot({
    path: "/Users/davidd/.gemini/antigravity/brain/727f5aac-a1fe-4cb7-93a9-3f231b0f1d96/scratch/arena-day.png",
  });

  // Day/Night toggle flips data-arena-theme to dark and back.
  await page.locator("[data-arena-theme-toggle]").click();
  await expect(page.locator("html")).toHaveAttribute("data-arena-theme", "dark");
  await page.screenshot({
    path: "/Users/davidd/.gemini/antigravity/brain/727f5aac-a1fe-4cb7-93a9-3f231b0f1d96/scratch/arena-night.png",
  });
  await page.locator("[data-arena-theme-toggle]").click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-arena-theme",
    "light",
  );

  // Hand sort button + 'S' hotkey cycle sort label.
  const sortBtn = page.locator("#arena-hand-sort");
  await expect(sortBtn).toContainText("Hand");
  await sortBtn.click();
  await expect(sortBtn).toContainText("Type");
  await page.keyboard.press("s");
  await expect(sortBtn).toContainText("Cost");

  // Hovering a card ALWAYS opens pure full-bleed art preview on the TOP-LEFT (never covers right panel).
  await page.locator(".opponent-board .mat-leader .game-card").hover();
  const preview = page.locator("#arena-hover-preview");
  await expect(preview).toBeVisible();
  await expect(preview).toHaveAttribute("data-side", "left");
  await expect(preview.locator(".arena-preview-art-only")).toBeVisible();
  const previewBox = await preview.boundingBox();
  const panelBox = await sidePanel.boundingBox();
  expect(previewBox && panelBox).toBeTruthy();
  expect(previewBox!.x + previewBox!.width).toBeLessThanOrEqual(
    panelBox!.x,
  );
  await page.screenshot({
    path: "/Users/davidd/.gemini/antigravity/brain/727f5aac-a1fe-4cb7-93a9-3f231b0f1d96/scratch/arena-hover-preview.png",
  });
  await page.mouse.move(10, 10);
  await expect(preview).toBeHidden();

  // Minimize and restore the floating right side panel.
  await sidePanel.locator("[data-arena-panel-toggle]").click();
  await expect(sidePanel).toBeHidden();
  await page.locator(".arena-panel-restore [data-arena-panel-toggle]").click();
  await expect(sidePanel).toBeVisible();

  // Verify Board UI switcher inside Arena Settings popover swaps live with Open OPTCG UI and back.
  await page.locator("[data-arena-settings-toggle]").click();
  const settingsPopover = page.locator(".arena-settings-popover");
  await expect(settingsPopover).toBeVisible();
  await expect(
    settingsPopover.locator('[data-switch-board-skin="arena"]'),
  ).toHaveAttribute("aria-pressed", "true");
  await page.locator('[data-arena-don-assign="panel"]').click();
  await page.locator('[data-arena-don-assign="cards"]').click();
  await settingsPopover.locator('[data-switch-board-skin="classic"]').click();
  await expect(page.locator(".game-shell")).toHaveAttribute(
    "data-board-skin",
    "classic",
  );
  await expect(page.locator(".board-hub")).toBeVisible();
  const classicBar = page.locator(".classic-board-skin-bar");
  await expect(classicBar).toBeVisible();
  await classicBar.locator('[data-switch-board-skin="arena"]').click();
  await expect(page.locator(".game-shell")).toHaveAttribute(
    "data-board-skin",
    "arena",
  );
  await expect(sidePanel).toBeVisible();
  await page.locator("#history-toggle").click();
  const historySidebar = page.locator(".arena-sidebar");
  await expect(historySidebar).toBeVisible();
  await historySidebar.locator("[data-close-history]").first().click();
});

test("arena Give DON!! supports OPlayTCG cards mode, panel mode, and pointer drag", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await startArenaMatch(page);

  const leader = page.locator(".self-board .mat-leader .game-card");
  const oppLeader = page.locator(".opponent-board .mat-leader .game-card");
  const turnStatus = page.locator(".turn-status");
  const sidePanel = page.locator(".arena-side-panel");

  // 1) Default "cards" mode: no floating panel, clicking active DON!! #1 picks it with emerald badge.
  await expect(page.locator(".self-board .arena-don-panel")).toHaveCount(0);
  const firstDon = page.locator('#active-don [data-don-active-index="1"]');
  await firstDon.click();
  await expect(firstDon).toHaveClass(/arena-don-picked/);
  await expect(firstDon.locator(".arena-don-pick-badge")).toHaveText("1");
  await expect(leader).toHaveClass(/arena-don-target/);
  await expect(sidePanel).toContainText(
    "1 DON!! ready: tap your Leader or a Character.",
  );
  await expect(page.locator(".card-action-modal")).toHaveCount(0);
  await expect(page.locator(".table")).not.toHaveClass(/targeting/);

  // Clicking the glowing Leader attaches the picked DON!! immediately.
  await leader.click();
  await expect(
    page.locator(".self-board .mat-leader .don-peek-card"),
  ).toHaveCount(1);

  // Advance to Turn 3 with ZERO opponent-action-modal or waiting-modal popups!
  await page.getByRole("button", { name: "End turn" }).click();
  await expect(page.locator(".opponent-action-modal")).toHaveCount(0);
  await expect(page.locator(".waiting-modal")).toHaveCount(0);
  await expect(turnStatus).toContainText("Turn 3", { timeout: 20000 });
  await expect(turnStatus).toContainText("Your turn", { timeout: 5000 });
  await expect(page.locator(".opponent-action-modal")).toHaveCount(0);
  await expect(page.locator(".waiting-modal")).toHaveCount(0);
  await expect(
    page.locator("#active-don [data-don-active-index]"),
  ).toHaveCount(3);

  // Pick 2 DON!! in "cards" mode, capture screenshot, then attach both to Leader.
  const secondDon = page.locator('#active-don [data-don-active-index="2"]');
  await secondDon.click();
  await expect(secondDon.locator(".arena-don-pick-badge")).toHaveText("2");
  await expect(leader).toHaveClass(/arena-don-target/);
  await page.screenshot({
    path: "/Users/davidd/.gemini/antigravity/brain/727f5aac-a1fe-4cb7-93a9-3f231b0f1d96/scratch/arena-give-don-cards.png",
  });
  await leader.click();
  await expect(
    page.locator(".self-board .mat-leader .don-peek-card"),
  ).toHaveCount(2);

  // 2) Switch to "panel" mode & verify Animations tier toggle inside Settings popover.
  await page.locator("[data-arena-settings-toggle]").click();
  await expect(page.locator(".arena-settings-popover")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-anim", "immersive");
  await page.locator('[data-arena-anim-tier="reduced"]').click();
  await expect(page.locator("html")).toHaveAttribute("data-anim", "reduced");
  await page.locator('[data-arena-anim-tier="immersive"]').click();
  await expect(page.locator("html")).toHaveAttribute("data-anim", "immersive");
  await page.locator('[data-arena-don-assign="panel"]').click();

  const donPanel = page.locator(".self-board .arena-don-panel");
  await expect(donPanel).toBeVisible();
  const giveBtn = donPanel.locator("[data-arena-don-toggle]");
  await expect(giveBtn).toHaveText("Give DON!!");
  await expect(donPanel.locator(".arena-don-qty")).toHaveText("×1/1");

  await giveBtn.click();
  await expect(giveBtn).toHaveText("Choose…");
  await expect(giveBtn).toHaveClass(/is-choosing/);
  await expect(leader).toHaveClass(/arena-don-target/);
  await page.screenshot({
    path: "/Users/davidd/.gemini/antigravity/brain/727f5aac-a1fe-4cb7-93a9-3f231b0f1d96/scratch/arena-give-don-panel.png",
  });

  // Cancel choosing with the button, then test direct pointer drag-and-drop from active DON!!.
  await giveBtn.click();
  await expect(giveBtn).toHaveText("Give DON!!");
  await expect(page.locator(".arena-arrow-layer")).toHaveCount(1);

  const donSlotBox = await page
    .locator('#active-don [data-don-active-index="1"]')
    .boundingBox();
  const leaderBox = await leader.boundingBox();
  expect(donSlotBox).not.toBeNull();
  expect(leaderBox).not.toBeNull();
  await page.mouse.move(
    donSlotBox!.x + donSlotBox!.width / 2,
    donSlotBox!.y + donSlotBox!.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    leaderBox!.x + leaderBox!.width / 2,
    leaderBox!.y + leaderBox!.height / 2,
    { steps: 8 },
  );
  await page.mouse.up();
  await expect(
    page.locator(".self-board .mat-leader .don-peek-card"),
  ).toHaveCount(3);

  // 3) Zero-popup direct hand play (clicking a playable hand card plays it immediately with NO modal).
  const playableHand = page.locator(".self-board .hand-cards .game-card.arena-playable");
  if ((await playableHand.count()) > 0) {
    const beforeHand = await page
      .locator(".self-board .hand-cards .game-card")
      .count();
    await playableHand.last().click();
    await expect(page.locator(".card-action-modal")).toHaveCount(0);
    await page.screenshot({
      path: "/Users/davidd/.gemini/antigravity/brain/727f5aac-a1fe-4cb7-93a9-3f231b0f1d96/scratch/arena-play-direct.png",
    });
    const afterHand = await page
      .locator(".self-board .hand-cards .game-card")
      .count();
    expect(afterHand).toBeLessThanOrEqual(beforeHand);
  }

  // 4) Zero-popup direct on-board attack targeting (no .card-action-modal, no .targeting-bar).
  if (await leader.evaluate((el) => el.classList.contains("arena-playable"))) {
    await leader.click();
    await expect(leader).toHaveClass(/arena-attacker/);
    await expect(oppLeader).toHaveClass(/arena-attack-target/);
    await expect(page.locator(".card-action-modal")).toHaveCount(0);
    await expect(sidePanel.locator("[data-arena-attack-cancel]")).toBeVisible();
    await page.screenshot({
      path: "/Users/davidd/.gemini/antigravity/brain/727f5aac-a1fe-4cb7-93a9-3f231b0f1d96/scratch/arena-direct-attack.png",
    });
    await sidePanel.locator("[data-arena-attack-cancel]").click();
    await expect(leader).not.toHaveClass(/arena-attacker/);
    await leader.click();
    await oppLeader.click();
    await expect(page.locator(".card-action-modal")).toHaveCount(0);
  }
});

test("arena Deck Look and Bottom Order modals match OPlayTCG picker with zero truncation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await startArenaMatch(page);

  const nami = page.locator('.self-board .hand-cards .game-card:has-text("OP01-016")');
  await expect(nami).toBeVisible();
  await nami.click();

  const picker = page.locator(".decision-modal.arena-picker");
  await expect(picker).toBeVisible();
  await expect(picker).not.toHaveClass(/arena-dock/);
  await expect(picker.locator(".arena-pk-shell")).toBeVisible();
  await expect(picker.locator(".pk-medal")).toBeVisible();
  await expect(picker.locator(".pk-source")).toContainText("OP01-016");
  await expect(picker.locator(".choice-inspect")).toHaveCount(0);

  // Every looked-at card tile and footer action button must sit unclipped in the viewport.
  const tiles = picker.locator(".arena-pk-tile");
  const tileCount = await tiles.count();
  expect(tileCount).toBe(5);
  for (let i = 0; i < tileCount; i += 1) {
    const box = await tiles.nth(i).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(900);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(1440);
  }
  const footer = picker.locator(".arena-pk-footer");
  await expect(footer).toBeVisible();
  const footerBox = await footer.boundingBox();
  expect(footerBox).not.toBeNull();
  expect(footerBox!.y + footerBox!.height).toBeLessThanOrEqual(900);
  const skipBtn = footer.locator("button.arena-pk-btn");
  await expect(skipBtn.first()).toBeVisible();
  const skipBox = await skipBtn.first().boundingBox();
  expect(skipBox).not.toBeNull();
  expect(skipBox!.y + skipBox!.height).toBeLessThanOrEqual(900);

  await expect(picker.locator(".arena-pk-title")).toHaveText("Look at top cards");
  await expect(skipBtn.first()).toHaveText("None");
  await page.mouse.move(10, 10);
  await page.screenshot({
    path: "/Users/davidd/.gemini/antigravity/brain/727f5aac-a1fe-4cb7-93a9-3f231b0f1d96/scratch/arena-deck-look-clean.png",
  });

  // Hovering a tile inside the modal opens the top-left full-bleed preview ABOVE the modal.
  await tiles.first().hover();
  const preview = page.locator("#arena-hover-preview");
  await expect(preview).toBeVisible();
  await expect(preview.locator(".arena-preview-art-only")).toBeVisible();
  const zOrder = await page.evaluate(() => {
    const m = document.querySelector(".decision-modal.arena-picker");
    const p = document.querySelector("#arena-hover-preview");
    return {
      modal: Number.parseInt(m ? getComputedStyle(m).zIndex : "0", 10),
      preview: Number.parseInt(p ? getComputedStyle(p).zIndex : "0", 10),
    };
  });
  expect(zOrder.preview).toBeGreaterThan(zOrder.modal);

  await page.screenshot({
    path: "/Users/davidd/.gemini/antigravity/brain/727f5aac-a1fe-4cb7-93a9-3f231b0f1d96/scratch/arena-deck-look.png",
  });

  // Select a matching card (if any) and verify Bottom Order modal is also OPlayTCG-styled & unclipped.
  const selectable = picker.locator("button.arena-pk-tile");
  if ((await selectable.count()) > 0) {
    await selectable.first().click();
  } else {
    await skipBtn.first().click();
  }

  const orderGrid = picker.locator(".arena-order-grid");
  if (await orderGrid.isVisible()) {
    await expect(picker).not.toHaveClass(/arena-dock/);
    await expect(picker.locator(".pk-mark").first()).toBeVisible();
    const confirmBtn = picker.locator(".arena-pk-footer button.arena-pk-btn.is-primary");
    await expect(confirmBtn).toBeVisible();
    const confirmBox = await confirmBtn.boundingBox();
    expect(confirmBox).not.toBeNull();
    expect(confirmBox!.y + confirmBox!.height).toBeLessThanOrEqual(900);
    await page.screenshot({
      path: "/Users/davidd/.gemini/antigravity/brain/727f5aac-a1fe-4cb7-93a9-3f231b0f1d96/scratch/arena-bottom-order.png",
    });
    await confirmBtn.click();
  }

  await expect(picker).toHaveCount(0);
  await expect(page.locator(".game-shell")).toHaveClass(/phase-main/);
});
