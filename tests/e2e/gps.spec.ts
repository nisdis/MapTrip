import { expect, fix, test } from "./fixtures";

const gpsError = (page: import("@playwright/test").Page, code: number) =>
  page.evaluate((c) => (window as unknown as { __gpsError: (c: number) => void }).__gpsError(c), code);
const watches = (page: import("@playwright/test").Page) =>
  page.evaluate(() => (window as unknown as { __watches: number }).__watches);

test("location off at start: says so, keeps trying, and the dot appears once it's on", async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await gpsError(page, 2);
  const banner = page.getByRole("alert").filter({ hasText: "Location is off" });
  await expect(banner).toBeVisible();
  // Not in the app: there's no settings page to open from here.
  await expect(banner.getByRole("button", { name: "Open settings" })).toHaveCount(0);

  // It starts GPS again by itself after a few seconds.
  const before = await watches(page);
  await expect.poll(() => watches(page), { timeout: 6000 }).toBeGreaterThan(before);

  // Location switched on: the first fix clears the message.
  await fix(page, 12.97, 77.6, 0);
  await expect(banner).toBeHidden();
});

test("location not allowed: says so, and Try again asks again", async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await gpsError(page, 1);
  const banner = page.getByRole("alert").filter({ hasText: "Location isn't allowed" });
  await expect(banner).toBeVisible();
  const before = await watches(page);
  await banner.getByRole("button", { name: "Try again" }).click();
  expect(await watches(page)).toBe(before + 1);
  await fix(page, 12.97, 77.6, 0);
  await expect(banner).toBeHidden();
});

test("a slow fix isn't treated as location off", async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await gpsError(page, 3);
  await page.waitForTimeout(300);
  await expect(page.getByRole("alert").filter({ hasText: "Location" })).toHaveCount(0);
});
