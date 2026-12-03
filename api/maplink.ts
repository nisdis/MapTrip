import { isGoogleHost, SHORT_LINK_HOSTS } from "./_lib/mapLink.js";

// Opens a short map link (maps.app.goo.gl/…) and says where it leads. The app
// can't do this itself: the browser won't show it the redirect. Only Google's
// own hosts are followed, so this can't be used to reach anything else.
const MAX_HOPS = 6;

export async function GET(request: Request): Promise<Response> {
  const fail = (message: string, status = 400) => Response.json({ message }, { status });
  let url: URL;
  try {
    url = new URL(new URL(request.url).searchParams.get("url") ?? "");
  } catch {
    return fail("That isn't a link");
  }
  if (url.protocol !== "https:" || !SHORT_LINK_HOSTS.includes(url.host)) return fail("Only Google Maps short links");

  try {
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000), headers: { "User-Agent": "Mozilla/5.0 (RecordMyTrip link reader)" } });
      const location = res.headers.get("location");
      if (res.status < 300 || res.status >= 400 || !location) break;
      const next = new URL(location, url);
      if (next.protocol !== "https:" || !isGoogleHost(next.host)) return fail("That link doesn't lead to a map", 422);
      url = next;
      if (!SHORT_LINK_HOSTS.includes(url.host)) break; // reached the map link itself
    }
  } catch (error) {
    console.error("Map link failed:", error);
    return fail("Couldn't open that link", 502);
  }
  if (SHORT_LINK_HOSTS.includes(url.host)) return fail("That link doesn't lead to a map", 422);
  // A short link always leads to the same place.
  return Response.json({ url: url.href }, { headers: { "Cache-Control": "public, max-age=86400, s-maxage=604800" } });
}
