// Reads a place out of a pasted map link (Google Maps, Apple Maps,
// OpenStreetMap, geo: links) or plain coordinates. Shared by the app and the
// server, so keep it free of Node imports.

export type MapLink =
  /** A spot on the map, with the place's name when the link has one. */
  | { kind: "point"; lat: number; lng: number; name?: string }
  /** A short link (maps.app.goo.gl/…) that has to be opened to see where it goes. */
  | { kind: "short"; url: string }
  /** Only a place name or address: search for it. */
  | { kind: "query"; query: string };

/** Short-link hosts the server may open on the app's behalf. */
export const SHORT_LINK_HOSTS = ["maps.app.goo.gl", "goo.gl", "g.co"];

/** Hosts a short link may lead to (each step of the way). */
export function isGoogleHost(host: string): boolean {
  return /^(www\.|maps\.|consent\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(host) || SHORT_LINK_HOSTS.includes(host);
}

function isShortLink(url: URL): boolean {
  if (url.host === "maps.app.goo.gl") return url.pathname.length > 1;
  if (url.host === "goo.gl") return url.pathname.startsWith("/maps/");
  if (url.host === "g.co") return url.pathname.startsWith("/kgs/");
  return false;
}

const NUM = String.raw`[-+]?\d{1,3}(?:\.\d+)?`;
const PAIR_RE = new RegExp(String.raw`^\s*(${NUM})\s*,\s*(${NUM})\s*$`);

function valid(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
}

function point(lat: number, lng: number, name?: string): MapLink | null {
  if (!valid(lat, lng)) return null;
  const clean = name?.trim();
  return clean ? { kind: "point", lat, lng, name: clean } : { kind: "point", lat, lng };
}

/** "12.97, 77.59" → [12.97, 77.59] */
function pair(text: string): [number, number] | null {
  const m = PAIR_RE.exec(text.replace(/\+/g, " "));
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return valid(lat, lng) ? [lat, lng] : null;
}

/** 12°58'15.0"N 77°35'40.2"E → [12.9708, 77.5945] */
function dms(text: string): [number, number] | null {
  const part = String.raw`(\d{1,3})°\s*(?:(\d{1,2})['′]\s*)?(?:(\d{1,2}(?:\.\d+)?)["″]\s*)?([NSEW])`;
  const m = new RegExp(String.raw`^\s*${part}[\s,+]*${part}\s*$`, "i").exec(text.replace(/\+/g, " "));
  if (!m) return null;
  const read = (d: string, mi?: string, s?: string, h?: string) => {
    const v = Number(d) + Number(mi ?? 0) / 60 + Number(s ?? 0) / 3600;
    return /[SW]/i.test(h ?? "") ? -v : v;
  };
  const a = { v: read(m[1], m[2], m[3], m[4]), ns: /[NS]/i.test(m[4]) };
  const b = { v: read(m[5], m[6], m[7], m[8]), ns: /[NS]/i.test(m[8]) };
  if (a.ns === b.ns) return null;
  const [lat, lng] = a.ns ? [a.v, b.v] : [b.v, a.v];
  return valid(lat, lng) ? [lat, lng] : null;
}

function coords(text: string): [number, number] | null {
  return pair(text) ?? dms(text);
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s.replace(/\+/g, " ");
  }
}

