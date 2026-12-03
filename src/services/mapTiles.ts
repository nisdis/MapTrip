import type { StyleSpecification } from "maplibre-gl";
import { SAVED_CACHE, TILE_RE, savedTileKey } from "../sw/tiles";

// Map tiles fetched by the page itself, not by the map's background worker.
// Inside the Android app the worker's requests may never reach the service
// worker, so saved areas stayed blank in airplane mode. Here every tile goes
// through the page: the network first, then a saved area, then maps seen lately.

/** Tile addresses in the style start with this, so the map hands them to us. */
export const TILE_PROTOCOL = "rmt-tile";
const PREFIX = `${TILE_PROTOCOL}://`;

/** Something kept on the phone under this exact address (any cache). */
async function stored(url: string): Promise<Response | undefined> {
  try {
    return await caches.match(url);
  } catch {
    return undefined;
  }
}

/** The network, or else the copy kept on the phone. */
export async function fetchOrStored(url: string, signal?: AbortSignal): Promise<Response> {
  try {
    const res = await fetch(url, { signal });
    if (res.ok) return res;
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  const copy = await stored(url);
  if (copy) return copy;
  throw new Error(`Not available offline: ${url}`);
}

/** One map tile or font file: online, else from a saved area, else from maps looked at lately. */
export async function loadTile(url: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const real = url.startsWith(PREFIX) ? url.slice(PREFIX.length) : url;
  try {
    const res = await fetch(real, { signal });
    if (res.status === 204) return new ArrayBuffer(0); // nothing on this tile (open sea)
    if (res.ok) return await res.arrayBuffer();
  } catch (error) {
    if (signal?.aborted) throw error;
  }
  const m = real.match(TILE_RE);
  let copy: Response | undefined;
  if (m) {
    try {
      copy = await (await caches.open(SAVED_CACHE)).match(savedTileKey(m[1], m[2], m[3]));
    } catch {
      copy = undefined;
    }
  }
  copy ??= await stored(real);
  if (!copy) throw new Error("Map tile not available offline");
  return await copy.arrayBuffer();
}

/**
 * The other tile sets carry the same map. Areas saved before the styles moved to
 * "backup_planet" kept only the "planet" index; its tiles are saved without the
 * set's name, so either index finds them.
 */
const SAME_MAP_INDEXES = ["https://tiles.openfreemap.org/planet", "https://tiles.openfreemap.org/backup_planet"];

async function readIndex(url: string, signal?: AbortSignal): Promise<unknown> {
  let first: unknown;
  for (const u of [url, ...SAME_MAP_INDEXES.filter((x) => x !== url)]) {
    try {
      return await (await fetchOrStored(u, signal)).json();
    } catch (error) {
      if (signal?.aborted) throw error;
      first ??= error;
      if (!SAME_MAP_INDEXES.includes(url)) break; // another map: no stand-in
    }
  }
  throw first;
}

/**
 * Points the style's tiles at TILE_PROTOCOL. The tile index (TileJSON) is read
 * here too, with the copy kept on the phone used when offline.
 */
export async function routeTilesThroughPage(style: StyleSpecification, signal?: AbortSignal): Promise<StyleSpecification> {
  const sources: StyleSpecification["sources"] = {};
  for (const [id, source] of Object.entries(style.sources)) {
    if (source.type !== "vector" || !source.url) {
      sources[id] = source;
      continue;
    }
    try {
      const index = (await readIndex(source.url, signal)) as Record<string, unknown> & { tiles?: string[] };
      if (!index.tiles?.length) throw new Error("No tiles in the map index");
      const { url: _url, ...rest } = source;
      void _url;
      sources[id] = {
        ...rest,
        ...(typeof index.minzoom === "number" ? { minzoom: index.minzoom } : {}),
        ...(typeof index.maxzoom === "number" ? { maxzoom: index.maxzoom } : {}),
        ...(Array.isArray(index.bounds) ? { bounds: index.bounds as [number, number, number, number] } : {}),
        tiles: index.tiles.map((t) => PREFIX + t),
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      sources[id] = source; // leave it to the map as before
    }
  }
  // Label fonts the same way (offline they come from what a saved area kept).
  const glyphs = style.glyphs && !style.glyphs.startsWith(PREFIX) ? PREFIX + style.glyphs : style.glyphs;
  return { ...style, sources, ...(glyphs ? { glyphs } : {}) };
}
