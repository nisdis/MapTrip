import { LatLngTuple } from 'leaflet';
import { getCachedResults, cacheResults } from './cacheService';
import { nominatimGet } from './nominatimClient';

export interface SearchResult {
  id: number;
  name: string;
  displayName: string;
  location: LatLngTuple;
  type: string;
  importance: number;
  /** The place's map id ("node/123"), so its full details can be looked up. */
  osmId?: string;
  /** Straight-line distance from the point searched around (km), when there was one. */
  distanceKm?: number;
}

interface NominatimResponse {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
  type: string;
  importance: number;
  name?: string;
  osm_type?: string;
  osm_id?: number;
}

/**
 * Countries that search covers (ISO 3166-1 alpha-2). Directions use a worldwide
 * routing server, so this is the only list to extend to support a new country.
 */
export const SEARCH_COUNTRIES = ["in", "jp"] as const;

/**
 * Rings of priority around the point searched around (km): everything within
 * the first ring comes before the second, and so on. Past the last ring is
 * "further away".
 */
export const SEARCH_RINGS_KM = [5, 25, 100] as const;
/** At most this many results from inside the rings, and from further away. */
const MAX_NEARBY = 8;
const MAX_FAR = 3;

function distanceKm(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLng = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Which ring a distance falls in (0 = closest); past the last ring is SEARCH_RINGS_KM.length. */
export function ringOf(km: number): number {
  const i = SEARCH_RINGS_KM.findIndex((r) => km <= r);
  return i === -1 ? SEARCH_RINGS_KM.length : i;
}

/**
 * Orders results around `near`: closer rings first; within a ring, the better
 * match (Nominatim's importance) first. A few far-away results follow.
 */
export function rankAround(results: SearchResult[], near: [number, number]): SearchResult[] {
  const seen = new Set<number>();
  const withDistance = results
    .filter((r) => !seen.has(r.id) && seen.add(r.id))
    .map((r) => ({ ...r, distanceKm: distanceKm(near, [r.location[0], r.location[1]]) }));
  withDistance.sort((a, b) => ringOf(a.distanceKm) - ringOf(b.distanceKm) || b.importance - a.importance || a.distanceKm - b.distanceKm);
  const far = SEARCH_RINGS_KM[SEARCH_RINGS_KM.length - 1];
  const nearby = withDistance.filter((r) => r.distanceKm <= far).slice(0, MAX_NEARBY);
  const further = withDistance.filter((r) => r.distanceKm > far).slice(0, MAX_FAR);
  return [...nearby, ...further];
}

function toResults(data: NominatimResponse[]): SearchResult[] {
  return data.map((item) => ({
    id: item.place_id,
    name: item.name || item.display_name.split(',')[0],
    displayName: item.display_name,
    location: [parseFloat(item.lat), parseFloat(item.lon)] as LatLngTuple,
    type: item.type,
    importance: item.importance ?? 0,
    osmId: item.osm_type && item.osm_id && /^(node|way|relation)$/.test(item.osm_type) ? `${item.osm_type}/${item.osm_id}` : undefined,
  }));
}

/** A box reaching `km` from `near` in every direction, as Nominatim's viewbox. */
function viewbox([lat, lng]: [number, number], km: number): string {
  const dLat = km / 111.32;
  const dLng = km / (111.32 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  return [lng - dLng, lat + dLat, lng + dLng, lat - dLat].map((v) => v.toFixed(4)).join(",");
}

/**
 * Places matching `query`. With `near`, places in and around that point come
 * first, ring by ring (see SEARCH_RINGS_KM), then a few further away; without
 * it, anywhere in the supported countries. `onNearby` gets the nearby results
 * as soon as they're in, before the wider search finishes.
 */
export async function searchPlaces(
  query: string,
  near?: [number, number] | null,
  onNearby?: (results: SearchResult[]) => void,
): Promise<SearchResult[]> {
  // The country list is part of the cache key, so adding a country can't
  // surface stale results from before it was supported. Results are cached
  // as found and ranked afterwards, around the exact point.
  const area = near ? `@${near[0].toFixed(1)},${near[1].toFixed(1)}` : "";
  const cacheKey = `search2/${SEARCH_COUNTRIES.join("-")}/${encodeURIComponent(query)}${area}`;
  const cached = await getCachedResults(cacheKey);
  if (cached) return near ? rankAround(cached, near) : cached;

  try {
    // Shared, rate-limited client (search, directions fields and place lookups
    // all share Nominatim's one-request-per-second allowance).
    const base = `/search?countrycodes=${SEARCH_COUNTRIES.join(",")}&format=json&q=${encodeURIComponent(query)}`;
    let results: SearchResult[];
    if (near) {
      const box = viewbox(near, SEARCH_RINGS_KM[SEARCH_RINGS_KM.length - 1]);
      const nearby = toResults(await nominatimGet<NominatimResponse[]>(`${base}&limit=20&viewbox=${box}&bounded=1`));
      if (nearby.length) onNearby?.(rankAround(nearby, near));
      // Then anywhere (still leaning towards the area), for places further away.
      let anywhere: SearchResult[] = [];
      try {
        anywhere = toResults(await nominatimGet<NominatimResponse[]>(`${base}&limit=10&viewbox=${box}`));
      } catch (e) {
        if (!nearby.length) throw e; // nearby results are still worth showing
      }
      results = [...nearby, ...anywhere];
    } else {
      results = toResults(await nominatimGet<NominatimResponse[]>(`${base}&limit=5`));
    }

    await cacheResults(cacheKey, results);
    return near ? rankAround(results, near) : results;
  } catch (error) {
    console.error('Search failed:', error);

    // If offline and no cached results, return empty array
    if (!navigator.onLine) return [];

    throw error;
  }
}

/** "800 m", "4.2 km", "35 km" — how far a result is, for the list. */
export function distanceLabel(km: number): string {
  if (km < 1) return `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString("en")} km`;
}

/** True for the first result past the last ring, where "Further away" starts. */
export function startsFurtherAway(results: SearchResult[], i: number): boolean {
  const far = SEARCH_RINGS_KM[SEARCH_RINGS_KM.length - 1];
  const isFar = (r?: SearchResult) => r?.distanceKm !== undefined && r.distanceKm > far;
  return isFar(results[i]) && !isFar(results[i - 1]);
}
