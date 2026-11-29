import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "../../api/share";

// Share links must load the site's current app page: a copy bundled with the
// function can be from an older build whose script no longer exists (blank page).
describe("share pages", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("use the site's current app page, not the bundled copy", async () => {
    const current = `<!doctype html><html><head><title>x</title><script type="module" src="/assets/index-CURRENT.js"></script></head><body><div id="root"></div></body></html>`;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const u = String(input instanceof Request ? input.url : input);
      if (u === "https://map.example.com/index.html") return new Response(current, { status: 200 });
      return new Response("", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    for (const path of ["/live/abcdefghijklmnopqrstuv", "/t/00000000-0000-0000-0000-000000000000", "/p/pin/12.97,77.59"]) {
      const res = await GET(new Request(`https://map.example.com${path}`));
      expect(res.headers.get("X-Share-Source")).toBe("fetch");
      expect(await res.text()).toContain("/assets/index-CURRENT.js");
    }
  });
});
