import { useEffect, useState } from "react";
import { MapPinOff } from "lucide-react";
import type { GpsState, LocationData } from "../hooks/useLocationTracking";
import { gpsLevel, type GpsLevel } from "../utils/gpsLevel";

const LABEL: Record<GpsLevel, string> = {
  off: "Location is off",
  denied: "Location isn't allowed",
  searching: "Searching for GPS",
  weak: "GPS weak",
  fair: "GPS fair",
  strong: "GPS strong",
};

const BARS: Record<GpsLevel, number> = { off: 0, denied: 0, searching: 0, weak: 1, fair: 2, strong: 3 };
const COLOR: Record<GpsLevel, string> = {
  off: "text-red-600",
  denied: "text-red-600",
  searching: "text-gray-500",
  weak: "text-red-600",
  fair: "text-amber-600",
  strong: "text-green-600",
};

interface GpsBadgeProps {
  gps: GpsState;
  locationData: LocationData | null;
  /** tapped while there's no GPS: try again */
  onRetry: () => void;
}

/** Top-right GPS strength: bars like a phone's signal icon. Tap for details. */
export default function GpsBadge({ gps, locationData, onRetry }: GpsBadgeProps) {
  // When the last reading arrived here (the phone's own clock can be off).
  const [gotAt, setGotAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (locationData) setGotAt(Date.now());
  }, [locationData]);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (!open) return;
    const id = setTimeout(() => setOpen(false), 3000);
    return () => clearTimeout(id);
  }, [open]);

  const accuracy = locationData?.accuracy ?? null;
  const level = gpsLevel(gps, accuracy, gotAt == null ? Infinity : Math.max(0, now - gotAt));
  const bars = BARS[level];
  const detail =
    bars > 0 && accuracy != null ? `${LABEL[level]}, within ${Math.round(accuracy)} m` : LABEL[level];

  const SHORT: Record<GpsLevel, string> = { off: "Off", denied: "Not allowed", searching: "Searching", weak: "Weak", fair: "Fair", strong: "Strong" };
  const short = bars > 0 && accuracy != null ? `±${Math.round(accuracy)} m` : SHORT[level];

  return (
    <div>
      <button
        type="button"
        aria-label={detail}
        title={detail}
        onClick={() => {
          setNow(Date.now());
          setOpen((o) => !o);
          if (bars === 0) onRetry();
        }}
        className={`flex h-9 items-center justify-center gap-1.5 rounded-full bg-white/80 ${open ? "px-3" : "w-9"} focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-asphalt ${COLOR[level]}`}
      >
        {level === "off" || level === "denied" ? (
          <MapPinOff aria-hidden className="h-4 w-4" />
        ) : (
          <svg aria-hidden viewBox="0 0 18 16" className={`h-4 w-[18px] ${level === "searching" ? "animate-pulse" : ""}`}>
            {[0, 1, 2].map((i) => (
              <rect
                key={i}
                x={1 + i * 6}
                y={11 - i * 5}
                width={4}
                height={5 + i * 5}
                rx={1}
                fill="currentColor"
                opacity={i < bars ? 1 : 0.25}
              />
            ))}
          </svg>
        )}
        {open && (
          <span className="whitespace-nowrap text-xs font-bold">
            <span aria-hidden>{short}</span>
            <span role="status" className="sr-only">
              {detail}
            </span>
          </span>
        )}
      </button>
    </div>
  );
}
