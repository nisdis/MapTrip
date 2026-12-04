import { describe, expect, it } from "vitest";
import { isGoogleHost, parseMapLink, s2CellCenter } from "../../api/_lib/mapLink";

const pt = (lat: number, lng: number, name?: string) => (name ? { kind: "point", lat, lng, name } : { kind: "point", lat, lng });

describe("map links", () => {
  it("plain coordinates", () => {
    expect(parseMapLink("12.9716, 77.5946")).toEqual(pt(12.9716, 77.5946));
    expect(parseMapLink("-33.8568,151.2153")).toEqual(pt(-33.8568, 151.2153));
    expect(parseMapLink(`12°58'17.8"N 77°35'40.6"E`)).toMatchObject({ kind: "point", lat: expect.closeTo(12.9716, 3), lng: expect.closeTo(77.5946, 3) });
    expect(parseMapLink("95, 10")).toBeNull();
  });

  it("ordinary searches aren't links", () => {
    expect(parseMapLink("coffee near me")).toBeNull();
    expect(parseMapLink("MG Road 12")).toBeNull();
    expect(parseMapLink("https://example.com/maps/place/x")).toBeNull();
  });

  it("Google place links use the place's pin, not the map view", () => {
    const url =
      "https://www.google.com/maps/place/Cubbon+Park/@12.9763,77.5900,17z/data=!3m1!4b1!4m6!3m5!1s0x3bae1671:0x1!8m2!3d12.9763472!4d77.5929284!16zL20vMDdn";
    expect(parseMapLink(url)).toEqual(pt(12.9763472, 77.5929284, "Cubbon Park"));
  });

  it("Google links with q, query, ll, @ or search paths", () => {
    expect(parseMapLink("https://maps.google.com/maps?q=12.97%2C77.59&z=17&hl=en")).toEqual(pt(12.97, 77.59));
    expect(parseMapLink("https://www.google.com/maps/search/?api=1&query=28.6129,77.2295")).toEqual(pt(28.6129, 77.2295));
    expect(parseMapLink("https://www.google.com/maps/search/12.97,+77.59?entry=tts")).toEqual(pt(12.97, 77.59));
    expect(parseMapLink("https://www.google.com/maps/@35.6586,139.7454,15z")).toEqual(pt(35.6586, 139.7454));
    expect(parseMapLink("https://www.google.co.in/maps/place/12.97,77.59")).toEqual(pt(12.97, 77.59));
    expect(parseMapLink("https://www.google.com/maps/dir/?api=1&destination=19.076,72.8777")).toEqual(pt(19.076, 72.8777));
  });

  it("a Google link with only a name or address is searched", () => {
    expect(parseMapLink("https://maps.google.com/?q=Lalbagh+Botanical+Garden,+Bengaluru&ftid=0x3bae15:0x1")).toEqual({
      kind: "query",
      query: "Lalbagh Botanical Garden, Bengaluru",
    });
    expect(parseMapLink("https://www.google.com/maps/place/Lalbagh/data=!4m2!3m1!1s0x3bae15:0x1")).toEqual({ kind: "query", query: "Lalbagh" });
  });

  it("the consent page leads to the real link", () => {
    const real = "https://www.google.com/maps/place/X/@1.5,2.5,10z";
    expect(parseMapLink(`https://consent.google.com/ml?continue=${encodeURIComponent(real)}&gl=IN`)).toEqual(pt(1.5, 2.5, "X"));
  });

  it("short links need opening; shared text around the link is fine", () => {
    expect(parseMapLink("https://maps.app.goo.gl/AbCd123")).toEqual({ kind: "short", url: "https://maps.app.goo.gl/AbCd123" });
    expect(parseMapLink("Cubbon Park\nKasturba Road, Bengaluru\nhttps://maps.app.goo.gl/AbCd123.")).toEqual({
      kind: "short",
      url: "https://maps.app.goo.gl/AbCd123",
    });
    expect(parseMapLink("https://goo.gl/maps/xyz")).toEqual({ kind: "short", url: "https://goo.gl/maps/xyz" });
  });

  it("geo: links", () => {
    expect(parseMapLink("geo:12.97,77.59")).toEqual(pt(12.97, 77.59));
    expect(parseMapLink("geo:12.97,77.59?z=15")).toEqual(pt(12.97, 77.59));
    expect(parseMapLink("geo:0,0?q=12.97,77.59(Cubbon%20Park)")).toEqual(pt(12.97, 77.59, "Cubbon Park"));
    expect(parseMapLink("geo:0,0?q=Lalbagh+Bengaluru")).toEqual({ kind: "query", query: "Lalbagh Bengaluru" });
  });

  it("Apple Maps and OpenStreetMap", () => {
    expect(parseMapLink("https://maps.apple.com/?ll=12.97,77.59&q=Cubbon%20Park")).toEqual(pt(12.97, 77.59, "Cubbon Park"));
    expect(parseMapLink("https://maps.apple.com/?address=MG%20Road,%20Bengaluru")).toEqual({ kind: "query", query: "MG Road, Bengaluru" });
    expect(parseMapLink("https://www.openstreetmap.org/?mlat=12.97&mlon=77.59#map=16/12.97/77.59")).toEqual(pt(12.97, 77.59));
    expect(parseMapLink("https://www.openstreetmap.org/#map=16/35.6586/139.7454")).toEqual(pt(35.6586, 139.7454));
  });

  it("only Google's own hosts are followed", () => {
    expect(["www.google.com", "maps.google.co.in", "consent.google.com", "maps.app.goo.gl"].every(isGoogleHost)).toBe(true);
    expect(["evil.com", "google.com.evil.com", "localhost", "169.254.169.254"].some(isGoogleHost)).toBe(false);
  });
});

describe("Google place ids", () => {
  it("reads the exact spot from a share link with only a name and place id", () => {
    const link = parseMapLink(
      "https://www.google.com/maps/place/Karmelaram,+Railway+Station+road,+Carmelaram,+Janatha+Colony,+Chikkabellandur,+Bengaluru,+Karnataka+560035/data=!4m2!3m1!1s0x3bae12e72861a44f:0xe62cfc4cfeb2516d?utm_source=mstt_1&entry=gps&g_st=ac",
    );
    expect(link).toMatchObject({ kind: "point", name: "Karmelaram" });
    // Carmelaram railway station is at 12.90734, 77.70574.
    expect((link as { lat: number }).lat).toBeCloseTo(12.90736, 4);
    expect((link as { lng: number }).lng).toBeCloseTo(77.70579, 4);
  });

  it("reads ?ftid= the same way", () => {
    const link = parseMapLink("https://maps.google.com/maps?q=Cubbon+Park,+Bengaluru&ftid=0x3bae1670c9b44e6d:0xf8dfc3e8517e4fe0");
    expect(link).toMatchObject({ kind: "point", name: "Cubbon Park" });
    expect((link as { lat: number }).lat).toBeCloseTo(12.97337, 4);
  });

  it("ignores ids that aren't map cells", () => {
    expect(s2CellCenter("0xffffffffffffffff")).toBeNull();
    expect(s2CellCenter("hello")).toBeNull();
  });
});
