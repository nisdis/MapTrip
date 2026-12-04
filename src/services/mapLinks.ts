import { parseMapLink, type MapLink } from "../../api/_lib/mapLink";
import { searchPlaces, type SearchResult } from "./searchService";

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

/**
 * The spot a pasted map link points to, ready to show as a pin. Links that only
 * name a place (Google's share links usually do) are looked up by name, then by
 * address. Null if the link has no place, or it couldn't be found.
 */
export async function placeFromLink(text: string, near?: [number, number] | null, signal?: AbortSignal): Promise<SearchResult | null> {
  const link = await resolveMapLink(text, signal);
  if (!link) return null;
  if (link.kind === "point") {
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
  const name = link.query.split(",")[0].trim();
  const tries = linkSearches(link.query);
  for (const [i, q] of tries.entries()) {
    if (signal?.aborted) return null;
    const [best] = await searchPlaces(q, i === 0 ? near : null);
    if (!best) continue;
    // Found the place itself, or only its street or area: still a pin with its name.
    const isPlace = best.name.toLowerCase() === name.toLowerCase() || i < 2;
    return isPlace ? best : { ...best, id: -1, osmId: undefined, name, displayName: link.query, type: "pin" };
  }
  return null;
}
