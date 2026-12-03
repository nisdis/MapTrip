import { parseMapLink, type MapLink } from "../../api/_lib/mapLink";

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
