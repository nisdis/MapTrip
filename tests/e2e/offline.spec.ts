import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test as base } from "@playwright/test";
import { test, expect, fakeGps, fix, hold, hasDb, isolate, openMenu } from "./fixtures";

const truncate = () =>
  execFileSync(
    "node",
    [
      "-e",
      `const {Pool}=require('pg');const p=new Pool({connectionString:process.env.DATABASE_URL});p.query('truncate follows, blocks, trip_reports, trip_views, profiles, live_shares, trips, saved_places, session, account, verification, "user" cascade').then(()=>p.end())`,
    ],
    { stdio: "inherit" },
  );

async function recordAndSave(page: import("@playwright/test").Page, name: string) {
  await fix(page, 12.97, 77.6, 0, 0);
  await page.getByRole("button", { name: "Record a trip" }).click();
  for (let i = 1; i <= 6; i++) await fix(page, 12.97 + i * 0.001, 77.6, i * 10, 11, 900 + i);
  await hold(page, 'button[aria-label^="Finish trip"]');
  await page.fill("#trip-name", name);
  await page.getByRole("button", { name: "Save trip" }).click();
}

test.describe("offline, then back online", () => {
  test.skip(!hasDb, "needs DATABASE_URL (a Postgres for the API)");
  test.beforeAll(() => {
    execFileSync("node", ["scripts/migrate.mjs"], { stdio: "ignore" });
    truncate();
  });

  test("record and save offline; it backs up by itself when the connection returns", async ({ page, context }) => {
    await page.goto("/");
    await page.waitForSelector(".leaflet-container");
    // Signed in (auto backup is for signed-in people).
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByLabel("Email").fill("offline@test.com");
    await page.getByLabel("Password").fill("password123");
    await page.getByText("New here? Create an account").click();
    await page.getByRole("button", { name: "Create account", exact: true }).click();
    // Signed in: the header's "Sign in" button is gone.
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toHaveCount(0, { timeout: 10_000 });

    await context.setOffline(true);
    await expect(page.getByRole("status").filter({ hasText: "You're offline" })).toBeVisible();
    await recordAndSave(page, "Tunnel ride");

    await openMenu(page, "Trips");
    await expect(page.getByText("1 trip will back up when you're online.")).toBeVisible();
    await expect(page.locator("li").filter({ hasText: "Tunnel ride" })).not.toContainText("Saved to cloud");

    await context.setOffline(false);
    await expect(page.getByText("All trips are backed up to your account (private).")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("li").filter({ hasText: "Tunnel ride" })).toContainText("Saved to cloud");
    await expect(page.getByRole("status").filter({ hasText: "You're offline" })).toHaveCount(0);
  });
});

test("GPX: export a trip, import the file back as an 'Imported' trip", async ({ page }) => {
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await recordAndSave(page, "Ride to export");
  await openMenu(page, "Trips");

  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export Ride to export as GPX" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("Ride-to-export.gpx");
  const path = await download.path();
  const xml = readFileSync(path!, "utf8");
  expect(xml).toContain("<name>Ride to export</name>");
  expect(xml.match(/<trkpt /g)!.length).toBeGreaterThanOrEqual(6);

  await page.getByLabel("Import a GPX file").setInputFiles({ name: "ride.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from(xml) });
  // It's shown on the map; in the list it's marked as imported.
  await openMenu(page, "Trips");
  const items = page.locator("li").filter({ hasText: "Ride to export" });
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: "Imported" })).toHaveCount(1);

  await page.getByLabel("Import a GPX file").setInputFiles({ name: "bad.gpx", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.getByText("That file isn't valid GPX.")).toBeVisible();
});

// The service worker on, and the tile server played by the test.
const withSw = base.extend({
  context: async ({ context }, use) => {
    await isolate(context);
    await fakeGps(context);
    await use(context);
  },
});
withSw.use({ serviceWorkers: "allow" });

