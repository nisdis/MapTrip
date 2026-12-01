// Checks that shared trip, live and place links on the live site load the app.
// A share page that points at an old script shows a blank screen, and nothing
// else catches that. Run after each production deploy (see .github/workflows).
//
//   node scripts/check-share-links.mjs https://map.recordmytrip.com

const SHARE_PATHS = [
  "/t/00000000-0000-0000-0000-000000000000",
  "/live/aaaaaaaaaaaaaaaaaaaaaa",
  "/p/pin/12.97,77.59",
];

const scriptOf = (html) => html.match(/<script[^>]+src="(\/assets\/[^"]+\.js)"/)?.[1] ?? null;

/**
 * Returns a list of problems (empty when all is well).
 * Unknown trips give a 404, but must still be the full app page.
 */
export async function checkShareLinks(origin, fetchFn = fetch) {
  const bust = `check=${Date.now()}`;
  const problems = [];
  const get = async (path) => {
    const res = await fetchFn(`${origin}${path}${path.includes("?") ? "&" : "?"}${bust}`, { redirect: "follow" });
    return { status: res.status, text: await res.text(), source: res.headers.get("x-share-source") };
  };

  const home = await get("/");
  const homeScript = scriptOf(home.text);
  if (home.status !== 200 || !homeScript) return [`Home page: status ${home.status}, script ${homeScript ?? "missing"}`];

  const js = await fetchFn(`${origin}${homeScript}`);
  if (js.status !== 200) problems.push(`App script ${homeScript}: status ${js.status}`);

  for (const path of SHARE_PATHS) {
    const page = await get(path);
    const script = scriptOf(page.text);
    if (page.status !== 200 && page.status !== 404) problems.push(`${path}: status ${page.status}`);
    else if (!script) problems.push(`${path}: no app script on the page (source ${page.source})`);
    else if (script !== homeScript) problems.push(`${path}: uses ${script}, site uses ${homeScript} (source ${page.source})`);
  }
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const origin = (process.argv[2] ?? "https://map.recordmytrip.com").replace(/\/$/, "");
  // The new version can take a moment to reach every edge: retry a few times.
  let problems = [];
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      problems = await checkShareLinks(origin);
    } catch (e) {
      problems = [`Request failed: ${e.message}`];
    }
    if (!problems.length) break;
    console.log(`Attempt ${attempt}: ${problems.join("; ")}`);
    if (attempt < 5) await new Promise((r) => setTimeout(r, 30_000));
  }
  if (problems.length) {
    console.error(`Share links are broken on ${origin}:\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`Share links load the app on ${origin}.`);
}
