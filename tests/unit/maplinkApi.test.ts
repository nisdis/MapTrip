import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "../../api/maplink";

const ask = (url: string) => GET(new Request(`http://localhost/api/maplink?url=${encodeURIComponent(url)}`));
const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });

afterEach(() => vi.unstubAllGlobals());

describe("short map link reader", () => {
  it("follows Google's redirects to the map link", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(redirect("https://maps.app.goo.gl/next"))
      .mockResolvedValueOnce(redirect("https://www.google.com/maps/place/X/@1,2,3z"));
    vi.stubGlobal("fetch", fetch);
    const res = await ask("https://maps.app.goo.gl/abc");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: "https://www.google.com/maps/place/X/@1,2,3z" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("only opens Google short links", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect((await ask("https://example.com/abc")).status).toBe(400);
    expect((await ask("http://maps.app.goo.gl/abc")).status).toBe(400);
    expect((await ask("not a link")).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("won't follow a redirect away from Google", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(redirect("http://169.254.169.254/latest")));
    expect((await ask("https://maps.app.goo.gl/abc")).status).toBe(422);
  });
});