withSw("save an area: its map tiles are served offline, even after the map data version changes", async ({ page, context }) => {
  const tile = Buffer.from("fake-vector-tile");
  await context.route("https://tiles.openfreemap.org/planet", (r) =>
    r.fulfill({ json: { tilejson: "3.0.0", tiles: ["https://tiles.openfreemap.org/planet/v1/{z}/{x}/{y}.pbf"] } }),
  );
  await context.route(/tiles\.openfreemap\.org\/planet\/v1\/\d+\/\d+\/\d+\.pbf/, (r) =>
    r.fulfill({ body: tile, contentType: "application/x-protobuf" }),
  );
  await context.route(/tiles\.openfreemap\.org\/(styles|fonts|sprites)/, (r) => r.fulfill({ body: "{}", contentType: "application/json" }));
  await context.route(/nominatim\.openstreetmap\.org\/reverse/, (r) => r.fulfill({ json: { address: { city: "Testville" } } }));

  await page.goto("/");
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, null, { timeout: 15_000 }).catch(async () => {
    await page.reload(); // first load installs it; the next is controlled
  });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15_000 });
  await page.waitForSelector(".leaflet-container");
  await fix(page, 12.97, 77.6, 0); // the first fix zooms the map in to the street
  await page.waitForTimeout(500);
  // A small area so the test is quick.
  for (let i = 0; i < 4; i++) await page.locator('button[aria-label="Zoom in"]').click().catch(() => undefined);

  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("button", { name: "Offline maps" }).click();
  await expect(page.getByLabel("Area name")).toHaveValue("Testville");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved “Testville”" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: /^Testville/ })).toBeVisible();
  // Saved only in the saved area, not also in the maps looked at lately (the stub map style draws no tiles itself).
  expect(await page.evaluate(async () => (await (await caches.open("saved-areas")).keys()).filter((k) => k.url.endsWith(".pbf")).length)).toBeGreaterThan(0);
  expect(await page.evaluate(async () => (await (await caches.open("map-tiles")).keys()).length)).toBe(0);

  // Offline, with a newer map version in the address: still served from the saved area.
  const { z, x, y } = await page.evaluate(async () => {
    const keys = await (await caches.open("saved-areas")).keys();
    const m = keys[keys.length - 1].url.match(/\/(\d+)\/(\d+)\/(\d+)\.pbf$/)!;
    return { z: m[1], x: m[2], y: m[3] };
  });
  await context.setOffline(true);
  const body = await page.evaluate(
    async (u) => {
      const r = await fetch(u);
      return r.ok ? await r.text() : `status ${r.status}`;
    },
    `https://tiles.openfreemap.org/planet/v2-newer/${z}/${x}/${y}.pbf`,
  );
  expect(body).toBe("fake-vector-tile");
  await context.setOffline(false);

  // Removing the area removes its tiles.
  page.on("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Remove Testville" }).click();
  await expect(page.getByText("None yet.")).toBeVisible();
  expect(await page.evaluate(async () => (await (await caches.open("saved-areas")).keys()).length)).toBe(0);
});

