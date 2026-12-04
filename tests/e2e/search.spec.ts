import type { Page } from "@playwright/test";
import { test, expect, openMenu } from "./fixtures";

const place = (id: number, name: string, lat: number, lon: number, importance: number) => ({
  place_id: id,
  osm_type: "node",
  osm_id: id,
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
  await page.getByPlaceholder("Search, or paste a map link").fill(q);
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
  await expect(page.getByPlaceholder("Search, or paste a map link")).toHaveCount(0);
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

test("search: picking a result opens the place panel, with Directions to it", async ({ page }) => {
  await page.route(/nominatim\.openstreetmap\.org\/search/, (r) => {
    const [lat, lng] = middle(r.request().url());
    return r.fulfill({ json: [place(7, "Lalbagh", lat + 0.02, lng, 0.6)] });
  });
  // Fresh details for the place (hours etc.) arrive after the panel opens.
  await page.route(/nominatim\.openstreetmap\.org\/lookup/, (r) =>
    r.fulfill({ json: [{ ...place(7, "Lalbagh", 12.95, 77.585, 0.6), category: "leisure", type: "park", address: { country_code: "in" }, extratags: { opening_hours: "06:00-19:00" }, namedetails: { name: "Lalbagh" } }] }),
  );

  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await search(page, "lalbagh");
  await page.locator("button", { hasText: /^Lalbagh/ }).click();

  const sheet = page.locator('[role=dialog][aria-label="Place details"]');
  await expect(sheet).toContainText("Lalbagh");
  await expect(sheet.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  await sheet.getByRole("button", { name: "Directions", exact: true }).click();
  await expect(page.getByPlaceholder("Destination, or paste a map link")).toHaveValue(/Lalbagh/);
});

test("search: pasting a Google Maps share opens that place", async ({ page }) => {
  // Short links are opened by our server; here it answers as Google would.
  await page.route(/\/api\/maplink\?/, (r) =>
    r.fulfill({ json: { url: "https://www.google.com/maps/place/Cubbon+Park/@12.97,77.59,17z/data=!4m6!3m5!8m2!3d12.9763472!4d77.5929284" } }),
  );
  await page.route(/nominatim\.openstreetmap\.org/, (r) => r.fulfill({ json: [] }));
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await search(page, "Cubbon Park\nKasturba Road, Bengaluru\nhttps://maps.app.goo.gl/AbCd123");

  const sheet = page.locator('[role=dialog][aria-label="Place details"]');
  await expect(sheet).toContainText("Cubbon Park");
  await expect(sheet.getByRole("button", { name: "Directions", exact: true })).toBeVisible();
});

test("search: pasted coordinates drop a pin there", async ({ page }) => {
  await page.route(/nominatim\.openstreetmap\.org/, (r) => r.fulfill({ json: [] }));
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await search(page, "12.9716, 77.5946");
  await expect(page.locator('[role=dialog][aria-label="Place details"]')).toBeVisible();
});

// Some Google links have only the place's name and address (no coordinates or
// place id): the app looks the place up and pins it.
const GOOGLE_NAME_ONLY = "https://maps.google.com/maps?q=Toit,+298,+100+Feet+Rd,+Indiranagar,+Bengaluru,+Karnataka+560038&entry=gps";

async function nameOnlyShare(page: Page) {
  const asked: string[] = [];
  await page.route(/\/api\/maplink\?/, (r) => r.fulfill({ json: { url: GOOGLE_NAME_ONLY } }));
  await page.route(/nominatim\.openstreetmap\.org\/search/, (r) => {
    const q = new URL(r.request().url()).searchParams.get("q")!;
    asked.push(q);
    // Like Nominatim: the full Google address finds nothing, the name and area do.
    return r.fulfill({ json: q.includes("560038") ? [] : [{ ...place(42, "Toit", 12.9791, 77.6408, 0.4), type: "pub" }] });
  });
  return asked;
}

test("search: a Google share with only a name and address still drops a pin", async ({ page }) => {
  const asked = await nameOnlyShare(page);
  await page.route(/nominatim\.openstreetmap\.org\/lookup/, (r) => r.fulfill({ json: [] }));
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await search(page, "https://maps.app.goo.gl/XyZ987?g_st=awb");

  const sheet = page.locator('[role=dialog][aria-label="Place details"]');
  await expect(sheet).toContainText("Toit");
  expect(asked[asked.length - 1]).toBe("Toit, Indiranagar, Bengaluru, Karnataka");
});

test("search: when the map search can't find a link's address, the second search pins it", async ({ page }) => {
  const photon: string[] = [];
  await page.route(/\/api\/maplink\?/, (r) => r.fulfill({ json: { url: GOOGLE_NAME_ONLY } }));
  await page.route(/nominatim\.openstreetmap\.org/, (r) => r.fulfill({ json: [] }));
  await page.route(/photon\.komoot\.io/, (r) => {
    photon.push(new URL(r.request().url()).searchParams.get("q")!);
    return r.fulfill({
      json: { features: [{ geometry: { coordinates: [77.6408, 12.9791] }, properties: { name: "Toit", street: "100 Feet Road", city: "Bengaluru", countrycode: "IN", osm_type: "N", osm_id: 42, osm_value: "pub" } }] },
    });
  });
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await search(page, "https://maps.app.goo.gl/XyZ987");
  await expect(page.locator('[role=dialog][aria-label="Place details"]')).toContainText("Toit");
  expect(photon[0]).toContain("Toit");
});

test("search: a link's address nobody can find stays in the box, with what it finds to pick from", async ({ page }) => {
  await page.route(/\/api\/maplink\?/, (r) => r.fulfill({ json: { url: GOOGLE_NAME_ONLY } }));
  await page.route(/nominatim\.openstreetmap\.org/, (r) => r.fulfill({ json: [] }));
  await page.route(/photon\.komoot\.io/, (r) => r.fulfill({ json: { features: [] } }));
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await search(page, "https://maps.app.goo.gl/XyZ987");
  await expect(page.getByPlaceholder("Search, or paste a map link")).toHaveValue(/^Toit, 298, 100 Feet Rd/);
  await expect(page.getByRole("alert")).toContainText("Couldn't pin that exact address");
});

test("directions: a pasted map link sets that end of the route", async ({ page }) => {
  await nameOnlyShare(page);
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await openMenu(page, "Directions");
  await page.getByPlaceholder("Destination, or paste a map link").fill("https://maps.app.goo.gl/XyZ987");
  await expect(page.getByPlaceholder("Destination, or paste a map link")).toHaveValue("Toit");
  await page.getByPlaceholder("Starting point, or paste a map link").fill("12.9716, 77.5946");
  await expect(page.getByPlaceholder("Starting point, or paste a map link")).toHaveValue("Dropped pin");
  await expect(page.getByRole("button", { name: "Show route" })).toBeVisible();
});

test("search: Find nearby lists places of that kind on the map", async ({ page }) => {
  await page.route(/nominatim\.openstreetmap\.org\/search/, (r) => {
    const url = new URL(r.request().url());
    const [w, n, e, s] = url.searchParams.get("viewbox")!.split(",").map(Number);
    return r.fulfill({ json: [{ ...place(5, "Pump One", (n + s) / 2, (w + e) / 2, 0.3), type: "fuel", class: "amenity", category: "amenity" }] });
  });
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await openMenu(page, "Search");
  await page.getByRole("region", { name: "Find nearby" }).getByRole("button", { name: "Petrol" }).click();
  await expect(page.getByPlaceholder("Search, or paste a map link")).toHaveCount(0);
  await expect(page.getByText("Pump One").first()).toBeVisible();
});

test("search: a link with only coordinates shows the address there", async ({ page }) => {
  await page.route(/\/api\/maplink\?/, (r) => r.fulfill({ json: { url: "https://maps.google.com/?q=20.5921678,78.9761334&entry=gps&g_st=ic" } }));
  await page.route(/nominatim\.openstreetmap\.org\/reverse/, (r) =>
    r.fulfill({ json: { place_id: 9, lat: "20.5921", lon: "78.9761", category: "highway", type: "residential", display_name: "Jamthi Road, Betul, Madhya Pradesh, India", address: { road: "Jamthi Road", county: "Betul", state: "Madhya Pradesh", country_code: "in" } } }),
  );
  await page.route(/nominatim\.openstreetmap\.org\/search/, (r) => r.fulfill({ json: [] }));
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await search(page, "https://maps.app.goo.gl/6JYaeQoHGQ73kj4D6?g_st=ic");
  const sheet = page.locator('[role=dialog][aria-label="Place details"]');
  await expect(sheet).toContainText("Betul");
  await expect(sheet).not.toContainText(/^pin$/m);
});

test("search: a real Google share (name and place id only) pins the exact spot", async ({ page }) => {
  await page.route(/\/api\/maplink\?/, (r) =>
    r.fulfill({ json: { url: "https://www.google.com/maps/place/Karmelaram,+Railway+Station+road,+Carmelaram,+Janatha+Colony,+Chikkabellandur,+Bengaluru,+Karnataka+560035/data=!4m2!3m1!1s0x3bae12e72861a44f:0xe62cfc4cfeb2516d?entry=gps&g_st=ac" } }),
  );
  await page.route(/nominatim\.openstreetmap\.org/, (r) => r.fulfill({ json: [] }));
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await search(page, "https://maps.app.goo.gl/MEbkGR1PvK4iWCGp6?g_st=ac");
  const sheet = page.locator('[role=dialog][aria-label="Place details"]');
  await expect(sheet).toContainText("Karmelaram");
  await expect(sheet).toContainText("12.90736, 77.70579");
});
