import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { test, expect, hasDb, openMenu } from "./fixtures";

// The page itself never scrolls (body is fixed, for the map), so every page and
// panel has to scroll its own content. Checked on a short phone screen.
test.skip(!hasDb, "needs DATABASE_URL (a Postgres for the API)");
test.use({ viewport: { width: 360, height: 560 } });

test.beforeAll(() => {
  execFileSync("node", ["scripts/migrate.mjs"], { stdio: "ignore" });
});

/** Things below the bottom of the screen that no scrolling area can bring into view. */
function unreachable(page: Page) {
  return page.evaluate(() => {
    const out: string[] = [];
    const scrollsTo = (el: Element, bottom: number) => {
      for (let a = el.parentElement; a; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (/(auto|scroll)/.test(s.overflowY) && a.scrollHeight > a.clientHeight + 1) {
          const r = a.getBoundingClientRect();
          // It can scroll far enough, and its own bottom is on screen (or it can be scrolled into view itself).
          if (r.top + a.scrollHeight - a.scrollTop >= bottom - 1 && (r.bottom <= innerHeight + 1 || scrollsTo(a, r.bottom))) return true;
        }
      }
      return false;
    };
    for (const el of document.querySelectorAll("button, a, input, textarea, select, h1, h2, h3, p, li")) {
      if (el.closest(".leaflet-container")) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
      if (r.top > innerHeight - 1 && !scrollsTo(el, r.bottom)) out.push(`${el.tagName.toLowerCase()}: ${(el.textContent ?? "").trim().slice(0, 40) || el.getAttribute("aria-label")}`);
    }
    return out;
  });
}

test("every page and panel scrolls to its end on a short screen", async ({ page }) => {
  page.on("dialog", (d) => d.accept().catch(() => undefined));
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  // Signed in, with a public name and a few shared trips (a long profile).
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByLabel("Email").fill(`scroll-${randomUUID().slice(0, 8)}@test.com`);
  await page.getByLabel("Password").fill("password123");
  await page.getByText("New here? Create an account").click();
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toHaveCount(0, { timeout: 10_000 });
  await page.request.post("/api/public", { data: { action: "profile", displayName: "Scroll Tester" } });
  let firstTrip = "";
  for (let n = 0; n < 6; n++) {
    const track = Array.from({ length: 31 }, (_, i) => ({ lat: 12.97 + i * 0.001, lng: 77.6 + n * 0.01, t: Date.now() - 3_600_000 * (n + 1) + i * 10_000, speed: 8 }));
    const id = randomUUID();
    firstTrip ||= id;
    await page.request.post("/api/trips", { data: { id, name: `Trip ${n + 1}`, kind: "recorded", createdAt: Date.now() - 3_600_000 * (n + 1), track, distanceM: 3_000, durationS: 300, photos: [] } });
    await page.request.post("/api/public", { data: { action: "settings", trip: id, visibility: "public" } });
  }
  await page.reload();
  await page.waitForSelector(".leaflet-container");
  await page.keyboard.press("Escape");

  const problems: Record<string, string[]> = {};
  const check = async (name: string) => {
    await page.waitForTimeout(600);
    const bad = await unreachable(page);
    if (bad.length) problems[name] = bad;
  };
  const close = async () => {
    await page.keyboard.press("Escape");
    const x = page.locator('button[aria-label="Close"]').first();
    if (await x.isVisible().catch(() => false)) await x.click();
  };

  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await check("Menu");
  await page.keyboard.press("Escape");
  for (const item of ["Search", "Directions", "Trips", "Explored map", "Challenges", "Saved", "People", "Offline maps", "Account"]) {
    await openMenu(page, item);
    await check(item);
    await close();
  }
  const me = (await (await page.request.get("/api/auth/get-session")).json()).user.id as string;
  await page.goto(`/u/${me}`);
  await expect(page.getByRole("heading", { name: "Scroll Tester" })).toBeVisible();
  await check("Profile");
  await page.goto(`/t/${firstTrip}`);
  await expect(page.getByText("Trip 1").first()).toBeVisible();
  await check("Trip page");

  expect(problems).toEqual({});
});