test("a whole city fits in one saved area; stopping a download keeps the areas already saved", async ({ page, context }) => {
  let slow = false;
  await context.route("https://tiles.openfreemap.org/planet", (r) =>
    r.fulfill({ json: { tilejson: "3.0.0", tiles: ["https://tiles.openfreemap.org/planet/v1/{z}/{x}/{y}.pbf"] } }),
  );
  await context.route(/tiles\.openfreemap\.org\/planet\/v1\/\d+\/\d+\/\d+\.pbf/, async (r) => {
    if (slow) await new Promise((ok) => setTimeout(ok, 40));
    await r.fulfill({ body: Buffer.from("tile"), contentType: "application/x-protobuf" }).catch(() => undefined);
  });
  await context.route(/tiles\.openfreemap\.org\/(styles|fonts|sprites)/, (r) => r.fulfill({ body: "{}", contentType: "application/json" }));
  await context.route(/nominatim\.openstreetmap\.org\/reverse/, (r) => r.fulfill({ json: { address: { city: "Bengaluru" } } }));
  const savedTiles = () => page.evaluate(async () => (await (await caches.open("saved-areas")).keys()).map((k) => k.url).sort());

  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await fix(page, 12.97, 77.6, 0); // the first fix zooms the map in to the street
  await page.waitForTimeout(500);
  const zoom = (dir: "in" | "out", n: number) =>
    (async () => {
      for (let i = 0; i < n; i++) {
        await page.locator(`button[aria-label="Zoom ${dir}"]`).click();
        await page.waitForTimeout(350); // the zoom animation
      }
    })();

  // A small area first.
  await zoom("in", 4);
  await openMenu(page, "Offline maps");
  await expect(page.getByLabel("Area name")).toHaveValue("Bengaluru"); // the suggested name, before typing ours
  await page.getByLabel("Area name").fill("Indiranagar");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved “Indiranagar”" })).toBeVisible({ timeout: 30_000 });
  const small = await savedTiles();
  expect(small.length).toBeGreaterThan(0);
  await page.locator('button[aria-label="Close"]').first().click();

  // Zoom out until the screen shows the city and its outskirts (more than the old 30 km limit).
  const sheetSize = async () => {
    await openMenu(page, "Offline maps");
    const text = (await page.getByText(/km · about/).textContent()) ?? "";
    const [w, h] = (text.match(/([\d.]+) × ([\d.]+) km/) ?? []).slice(1).map(Number);
    return Math.max(w, h);
  };
  await zoom("out", 4);
  let size = await sheetSize();
  for (let i = 0; i < 6 && size < 40; i++) {
    await page.locator('button[aria-label="Close"]').first().click();
    await zoom("out", 1);
    size = await sheetSize();
  }
  expect(size).toBeGreaterThan(40);
  expect(size).toBeLessThanOrEqual(100);
  await expect(page.getByText(/Zoom in: one area can be at most/)).toHaveCount(0);

  // Start saving it, then stop: the small area keeps every one of its tiles.
  slow = true;
  await page.getByLabel("Area name").fill("Greater Bengaluru");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/Downloading \d+ of \d+/)).toBeVisible();
  await expect.poll(async () => (await savedTiles()).length, { timeout: 10_000 }).toBeGreaterThan(small.length);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText(/Downloading/)).toHaveCount(0);
  await expect.poll(savedTiles).toEqual(small);
  await expect(page.getByRole("button", { name: /^Indiranagar/ })).toBeVisible();
});

test("with Offline maps open, the map above can still be moved to choose the area", async ({ page, context }) => {
  await context.route(/nominatim\.openstreetmap\.org\/reverse/, (r) => r.fulfill({ json: { address: { city: "Bengaluru" } } }));
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await fix(page, 12.97, 77.6, 0);
  await page.waitForTimeout(500);
  await openMenu(page, "Offline maps");
  const size = async () => {
    const text = (await page.getByText(/km · about/).textContent()) ?? "";
    return Number((text.match(/([\d.]+) × /) ?? [])[1]);
  };
  const before = await size();
  // Zoom out on the part of the map above the panel.
  await page.mouse.move(195, 150);
  await page.mouse.wheel(0, 300);
  await expect.poll(size).toBeGreaterThan(before * 1.5); // the size shown follows the map
  await expect(page.getByLabel("Area name")).toBeVisible(); // and the panel stayed open

  // The frame shows what will be saved: above the panel, with its size; red when too big.
  const frame = page.getByTestId("offline-area-frame");
  await expect(frame).toContainText(/km$/);
  const box = (await frame.boundingBox())!;
  const sheetTop = (await page.locator("[data-bottom-sheet]").boundingBox())!.y;
  expect(box.y + box.height).toBeLessThan(sheetTop);
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(300);
  }
  await expect(frame).toHaveAttribute("data-too-big", "true");
  await expect(frame).toContainText("Too big: zoom in (at most 200 km)");
});

