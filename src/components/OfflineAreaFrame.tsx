import { useEffect } from "react";
import { useMap } from "react-leaflet";
import type { Bounds } from "../services/placeService";

/** Space between the frame and the screen edge / the panel. */
const INSET = 16;

export interface AreaFrame {
  /** what will be saved */
  bounds: Bounds;
  /** where the frame is on screen (px, from the top-left of the window) */
  rect: { top: number; left: number; width: number; height: number };
}

/**
 * While choosing an area to save offline: the part of the map above the panel
 * is what gets saved. Reports it (and where to draw its frame) as the map moves.
 */
export function OfflineAreaFrame({ onChange }: { onChange: (f: AreaFrame) => void }) {
  const map = useMap();
  useEffect(() => {
    const sheet = document.querySelector("[data-bottom-sheet]");
    const update = () => {
      const size = map.getSize();
      const box = map.getContainer().getBoundingClientRect();
      const sheetTop = sheet ? sheet.getBoundingClientRect().top - box.top : size.y;
      // Below the title bar, so its buttons aren't over the frame.
      const bar = document.querySelector("[data-map-top-bar] > div");
      const top = (bar ? bar.getBoundingClientRect().bottom - box.top : 0) + INSET / 2;
      // A panel pulled up high would leave no frame: keep at least a strip of map.
      const bottom = Math.max(top + 80, Math.min(size.y, sheetTop) - INSET);
      const nw = map.containerPointToLatLng([INSET, top]);
      const se = map.containerPointToLatLng([size.x - INSET, bottom]);
      onChange({
        bounds: { north: nw.lat, west: nw.lng, south: se.lat, east: se.lng },
        rect: { top: box.top + top, left: box.left + INSET, width: size.x - 2 * INSET, height: bottom - top },
      });
    };
    update();
    map.on("moveend zoomend resize", update);
    const watch = sheet ? new ResizeObserver(update) : null;
    if (sheet) watch?.observe(sheet);
    return () => {
      map.off("moveend zoomend resize", update);
      watch?.disconnect();
    };
  }, [map, onChange]);
  return null;
}
