import { useEffect } from "react";
import L from "leaflet";
import { useMap } from "react-leaflet";
import { TILE_RE } from "../sw/tiles";
import { listAreas } from "../services/offlineMaps";

/** Browsed tiles are kept this long by the service worker ("map-tiles"). */
const BROWSED_CACHE = "map-tiles";
/** From this zoom the map shows streets: the browsed tiles worth showing as "works offline". */
const STREET_ZOOM = 13;

function tileBounds(z: number, x: number, y: number): L.LatLngBoundsExpression {
  const n = 2 ** z;
  const lat = (t: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * t) / n))) * 180) / Math.PI;
  return [
    [lat(y + 1), (x / n) * 360 - 180],
    [lat(y), ((x + 1) / n) * 360 - 180],
  ];
}

/** Street-level tiles looked at recently ("z/x/y"), leaving out those inside a bigger one already listed. */
async function browsedStreetTiles(): Promise<[number, number, number][]> {
  if (!("caches" in window)) return [];
  const keys = await (await caches.open(BROWSED_CACHE)).keys();
  const tiles = keys
    .map((k) => TILE_RE.exec(k.url))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => [Number(m[1]), Number(m[2]), Number(m[3])] as [number, number, number])
    .filter(([z]) => z >= STREET_ZOOM);
  const have = new Set(tiles.map((t) => t.join("/")));
  return tiles.filter(([z, x, y]) => {
    for (let pz = z - 1, px = x >> 1, py = y >> 1; pz >= STREET_ZOOM; pz--, px >>= 1, py >>= 1) {
      if (have.has(`${pz}/${px}/${py}`)) return false;
    }
    return true;
  });
}

/**
 * While Offline maps is open: what this phone already has. Saved areas in green
 * (kept until removed); maps looked at recently in grey (up to a week, fewer if many).
 */
export function OfflineCoverageLayer({ version }: { version: number }) {
  const map = useMap();
  useEffect(() => {
    let gone = false;
    const group = L.layerGroup().addTo(map);
    const renderer = L.canvas({ padding: 0.5 });
    void (async () => {
      const [browsed, areas] = await Promise.all([browsedStreetTiles().catch(() => []), listAreas().catch(() => [])]);
      if (gone) return;
      for (const [z, x, y] of browsed) {
        L.rectangle(tileBounds(z, x, y), { renderer, stroke: false, fillColor: "#6b7280", fillOpacity: 0.3, interactive: false }).addTo(group);
      }
      for (const a of areas) {
        L.rectangle(
          [
            [a.bounds.south, a.bounds.west],
            [a.bounds.north, a.bounds.east],
          ],
          { renderer, color: "#0E6B4F", weight: 2, fillColor: "#0E6B4F", fillOpacity: 0.18, interactive: false, className: "offline-saved-area" },
        )
          .bindTooltip(a.name, { permanent: true, direction: "center", className: "offline-area-label" })
          .addTo(group);
      }
    })();
    return () => {
      gone = true;
      group.remove();
    };
  }, [map, version]);
  return null;
}
