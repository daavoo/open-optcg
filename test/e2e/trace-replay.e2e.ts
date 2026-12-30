import { expect, test, type Page } from "./fixtures.js";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const appUrl = pathToFileURL(
  resolve(process.cwd(), "dist/open-optcg.html"),
).href;

const savedMatch = {
  version: 1,
  config: {
    p1Deck: "OP06-022#7",
    p2Deck: "EB04-001#13",
    p1Controller: "rules",
    p2Controller: "rules",
    seed: "replay-e2e",
    startingPlayer: "p1",
  },
  actions: [
    "r0:mulligan:keep",
    "r1:mulligan:keep",
    "r2:pass",
    "r3:pass",
    "r4:attack:p1-leader:p2-leader",
    "r5:pass-block",
    "r6:pass-counter",
    "r7:pass",
    "r8:attack:p2-leader:p1-leader",
    "r9:pass-block",
    "r10:pass-counter",
    "r11:pass",
    "r12:attack:p1-leader:p2-leader",
    "r13:pass-block",
    "r14:pass-counter",
    "r15:pass",
    "r16:attack:p2-leader:p1-leader",
    "r17:pass-block",
    "r18:pass-counter",
    "r19:pass",
    "r20:attack:p1-leader:p2-leader",
    "r21:pass-block",
    "r22:pass-counter",
    "r23:pass",
    "r24:attack:p2-leader:p1-leader",
    "r25:pass-block",
  ],
  initialEvents: [],
  checkpoints: [],
};

async function watchTheTrace(page: Page): Promise<void> {
  await page.goto(`${appUrl}#1v1`);
  await expect(page.locator("#setup-form")).toBeVisible();
  await page.locator("#trace-input").setInputFiles({
    name: "agents.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(savedMatch)),
  });
  await page.locator("#trace-replay").click();
  await expect(page.locator(".replay-bar")).toBeVisible();
}

test("a trace is loaded to be piloted or to be watched", async ({ page }) => {
  await page.goto(`${appUrl}#1v1`);
  await expect(page.locator("#setup-form")).toBeVisible();
  await page.locator("#trace-input").setInputFiles({
    name: "agents.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(savedMatch)),
  });

  const dialog = page.locator("#trace-load-choice");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Yamato");
  await expect(dialog).toContainText("26 actions");

  await page.locator("#trace-pilot").click();
  await expect(page.locator(".game-shell")).toBeVisible();
  await expect(page.locator(".replay-bar")).toHaveCount(0);
  await expect(page.locator(".simulate-bar")).toBeVisible();
  await expect(page.locator(".revealed-hand")).toHaveCount(1);
});

test("a watched trace starts before its first action, with both hands up", async ({
  page,
}) => {
  await watchTheTrace(page);

  await expect(page.locator(".replay-position")).toHaveText("0 / 26");
  await expect(page.locator(".turn-status")).toContainText("Turn 1");
  const revealed = page.locator(".revealed-hand .game-card");
  await expect(revealed).toHaveCount(5);
  await expect(
    page.locator(".opponent-hand-zone .physical-card-back"),
  ).toHaveCount(0);
  await expect(
    page.locator(".decision-modal:not(.replay-choice-modal)"),
  ).toHaveCount(0);
  await expect(
    page.locator(".replay-choice-modal .replay-chosen-badge"),
  ).toHaveText("Chosen");
});

test("a watched trace steps, plays and jumps through the file", async ({
  page,
}) => {
  await watchTheTrace(page);
  const position = page.locator(".replay-position");

  await page.locator("#replay-forward").click();
  await expect(position).toHaveText("1 / 26");
  await page.locator("#replay-back").click();
  await expect(position).toHaveText("0 / 26");
  await expect(page.locator("#replay-back")).toBeDisabled();

  await page.locator("#replay-play").click();
  await expect(position).not.toHaveText("0 / 26");
  await page.locator("#replay-play").click();
  const paused = await position.textContent();
  await page.waitForTimeout(1600);
  await expect(position).toHaveText(paused!);

  await page.locator("#replay-turn").selectOption({ index: 2 });
  await expect(page.locator(".turn-status")).toContainText("Turn 3");
  await page.locator("#replay-turn").selectOption({ index: 1 });
  await expect(page.locator(".turn-status")).toContainText("Turn 2");
  await page.locator("#replay-turn").selectOption({ index: 3 });
  await expect(page.locator(".turn-status")).toContainText("Turn 4");
});

test("a watched trace is jumped about in from the history, not reset", async ({
  page,
}) => {
  await watchTheTrace(page);
  await page.locator("#replay-turn").selectOption({ index: 3 });
  await page.locator("#history-toggle").click();

  const jumps = page.locator(".history-reset");
  await expect(jumps.first()).toContainText("Jump");
  await jumps.last().click();
  await expect(page.locator(".rewind-confirm-dialog")).toHaveCount(0);
  await expect(page.locator(".replay-position")).not.toHaveText("26 / 26");
});

test("a seat can be taken over from the position being watched", async ({
  page,
}) => {
  await watchTheTrace(page);
  await page.locator("#replay-turn").selectOption({ index: 2 });
  const position = await page.locator(".replay-position").textContent();
  await page.locator("#replay-takeover").click();

  await expect(page.locator(".replay-bar")).toHaveCount(0);
  await expect(page.locator(".revealed-hand")).toHaveCount(0);
  await expect(
    page.locator(".opponent-hand-zone .physical-card-back").first(),
  ).toBeVisible();
  await page.locator("#history-toggle").click();
  await expect(page.locator(".history-reset").first()).toContainText("Reset");
  expect(position).not.toBeNull();
});

test("the dedicated replay route and replay.html open the trace loader", async ({
  page,
}) => {
  await page.goto(`${appUrl}#replay`);
  await expect(page.locator("#replay-loader-title")).toBeVisible();
  await page.locator("#replay-file-input").setInputFiles({
    name: "agents.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(savedMatch)),
  });
  await expect(page.locator(".replay-bar")).toBeVisible();
  await expect(page.locator(".replay-position")).toHaveText("0 / 26");

  const replayUrl = pathToFileURL(
    resolve(process.cwd(), "dist/replay.html"),
  ).href;
  await page.goto(replayUrl);
  await expect(page.locator("#replay-loader-title")).toBeVisible();
});
