import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StyleSpecification } from "maplibre-gl";
import { TILE_PROTOCOL, loadTile, routeTilesThroughPage } from "../../src/services/mapTiles";
import { SAVED_CACHE, savedTileKey } from "../../src/sw/tiles";

// A tiny stand-in for the browser's Cache Storage.
function fakeCaches(named: Record<string, Record<string, string>>) {
  const open = async (name: string) => ({
    match: async (key: string) => (named[name]?.[key] != null ? new Response(named[name][key]) : undefined),
  });
  return {
    open,
    match: async (key: string) => {
      for (const name of Object.keys(named)) if (named[name][key] != null) return new Response(named[name][key]);
      return undefined;
    },
  };
}

const offline = () => vi.fn(async () => Promise.reject(new TypeError("Failed to fetch")));
const text = (b: ArrayBuffer) => new TextDecoder().decode(b);
const TILE = "https://tiles.openfreemap.org/planet/20261201_001001_pt/14/11736/7598.pbf";

describe("map tiles fetched by the page (so saved areas show inside the app)", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("uses the network when there is one", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("online-tile")));
    vi.stubGlobal("caches", fakeCaches({}));
    expect(text(await loadTile(`${TILE_PROTOCOL}://${TILE}`))).toBe("online-tile");
  });

  it("offline, serves the tile from a saved area, whatever the map data version", async () => {
    vi.stubGlobal("fetch", offline());
    vi.stubGlobal("caches", fakeCaches({ [SAVED_CACHE]: { [savedTileKey(14, 11736, 7598)]: "saved-tile" } }));
    expect(text(await loadTile(`${TILE_PROTOCOL}://${TILE}`))).toBe("saved-tile");
  });

  it("offline, falls back to maps looked at lately, then gives up", async () => {
    vi.stubGlobal("fetch", offline());
    vi.stubGlobal("caches", fakeCaches({ "map-tiles": { [TILE]: "browsed-tile" } }));
    expect(text(await loadTile(`${TILE_PROTOCOL}://${TILE}`))).toBe("browsed-tile");
    vi.stubGlobal("caches", fakeCaches({}));
    await expect(loadTile(`${TILE_PROTOCOL}://${TILE}`)).rejects.toThrow(/offline/);
  });

  it("offline, label fonts come from what a saved area kept", async () => {
    const font = "https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/0-255.pbf";
    vi.stubGlobal("fetch", offline());
    vi.stubGlobal("caches", fakeCaches({ [SAVED_CACHE]: { [font]: "glyphs" } }));
    expect(text(await loadTile(`${TILE_PROTOCOL}://${font}`))).toBe("glyphs");
  });

  it("points the style at the page, reading the tile index from the phone when offline", async () => {
    const index = "https://tiles.openfreemap.org/planet";
    vi.stubGlobal("fetch", offline());
    vi.stubGlobal(
      "caches",
      fakeCaches({ [SAVED_CACHE]: { [index]: JSON.stringify({ tiles: ["https://tiles.openfreemap.org/planet/v1/{z}/{x}/{y}.pbf"], maxzoom: 14 }) } }),
    );
    const style = {
      version: 8,
      glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
      sources: { openmaptiles: { type: "vector", url: index }, ne: { type: "raster", tiles: ["https://x/{z}/{x}/{y}.png"] } },
      layers: [],
    } as unknown as StyleSpecification;
    const out = await routeTilesThroughPage(style);
    expect(out.sources.openmaptiles).toEqual({ type: "vector", maxzoom: 14, tiles: [`${TILE_PROTOCOL}://https://tiles.openfreemap.org/planet/v1/{z}/{x}/{y}.pbf`] });
    expect(out.sources.ne).toBe(style.sources.ne);
    expect(out.glyphs).toBe(`${TILE_PROTOCOL}://https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf`);
  });

  it("an area saved before the styles moved to backup_planet still shows offline", async () => {
    vi.stubGlobal("fetch", offline());
    vi.stubGlobal(
      "caches",
      fakeCaches({
        "map-style": { "https://tiles.openfreemap.org/planet": JSON.stringify({ tiles: ["https://tiles.openfreemap.org/planet/v1/{z}/{x}/{y}.pbf"] }) },
        [SAVED_CACHE]: { [savedTileKey(14, 11736, 7598)]: "old-saved-tile" },
      }),
    );
    const style = { version: 8, sources: { openmaptiles: { type: "vector", url: "https://tiles.openfreemap.org/backup_planet" } }, layers: [] } as unknown as StyleSpecification;
    const out = await routeTilesThroughPage(style);
    const template = (out.sources.openmaptiles as { tiles: string[] }).tiles[0];
    const url = template.replace("{z}", "14").replace("{x}", "11736").replace("{y}", "7598");
    expect(text(await loadTile(url))).toBe("old-saved-tile");
  });

  it("leaves the source alone if the tile index can't be had", async () => {
    vi.stubGlobal("fetch", offline());
    vi.stubGlobal("caches", fakeCaches({}));
    const source = { type: "vector", url: "https://tiles.openfreemap.org/planet" };
    const out = await routeTilesThroughPage({ version: 8, sources: { openmaptiles: source }, layers: [] } as unknown as StyleSpecification);
    expect(out.sources.openmaptiles).toBe(source);
  });
});
