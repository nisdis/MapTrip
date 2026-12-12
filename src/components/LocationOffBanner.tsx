import { MapPinOff } from "lucide-react";
import type { GpsState } from "../hooks/useLocationTracking";
import { isInApp, openAppSettings, openLocationSettings } from "../services/appBridge";

interface LocationOffBannerProps {
  gps: GpsState;
  onRetry: () => void;
}

/** Says why there's no blue dot, instead of leaving the map waiting. */
export default function LocationOffBanner({ gps, onRetry }: LocationOffBannerProps) {
  if (gps === "on") return null;
  const off = gps === "off";
  const inApp = isInApp();
  return (
    <div role="alert" className="flex max-w-md items-start gap-2 rounded-xl bg-asphalt/90 px-3 py-2 text-xs text-paper shadow-lg">
      <MapPinOff aria-hidden className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
      <div>
        <p>
          {off ? (
            <>
              <b>Location is off.</b> Turn it on to see where you are.
            </>
          ) : (
            <>
              <b>Location isn't allowed.</b> Allow it {inApp ? "for Record My Trip" : "for this site"} to see where you
              are.
            </>
          )}
        </p>
        <div className="mt-1.5 flex gap-2">
          {inApp && (
            <button
              type="button"
              onClick={() => void (off ? openLocationSettings() : openAppSettings())}
              className="pointer-events-auto rounded-full bg-paper px-3 py-1 font-bold text-asphalt"
            >
              Open settings
            </button>
          )}
          <button
            type="button"
            onClick={onRetry}
            className="pointer-events-auto rounded-full border border-paper/60 px-3 py-1 font-bold"
          >
            Try again
          </button>
        </div>
      </div>
    </div>
  );
}
