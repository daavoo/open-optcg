import { expect, test } from "./fixtures.js";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { recordedDecks } from "./recorded-decks.js";

const appUrl = pathToFileURL(
  resolve(process.cwd(), "dist/open-optcg.html"),
).href;

test("an optional effect's buttons say which clause is being decided", async ({
  page,
}) => {
  await page.goto(`${appUrl}#1v1`);
  await expect(page.locator("#setup-form")).toBeVisible();

  const savedMatch = {
    version: 1,
    config: {
      ...recordedDecks(
        "(Purple/Yellow) Nico Robin - 2nd Place EU Championship 26-27 S1",
        "(Red) Monkey.D.Luffy - Starter Deck 31",
      ),
      p1Controller: "human",
      p2Controller: "rules",
      seed: "1",
      startingPlayer: "random",
    },
    actions: [
      "r0:mulligan:keep",
      "r1:mulligan:keep",
      "r2:play:2:p1-card-42",
      "r3:effect:p1-card-7",
      "r4:effect:order:0,1",
      "r5:pass",
      "r6:play:0:p2-card-1",
      "r7:effect:p2-card-23",
      "r8:effect:order:0,1,2,3",
      "r9:activate:mechanic-event:p2-card-50",
      "r10:effect:p2-leader",
      "r11:effect:p1-card-42",
      "r12:activate:mechanic-main:p2-card-1",
      "r13:effect:p2-leader",
      "r14:pass",
    ],
    initialEvents: [],
    checkpoints: [],
  };

  await page.evaluate(() => {
    (window as unknown as { __freezeAi?: boolean }).__freezeAi = true;
  });
  await page.locator("#trace-input").setInputFiles({
    name: "optional-effect-trace.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(savedMatch)),
  });
  await page.locator("#trace-pilot").click();

  await page.locator('[data-instance="p1-leader"]').click();
  const modal = page.locator(".card-action-modal");
  await modal.locator('[data-open-targets="attack"]').click();
  await page.locator('[data-instance="p2-leader"]').click();

  const offer = page.getByRole("button", { name: "Apply [When Attacking]" });
  await expect(offer).toBeVisible();
  await expect(page.getByRole("button", { name: "Don't apply" })).toBeVisible();
});
