import type { Page } from "@playwright/test";
import { test, expect, openMenu } from "./fixtures";

const place = (id: number, name: string, lat: number, lon: number, importance: number) => ({
  place_id: id,
  lat: String(lat),
  lon: String(lon),
  name,
  display_name: `${name}, Somewhere`,
  type: "cafe",
  importance,
});

/** The middle of the viewbox a search asked about. */
function middle(url: string): [number, number] {
  const [w, n, e, s] = new URL(url).searchParams.get("viewbox")!.split(",").map(Number);
  return [(n + s) / 2, (w + e) / 2];
}

async function search(page: Page, q: string) {
  await openMenu(page, "Search");
  await page.getByPlaceholder("Search location...").fill(q);
}

test("search: places around the middle of the map first, ring by ring, then further away", async ({ page }) => {
  const asked: string[] = [];
  await page.route(/nominatim\.openstreetmap\.org\/search/, (r) => {
    const url = r.request().url();
    asked.push(url);
    const [lat, lng] = middle(url);
    const km = (d: number) => lat + d / 111.2;
    if (url.includes("bounded=1")) {
      // Inside 100 km: a famous one 40 km off, a weak one 15 km off, a decent one 3 km off.
      return r.fulfill({
        json: [place(1, "Brew Far", km(40), lng, 0.9), place(2, "Brew Mid", km(15), lng, 0.1), place(3, "Brew Near", km(3), lng, 0.3)],
      });
    }
    // Anywhere: one far-away city, plus one already found.
    return r.fulfill({ json: [place(4, "Brew Town", km(900), lng, 0.8), place(1, "Brew Far", km(40), lng, 0.9)] });
  });

  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await search(page, "brew");

  const rows = page.locator("button", { hasText: /^Brew/ });
  await expect(rows).toHaveCount(4);
  await expect(rows).toHaveText([/Brew Near.*3\.0 km/, /Brew Mid.*15 km/, /Brew Far.*40 km/, /Brew Town.*900 km/]);
  await expect(page.getByText("Further away")).toBeVisible();
  expect(asked).toHaveLength(2);

  // Move the map: the next search is around the new middle, not the old one.
  const first = middle(asked[0]);
  await page.locator('[data-bottom-sheet] button[aria-label="Close"]').click();
  await expect(page.getByPlaceholder("Search location...")).toHaveCount(0);
  const map = page.locator(".leaflet-container");
  const box = (await map.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 200, box.y + box.height / 3 + 150, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  await search(page, "brewery");
  await expect.poll(() => asked.length).toBe(4);
  const second = middle(asked[2]);
  expect(Math.abs(second[1] - first[1]) + Math.abs(second[0] - first[0])).toBeGreaterThan(0.001);
});
