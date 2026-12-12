import type { GpsState } from "../hooks/useLocationTracking";

/** No reading for this long: "Searching". */
const STALE_MS = 15_000;

export type GpsLevel = "off" | "denied" | "searching" | "weak" | "fair" | "strong";

/**
 * How good GPS is right now. Phones don't report signal strength, only how
 * far off a reading may be (accuracy, in metres), so that's what this uses.
 */
export function gpsLevel(gps: GpsState, accuracy: number | null, ageMs: number): GpsLevel {
  if (gps === "off") return "off";
  if (gps === "denied") return "denied";
  if (accuracy == null || ageMs > STALE_MS) return "searching";
  if (accuracy <= 10) return "strong";
  if (accuracy <= 30) return "fair";
  return "weak";
}
