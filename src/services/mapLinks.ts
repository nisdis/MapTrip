import { parseMapLink, type MapLink } from "../../api/_lib/mapLink";
import { searchPlaces, SEARCH_COUNTRIES, type SearchResult } from "./searchService";

export type ResolvedMapLink = Exclude<MapLink, { kind: "short" }>;

/** Whether some pasted text is a map link or coordinates (not an ordinary search). */
export function isMapLink(text: string): boolean {
  return parseMapLink(text) !== null;
}

/**
 * The place a pasted map link points to. Short links (maps.app.goo.gl/…) are
 * opened by our server, which needs a connection. Null if the link has no place.
 */
export async function resolveMapLink(text: string, signal?: AbortSignal): Promise<ResolvedMapLink | null> {
  const link = parseMapLink(text);
  if (!link || link.kind !== "short") return link;
  const res = await fetch(`/api/maplink?url=${encodeURIComponent(link.url)}`, { signal });
  if (!res.ok) throw new Error(`Map link failed: ${res.status}`);
  const { url } = (await res.json()) as { url: string };
  const target = parseMapLink(url);
  return target && target.kind !== "short" ? target : null;
}

/** "Toit, 298, 100 Feet Rd, Indiranagar, Bengaluru, Karnataka 560038" → searches to try, best first. */
export function linkSearches(query: string): string[] {
  const parts = query.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return [query.trim()];
  const [name, ...address] = parts;
  // Street numbers, postcodes and plus codes confuse the place search. No
  // "just the area" try: a pin in the middle of a town would look exact.
  const area = address
    .map((p) => p.replace(/\b\d{5,6}\b/g, "").replace(/\b[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}\b/gi, "").trim())
    .filter((p) => p && !/^[\d\s/-]+$/.test(p) && !/^(no\.?|#)\s*\d/i.test(p));
  const tries = [query.trim(), [name, ...area.slice(-3)].join(", "), `${name}, ${area.slice(-2).join(", ")}`, area.join(", ")];
  return [...new Set(tries.map((t) => t.replace(/,\s*$/, "").trim()).filter((t) => t && t !== name))];
}

interface PhotonFeature {
  geometry: { coordinates: [number, number] };
  properties: { name?: string; street?: string; housenumber?: string; city?: string; state?: string; countrycode?: string; osm_type?: string; osm_id?: number; osm_value?: string };
}

/**
 * A second place search (Photon, also OpenStreetMap data). It copes better with
 * Google's way of writing addresses and with misspelt names.
 */
async function photonSearch(query: string, near: [number, number] | null | undefined, signal?: AbortSignal): Promise<SearchResult | null> {
  const bias = near ? `&lat=${near[0].toFixed(4)}&lon=${near[1].toFixed(4)}` : "";
  const res = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=5&lang=en${bias}`, { signal });
  if (!res.ok) throw new Error(`Photon search failed: ${res.status}`);
  const { features } = (await res.json()) as { features: PhotonFeature[] };
  const countries = SEARCH_COUNTRIES.map((c) => c.toUpperCase());
  const hit = features.find((f) => !f.properties.countrycode || countries.includes(f.properties.countrycode.toUpperCase()));
  if (!hit) return null;
  const p = hit.properties;
  const [lng, lat] = hit.geometry.coordinates;
  const name = p.name ?? [p.housenumber, p.street].filter(Boolean).join(" ");
  const kind = { N: "node", W: "way", R: "relation" }[p.osm_type ?? ""];
  return {
    id: -1,
    name: name || query.split(",")[0],
    displayName: [name, p.street !== name ? p.street : undefined, p.city, p.state].filter(Boolean).join(", "),
    location: [lat, lng],
    type: p.osm_value ?? "pin",
    importance: 0,
    osmId: kind && p.osm_id ? `${kind}/${p.osm_id}` : undefined,
  };
}

/** A spot from a link with coordinates, as a search result. */
function pinResult(link: Extract<ResolvedMapLink, { kind: "point" }>): SearchResult {
  const coords = `${link.lat.toFixed(5)}, ${link.lng.toFixed(5)}`;
  return {
    id: -1,
    name: link.name ?? "Dropped pin",
    displayName: link.name ? `${link.name}, ${coords}` : coords,
    location: [link.lat, link.lng],
    type: "pin",
    importance: 0,
  };
}

/**
 * Finds the place a link names ("Toit, 298, 100 Feet Rd, Bengaluru…"): by the
 * whole address, then by name and area, then the street; first in Nominatim,
 * then in Photon. Null if neither finds it.
 */
export async function findLinkPlace(address: string, near?: [number, number] | null, signal?: AbortSignal): Promise<SearchResult | null> {
  const name = address.split(",")[0].trim();
  const tries = linkSearches(address);
  const named = (best: SearchResult, i: number) =>
    // Found only its street: still a pin, with the place's own name.
    i < 2 || best.name.toLowerCase() === name.toLowerCase() ? best : { ...best, id: -1, osmId: undefined, name, displayName: address, type: "pin" };
  for (const [i, q] of tries.entries()) {
    if (signal?.aborted) return null;
    try {
      const [best] = await searchPlaces(q, i === 0 ? near : null);
      if (best) return named(best, i);
    } catch (error) {
      console.error("Link place search failed:", error);
    }
  }
  for (const [i, q] of tries.slice(0, 2).entries()) {
    if (signal?.aborted) return null;
    const best = await photonSearch(q, near, signal);
    if (best) return named(best, i);
  }
  return null;
}

/**
 * The spot a pasted map link points to, ready to show as a pin. Links that only
 * name a place (Google's share links usually do) are looked up by their
 * address, which `onAddress` gets first so it can be shown. Null if the link
 * has no place, or it couldn't be found.
 */
export async function placeFromLink(
  text: string,
  near?: [number, number] | null,
  signal?: AbortSignal,
  onAddress?: (address: string) => void,
): Promise<SearchResult | null> {
  const link = await resolveMapLink(text, signal);
  if (!link || signal?.aborted) return null;
  if (link.kind === "point") return pinResult(link);
  onAddress?.(link.query);
  return findLinkPlace(link.query, near, signal);
}
