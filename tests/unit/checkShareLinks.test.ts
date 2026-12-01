import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS script without types
import { checkShareLinks } from "../../scripts/check-share-links.mjs";

const page = (script: string) => `<html><head><script type="module" crossorigin src="${script}"></script></head></html>`;

function site(shareScript: string, missing: string[] = []) {
  return async (input: string) => {
    const path = new URL(input).pathname;
    if (path.startsWith("/assets/")) return new Response("js", { status: missing.includes(path) ? 404 : 200 });
    if (path === "/") return new Response(page("/assets/index-NEW.js"), { status: 200 });
    return new Response(page(shareScript), { status: 404, headers: { "X-Share-Source": "fs" } });
  };
}

describe("share link check", () => {
  it("passes when share pages use the site's script", async () => {
    expect(await checkShareLinks("https://x.test", site("/assets/index-NEW.js"))).toEqual([]);
  });

  it("flags share pages that point at an old script", async () => {
    const problems = await checkShareLinks("https://x.test", site("/assets/index-OLD.js"));
    expect(problems).toHaveLength(3);
    expect(problems[0]).toContain("index-OLD.js");
  });

  it("flags a missing app script", async () => {
    const problems = await checkShareLinks("https://x.test", site("/assets/index-NEW.js", ["/assets/index-NEW.js"]));
    expect(problems.join()).toContain("status 404");
  });
});
