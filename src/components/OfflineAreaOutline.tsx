import { MAX_AREA_KM, areaSizeKm } from "../services/offlineMaps";
import type { AreaFrame } from "./OfflineAreaFrame";

/** The frame drawn over the map: exactly what "Save" downloads. Red when it's too big. */
export function OfflineAreaOutline({ frame }: { frame: AreaFrame }) {
  const { widthKm, heightKm } = areaSizeKm(frame.bounds);
  const tooBig = widthKm > MAX_AREA_KM || heightKm > MAX_AREA_KM;
  const km = (n: number) => (n < 10 ? n.toFixed(1) : Math.round(n));
  return (
    <div
      aria-hidden
      data-testid="offline-area-frame"
      data-too-big={tooBig || undefined}
      className={`pointer-events-none fixed z-[45] rounded-lg border-[3px] border-dashed ${tooBig ? "border-red-600 bg-red-600/10" : "border-highway"}`}
      style={frame.rect}
    >
      <span
        className={`absolute bottom-1 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-bold text-white shadow ${tooBig ? "bg-red-600" : "bg-highway"}`}
      >
        {tooBig ? `Too big: zoom in (at most ${MAX_AREA_KM} km)` : `${km(widthKm)} × ${km(heightKm)} km`}
      </span>
    </div>
  );
}
