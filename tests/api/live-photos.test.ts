import { beforeAll, describe, expect, it, vi } from "vitest";
import { hasDb, resetDb, call, signUp } from "./helpers";

process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-1234";
process.env.BETTER_AUTH_URL ??= "http://localhost:5173";

// The photo store: every photo "exists" and is a tiny JPEG.
const asked: string[] = [];
const deleted: string[][] = [];
vi.mock("@vercel/blob", () => ({
  del: async (paths: string[]) => void deleted.push(paths),
  get: async (path: string) => {
    asked.push(path);
    return { statusCode: 200, stream: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])]).stream(), blob: { contentType: "image/jpeg" } };
  },
}));

const now = Date.now();
// Heading north from (12.97, 77.60): one point every ~111 m.
const trail = Array.from({ length: 10 }, (_, i) => [12.97 + i * 0.001, 77.6, now - 60_000 + i * 1000, 10, 0]);
const stats = { distanceM: 1000, estimatedM: 0, maxSpeedMs: 20, speedMs: 12, altitudeM: null, activeSeconds: 60 };
const NEAR = "11111111-1111-4111-8111-111111111111"; // at the start: never shown
const FAR = "22222222-2222-4222-8222-222222222222"; // 800 m on

describe.skipIf(!hasDb)("live share photos", async () => {
  const auth = await import("../../api/auth");
  const live = await import("../../api/live");
  const photo = await import("../../api/photo");
  let alice = "";
  const post = (body: unknown) => call(live.POST, "POST", "/api/live", body, alice);
  const view = async (token: string) => (await call(live.GET, "GET", `/api/live?token=${token}`)).json();
  const picture = (token: string, id: string) => photo.GET(new Request(`http://localhost/api/photo?live=${token}&photo=${id}`));
  const photos = [
    { id: NEAR, lat: 12.9701, lng: 77.6, t: now - 50_000 },
    { id: FAR, lat: 12.978, lng: 77.6, t: now - 10_000 },
  ];

  beforeAll(async () => {
    await resetDb();
    alice = await signUp(auth.POST as (r: Request) => Promise<Response>, "alice@test.com");
  });

  it("shows the photos chosen, except near the start, and only while sharing", async () => {
    const { token } = await (await post({ action: "start", duration: "1h", tripStartedAt: now - 60_000 })).json();
    await post({ action: "update", token, points: trail, status: "recording", stats, photos });

    expect((await view(token)).photos).toEqual([photos[1]]);
    const res = await picture(token, FAR);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(asked.at(-1)).toMatch(new RegExp(`^trips/[^/]+/${FAR}\\.jpg$`));
    expect((await picture(token, NEAR)).status).toBe(404);
    expect((await picture(token, "33333333-3333-4333-8333-333333333333")).status).toBe(404);

    // Updates without a photo list (the app's own) leave them as they are.
    await post({ action: "update", token, points: [], status: "recording", stats });
    expect((await view(token)).photos).toHaveLength(1);

    // Turned off: an empty list.
    await post({ action: "update", token, points: [], status: "recording", stats, photos: [] });
    expect((await view(token)).photos).toEqual([]);
    expect((await picture(token, FAR)).status).toBe(404);

    // Stopped: gone.
    await post({ action: "update", token, points: [], status: "recording", stats, photos });
    await post({ action: "stop", token });
    expect((await picture(token, FAR)).status).toBe(404);
  });

  it("ignores bad photo entries and refuses a photo list that isn't a list", async () => {
    const { token } = await (await post({ action: "start", duration: "1h", tripStartedAt: now - 60_000 })).json();
    const bad = [{ id: "../../x", lat: 1, lng: 1, t: now }, { id: FAR, lat: 200, lng: 1, t: now }, photos[1], photos[1]];
    await post({ action: "update", token, points: trail, status: "recording", stats, photos: bad });
    expect((await view(token)).photos).toEqual([photos[1]]);
    expect((await post({ action: "update", token, points: [], status: "recording", stats, photos: "x" })).status).toBe(400);
  });

  it("deleting a discarded trip's photos never touches one a saved trip uses", async () => {
    const trips = await import("../../api/trips");
    const del = await import("../../api/photos/delete");
    const SAVED = "44444444-4444-4444-8444-444444444444";
    const track = Array.from({ length: 5 }, (_, i) => ({ lat: 12.97 + i * 0.001, lng: 77.6, t: now - 50_000 + i * 1000, speed: 8 }));
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const uid = (await pool.query<{ id: string }>(`select id from "user" where email = 'alice@test.com'`)).rows[0].id;
    await pool.end();
    const trip = { id: "55555555-5555-4555-8555-555555555555", name: "Ride", kind: "recorded", createdAt: now - 60_000, track, distanceM: 400, durationS: 60, photos: [{ id: SAVED, addedAt: now, cloudPath: `trips/${uid}/${SAVED}.jpg` }] };
    expect((await call(trips.POST as never, "POST", "/api/trips", trip, alice)).status).toBe(200);

    deleted.length = 0;
    const res = await call(del.POST, "POST", "/api/photos/delete", { ids: [FAR, SAVED] }, alice);
    expect(await res.json()).toEqual({ deleted: 1, kept: 1 });
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toHaveLength(1);
    expect(deleted[0][0]).toMatch(new RegExp(`^trips/[^/]+/${FAR}\\.jpg$`));

    expect((await call(del.POST, "POST", "/api/photos/delete", { ids: ["../x"] }, alice)).status).toBe(400);
    expect((await call(del.POST, "POST", "/api/photos/delete", { ids: [FAR] })).status).toBe(401);
  });
});