test("Offline maps shows on the map what's already saved, by name", async ({ page, context }) => {
  await context.route(/nominatim\.openstreetmap\.org\/reverse/, (r) => r.fulfill({ json: { address: { city: "Bengaluru" } } }));
  await context.route(/tiles\.openfreemap\.org\/planet$/, (r) => r.fulfill({ json: { tiles: ["https://tiles.openfreemap.org/planet/20250101/{z}/{x}/{y}.pbf"] } }));
  await context.route(/tiles\.openfreemap\.org\/planet\/20250101\//, (r) => r.fulfill({ body: Buffer.alloc(100), contentType: "application/x-protobuf" }));
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await fix(page, 12.97, 77.6, 0);
  await page.waitForTimeout(500);
  for (let i = 0; i < 4; i++) {
    await page.locator('button[aria-label="Zoom in"]').click();
    await page.waitForTimeout(350);
  }
  await openMenu(page, "Offline maps");
  await expect(page.locator(".offline-area-label")).toHaveCount(0);
  await page.getByLabel("Area name").fill("Indiranagar");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved “Indiranagar”" })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".offline-area-label", { hasText: "Indiranagar" })).toBeVisible();
  // Only while choosing: not on the everyday map.
  await page.locator('button[aria-label="Close"]').first().click();
  await expect(page.locator(".offline-area-label")).toHaveCount(0);
  await openMenu(page, "Offline maps");
  await expect(page.locator(".offline-area-label", { hasText: "Indiranagar" })).toBeVisible();
});

test("before the first GPS fix the map shows all of Goa; the fix zooms in to the street", async ({ page, context }) => {
  const asked: string[] = [];
  await context.route(/nominatim\.openstreetmap\.org\/reverse/, (r) => {
    asked.push(r.request().url());
    return r.fulfill({ json: { address: { state: "Goa" } } });
  });
  await page.goto("/");
  await page.waitForSelector(".leaflet-container");
  await openMenu(page, "Offline maps");
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  const u = new URL(asked[0]);
  // The middle of the frame (the map above the panel): over Goa.
  expect(Number(u.searchParams.get("lat"))).toBeGreaterThan(14.9);
  expect(Number(u.searchParams.get("lat"))).toBeLessThan(16.9);
  expect(Number(u.searchParams.get("lon"))).toBeCloseTo(74.05, 1);
  // The whole state is on screen: far more than a street.
  const wide = (await page.getByText(/km · about/).textContent()) ?? "";
  expect(Math.max(...(wide.match(/([\d.]+) × ([\d.]+) km/) ?? []).slice(1).map(Number))).toBeGreaterThan(60);
  await page.locator('button[aria-label="Close"]').first().click();

  await fix(page, 12.97, 77.6, 0);
  await page.waitForTimeout(500);
  await openMenu(page, "Offline maps");
  const text = (await page.getByText(/km · about/).textContent()) ?? "";
  const [w, h] = (text.match(/([\d.]+) × ([\d.]+) km/) ?? []).slice(1).map(Number);
  expect(Math.max(w, h)).toBeLessThan(5);
});

withSw("iPhone (HEIC) photos: offline before the decoder is on the phone, it says to connect once; after that, they open offline", async ({ page, context }) => {
  await context.route(/tiles\.openfreemap\.org/, (r) => r.fulfill({ body: "{}", contentType: "application/json" }));
  const alerts: string[] = [];
  page.on("dialog", (d) => {
    alerts.push(d.message());
    void d.dismiss();
  });
  const iphone = { name: "IMG_9968.jpg", mimeType: "image/jpeg", buffer: readFileSync(new URL("./media/photo-iphone.heic", import.meta.url)) };
  const addPhoto = async (expectAdded: number | null) => {
    await page.waitForSelector(".leaflet-container");
    await fix(page, 12.97, 77.6, 0, 0);
    await page.getByRole("button", { name: "Record a trip" }).click();
    const hud = page.locator('section[aria-label="Trip recorder"]');
    await hud.getByRole("button", { name: "Add photo or video" }).click();
    await page.getByRole("menu", { name: "Add photo or video" }).getByRole("menuitem", { name: "Choose from gallery" }).locator("input").setInputFiles([iphone]);
    if (expectAdded) await expect(hud.getByLabel(`Add photo or video (${expectAdded} added)`)).toBeVisible({ timeout: 20_000 });
  };

  await page.goto("/");
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, null, { timeout: 15_000 }).catch(() => page.reload());
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15_000 });

  // Offline, never downloaded: a clear message, not "damaged".
  await context.setOffline(true);
  await page.reload();
  await addPhoto(null);
  await expect.poll(() => alerts.join("\n")).toMatch(/IMG_9968\.jpg: Connect to the internet once to open iPhone \(HEIC\) photos/);

  // Online once: it's added, and the decoder is kept on the phone.
  await context.setOffline(false);
  await page.reload();
  await addPhoto(1);
  await expect.poll(() => page.evaluate(async () => (await (await caches.open("photo-decoder")).keys()).length)).toBe(1);

  // Offline again, after a fresh start of the app: still opens.
  await context.setOffline(true);
  await page.reload();
  alerts.length = 0;
  await addPhoto(1);
  expect(alerts).toEqual([]);
});
