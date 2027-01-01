import { expect, test } from "./fixtures.js";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { recordedDecks } from "./recorded-decks.js";

const appUrl = pathToFileURL(
  resolve(process.cwd(), "dist/open-optcg.html"),
).href;

test("a top-or-bottom placement offers both ends, in the composed order", async ({
  page,
}) => {
  await page.goto(`${appUrl}#1v1`);
  await expect(page.locator("#setup-form")).toBeVisible();

  const savedMatch = {
    version: 1,
    config: {
      ...recordedDecks(
        "(Purple) Enel - Official Feature Deck",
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
      "r2:play:3:p1-card-5",
      "r3:effect:apply",
      "r4:pass",
      "r5:play:0:p2-card-1",
      "r6:effect:p2-card-23",
      "r7:effect:order:0,1,2,3",
      "r8:activate:mechanic-main:p2-card-1",
      "r9:effect:skip",
      "r10:activate:mechanic-event:p2-card-50",
      "r11:effect:skip",
      "r12:effect:p1-card-5",
      "r13:pass",
      "r14:play:4:p1-card-7",
      "r15:effect:apply",
      "r16:effect:return-don:rested",
      "r17:play:4:p1-card-9",
      "r18:effect:apply",
      "r19:activate:mechanic-main:p1-leader",
      "r20:effect:p1-card-5",
      "r21:attach:p1-leader",
      "r22:attack:p1-leader:p2-leader",
      "r23:pass-block",
      "r24:pass-counter",
      "r25:attack:p1-card-5:p2-leader",
      "r26:pass-block",
      "r27:pass-counter",
      "r28:pass",
      "r29:attach:p2-leader",
      "r30:play:2:p2-card-25",
      "r31:activate:mechanic-main:p2-card-1",
      "r32:effect:p2-leader",
      "r33:activate:mechanic-main:p2-leader",
      "r34:effect:p2-card-25",
      "r35:attack:p2-leader:p1-leader",
      "r36:pass-block",
      "r37:pass-counter",
      "r38:trigger:activate",
      "r39:effect:apply",
      "r40:pass",
      "r41:play:4:p1-card-24",
      "r42:effect:apply",
      "r43:effect:p1-card-18",
      "r44:effect:order:0,1,2,3",
      "r45:effect:p1-card-16",
      "r46:activate:mechanic-main:p1-leader",
      "r47:effect:p1-card-5",
      "r48:attach:p1-leader",
      "r49:attack:p1-leader:p2-leader",
      "r50:pass-block",
      "r51:pass-counter",
      "r52:attack:p1-card-5:p2-leader",
      "r53:effect:p2-card-25",
      "r54:pass-block",
      "r55:counter:p2-card-15",
      "r56:counter:p2-card-35",
      "r57:pass-counter",
      "r58:attack:p1-card-7:p2-leader",
      "r59:effect:p2-card-25",
      "r60:pass-block",
      "r61:pass-counter",
      "r62:attack:p1-card-9:p2-leader",
    ],
    initialEvents: [],
    checkpoints: [],
  };

  await page.evaluate(() => {
    (window as unknown as { __freezeAi?: boolean }).__freezeAi = true;
  });
  await page.locator("#trace-input").setInputFiles({
    name: "order-top-or-bottom-trace.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(savedMatch)),
  });
  await page.locator("#trace-pilot").click();

  const modal = page.locator(".decision-modal");
  const top = modal.getByRole("button", {
    name: "Place them at the top of your deck",
  });
  const bottom = modal.getByRole("button", {
    name: "Place them at the bottom of your deck",
  });
  await expect(top).toBeVisible();
  await expect(bottom).toBeVisible();
  await expect(top).toHaveAttribute("data-action", "r63:effect:order:0,1|2");
  await expect(bottom).toHaveAttribute("data-action", "r63:effect:order:0,1|0");

  await modal
    .getByRole("button", { name: "Move Vinsmoke Reiju later" })
    .click();
  await expect(top).toHaveAttribute("data-action", "r63:effect:order:1,0|2");
  await expect(bottom).toHaveAttribute("data-action", "r63:effect:order:1,0|0");

  await top.click();
  await expect(top).toBeHidden();
});