/** A geo: link (what Android apps and WhatsApp send). */
function fromGeo(text: string): MapLink | null {
  const m = /^geo:([^?;]*)(?:;[^?]*)?(?:\?(.*))?$/i.exec(text.trim());
  if (!m) return null;
  const q = new URLSearchParams(m[2] ?? "").get("q");
  if (q) {
    // q=12.97,77.59(Cubbon Park) or q=Cubbon Park, Bengaluru
    const label = /^([^(]*)\((.*)\)\s*$/.exec(q);
    const at = coords(label ? label[1] : q);
    if (at) return point(at[0], at[1], label?.[2]);
    if (q.trim()) return { kind: "query", query: q.trim() };
  }
  const at = coords(decode(m[1]));
  return at ? point(at[0], at[1]) : null;
}

// Google's place ids ("0x3bae12e72861a44f:0xe62c…", in ?ftid= or in the link's
// data as !1s0x…) start with the place's S2 map cell, which gives its exact
// spot. Share links usually carry only this and the name, no coordinates.
const POS_TO_IJ = [
  [0, 1, 3, 2],
  [0, 2, 3, 1],
  [3, 2, 0, 1],
  [3, 1, 0, 2],
];
const POS_TO_ORIENTATION = [1, 0, 0, 3];

/** The middle of an S2 cell, as [lat, lng]; null if it isn't a cell. */
export function s2CellCenter(hex: string): [number, number] | null {
  if (!/^0x[0-9a-f]{16}$/i.test(hex)) return null;
  const id = BigInt(hex);
  const face = Number(id >> BigInt(61));
  if (face > 5 || id === BigInt(0)) return null;
  const lsb = id & -id;
  const lsbIndex = lsb.toString(2).length - 1;
  if (lsbIndex % 2 !== 0) return null;
  const level = 30 - lsbIndex / 2;
  let orientation = face & 1;
  let i = 0;
  let j = 0;
  for (let k = 0; k < level; k++) {
    const pos = Number((id >> BigInt(61 - 2 * (k + 1))) & BigInt(3));
    const ij = POS_TO_IJ[orientation][pos];
    i = i * 2 + (ij >> 1);
    j = j * 2 + (ij & 1);
    orientation ^= POS_TO_ORIENTATION[pos];
  }
  const size = 2 ** (30 - level);
  const toUV = (n: number) => {
    const st = (n * size + size / 2) / 2 ** 30;
    return st >= 0.5 ? (4 * st * st - 1) / 3 : (1 - 4 * (1 - st) ** 2) / 3;
  };
  const u = toUV(i);
  const v = toUV(j);
  const [x, y, z] = [
    [1, u, v],
    [-u, 1, v],
    [-u, -v, 1],
    [-1, -v, -u],
    [v, -1, -u],
    [v, u, -1],
  ][face];
  const rad = 180 / Math.PI;
  return [Math.atan2(z, Math.hypot(x, y)) * rad, Math.atan2(y, x) * rad];
}

/** Where a Google place id says the place is. */
function googlePlaceId(url: URL, href: string): [number, number] | null {
  const id = url.searchParams.get("ftid") ?? /!1s(0x[0-9a-f]{16}):0x[0-9a-f]+/i.exec(href)?.[1] ?? null;
  const at = id ? s2CellCenter(id.split(":")[0]) : null;
  return at && valid(at[0], at[1]) ? at : null;
}

/** The last !3d<lat>!4d<lng> in a Google Maps link: the place's own pin. */
function googlePin(href: string): [number, number] | null {
  const all = [...href.matchAll(new RegExp(String.raw`!3d(${NUM})!4d(${NUM})`, "g"))];
  const last = all[all.length - 1];
  return last ? [Number(last[1]), Number(last[2])] : null;
}

function fromGoogle(url: URL): MapLink | null {
  // Consent page: the real link is in ?continue=.
  const next = url.searchParams.get("continue");
  if (url.host.startsWith("consent.") && next) return parseMapLink(next);

  const path = decode(url.pathname);
  const place = /\/maps\/place\/([^/]+)/.exec(url.pathname);
  let name = place ? decode(place[1]) : undefined;
  if (name && coords(name)) {
    const at = coords(name)!;
    return point(at[0], at[1]);
  }

  const pin = googlePin(decode(url.href));
  if (pin) return point(pin[0], pin[1], name);

  const placeId = googlePlaceId(url, decode(url.href));
  const q = url.searchParams.get("q") ?? url.searchParams.get("query");
  if (placeId) {
    // "Karmelaram, Railway Station road, …": the name is the first part.
    const label = name ?? (q && !coords(q) ? q : undefined);
    return point(placeId[0], placeId[1], label?.split(",")[0]);
  }

  for (const key of ["q", "query", "ll", "destination", "daddr", "center", "sll"]) {
    const v = url.searchParams.get(key);
    if (!v) continue;
    const at = coords(v.replace(/^loc:/, ""));
    if (at) return point(at[0], at[1], name);
    if (["q", "query", "destination", "daddr"].includes(key) && !name) name = v;
  }

  const search = /\/maps\/(?:search|dir)\/(?:.*\/)?([^/@]+)\/?/.exec(path);
  if (search) {
    const at = coords(search[1]);
    if (at) return point(at[0], at[1]);
    if (!name) name = search[1];
  }

  const view = new RegExp(String.raw`@(${NUM}),(${NUM})`).exec(path);
  if (view) return point(Number(view[1]), Number(view[2]), name);

  return name?.trim() ? { kind: "query", query: name.trim() } : null;
}

function fromApple(url: URL): MapLink | null {
  const name = url.searchParams.get("q") ?? url.searchParams.get("name") ?? undefined;
  for (const key of ["coordinate", "ll", "daddr", "sll", "q"]) {
    const at = coords(url.searchParams.get(key) ?? "");
    if (at) return point(at[0], at[1], key === "q" ? undefined : name);
  }
  const address = url.searchParams.get("address") ?? url.searchParams.get("daddr") ?? name;
  return address?.trim() ? { kind: "query", query: address.trim() } : null;
}

function fromOsm(url: URL): MapLink | null {
  const mlat = Number(url.searchParams.get("mlat"));
  const mlon = Number(url.searchParams.get("mlon"));
  if (url.searchParams.has("mlat") && valid(mlat, mlon)) return point(mlat, mlon);
  const m = new RegExp(String.raw`map=\d+(?:\.\d+)?/(${NUM})/(${NUM})`).exec(url.hash);
  if (m) return point(Number(m[1]), Number(m[2]));
  const q = url.searchParams.get("query");
  if (q) {
    const at = coords(q);
    return at ? point(at[0], at[1]) : { kind: "query", query: q };
  }
  return null;
}

/** The first link in some shared text ("Cubbon Park\nhttps://maps.app.goo.gl/…"). */
function firstLink(text: string): string | null {
  const m = /(?:https?:\/\/|geo:)[^\s<>"']+/i.exec(text);
  if (!m) return null;
  // Drop sentence punctuation after the link (and a closing bracket it didn't open).
  const link = m[0].replace(/[.,;!?]+$/, "");
  return link.endsWith(")") && !link.includes("(") ? link.slice(0, -1) : link;
}

/**
 * Reads a place from a pasted map link or coordinates. Returns null for
 * anything else (an ordinary search like "coffee"), so it can be searched as
 * usual.
 */
export function parseMapLink(text: string): MapLink | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const at = coords(trimmed);
  if (at) return point(at[0], at[1]);

  const link = firstLink(trimmed);
  if (!link) return null;
  if (/^geo:/i.test(link)) return fromGeo(link);

  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const host = url.host.toLowerCase();
  if (isShortLink(url)) return { kind: "short", url: url.href };
  if (/(^|\.)google\.[a-z.]+$/.test(host) && (url.pathname.startsWith("/maps") || host.startsWith("maps.") || host.startsWith("consent."))) {
    return fromGoogle(url);
  }
  if (host === "maps.apple.com" || host === "maps.apple") return fromApple(url);
  if (/(^|\.)openstreetmap\.org$/.test(host) || host === "osm.org") return fromOsm(url);
  return null;
}
