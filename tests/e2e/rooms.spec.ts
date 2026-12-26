import { expect, test, type Page } from "@playwright/test";

const ROOM_KEY = "mesh-camera-node:room";
const NODE_KEY = "mesh-camera-node:node";
const PW_KEY = "mesh-camera-node:pw";
const PRIVATE_ROOM = /^[2-9a-z]{4}-[2-9a-z]{4}-[2-9a-z]{4}$/;

const stored = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);
const nodeName = async (page: Page) =>
  (JSON.parse((await stored(page, NODE_KEY)) ?? "{}") as { name?: string }).name;

/** The hash of a join link as camhub makes it. */
const joinHash = (room: string, extra: Record<string, unknown>) =>
  `#r=${room}&x=${encodeURIComponent(JSON.stringify({ v: 1, checks: [], ...extra }))}`;

test("a plain link opens a private room, not the shared one", async ({ browser, baseURL }) => {
  const rooms: string[] = [];
  for (let i = 0; i < 2; i++) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(baseURL!);
    await expect.poll(() => stored(page, ROOM_KEY)).toMatch(PRIVATE_ROOM);
    rooms.push((await stored(page, ROOM_KEY))!);
    await context.close();
  }
  expect(rooms[0]).not.toBe(rooms[1]);
});

test("a phone left in the shared room by an older build moves out of it", async ({ page }) => {
  await page.addInitScript((key) => {
    if (!sessionStorage.getItem("seeded")) localStorage.setItem(key, "default");
    sessionStorage.setItem("seeded", "1");
  }, ROOM_KEY);
  await page.goto("./");
  await expect.poll(() => stored(page, ROOM_KEY)).toMatch(PRIVATE_ROOM);
});

test("a join link sets the room, name and password", async ({ page }) => {
  await page.goto(
    `./${joinHash("first-room-1234", { name: "kitchen", pw: "test-room-password" })}`,
  );
  await expect.poll(() => stored(page, ROOM_KEY)).toBe("first-room-1234");
  expect(await nodeName(page)).toBe("kitchen");
  expect(await stored(page, PW_KEY)).toBe("test-room-password");
});

test("a second join link in the same tab replaces all three", async ({ page }) => {
  await page.goto(`./${joinHash("first-room-1234", { name: "kitchen" })}`);
  await expect.poll(() => stored(page, ROOM_KEY)).toBe("first-room-1234");
  // The shell reloads the page for the new room; read only once that is done.
  const reloaded = page.waitForEvent("load");
  await page.evaluate(
    (hash) => {
      window.location.hash = hash;
    },
    joinHash("second-room-5678", { name: "hallway", pw: "another-test-password" }),
  );
  await reloaded;
  await expect.poll(() => stored(page, ROOM_KEY)).toBe("second-room-5678");
  expect(await nodeName(page)).toBe("hallway");
  expect(await stored(page, PW_KEY)).toBe("another-test-password");
  expect(page.url()).not.toContain("#");
});
