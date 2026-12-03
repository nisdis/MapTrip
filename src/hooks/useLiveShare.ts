import { useCallback, useEffect, useRef, useState } from "react";
import { isVideo, type TrackPoint, type TripPhoto } from "../types/trip";
import { uploadPhoto } from "../services/cloudTrips";
import type { RecorderStatus } from "./useTripRecorder";
import { callApp, isInApp } from "../services/appBridge";
import {
  LiveShareError,
  MAX_POINTS_PER_UPDATE,
  extendLiveShare,
  firstAfter,
  liveUrl,
  sendLiveUpdate,
  startLiveShare,
  stopLiveShare,
  toLivePoint,
  type LivePhoto,
  type LiveStats,
  type ShareDuration,
} from "../services/liveShare";
import { track as trackUsage } from "../services/usage";

/** How often the trail and stats are uploaded while sharing. */
export const LIVE_UPDATE_MS = 20_000;
const STORAGE_KEY = "liveShareToken";
const PHOTOS_KEY = "liveSharePhotos";
/** After a failed upload with no connection: try again soon, then less often (the 20 s timer carries on too). */
const RETRY_MS = [2_000, 4_000, 8_000];

export interface ActiveShare {
  token: string;
  url: string;
  expiresAt: number;
  /** +1 h is no longer possible (24 h limit) */
  atLimit: boolean;
}

interface Inputs {
  status: RecorderStatus;
  startedAt: number;
  track: TrackPoint[];
  stats: LiveStats;
  /** Photos and videos added while recording */
  media?: TripPhoto[];
  userId?: string | null;
  /** A photo went to the cloud for the live map: the trip won't upload it again. */
  onPhotoUploaded?: (id: string, cloudPath: string) => void;
}

/** Photos (not videos) taken during this trip, with a place on the map. */
export function livePhotosOf(media: TripPhoto[], startedAt: number): TripPhoto[] {
  return media.filter(
    (m) => !isVideo(m) && m.lat != null && m.lng != null && (m.takenAt ?? m.addedAt) >= startedAt - 60_000,
  );
}

const toLivePhoto = (m: TripPhoto): LivePhoto => ({ id: m.id, lat: m.lat!, lng: m.lng!, t: m.takenAt ?? m.addedAt });

function readPhotosChoice(): boolean {
  try {
    return localStorage.getItem(PHOTOS_KEY) === "1";
  } catch {
    return false;
  }
}

const remember = (token: string | null) => {
  try {
    if (token) sessionStorage.setItem(STORAGE_KEY, token);
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* only used to clean up after a closed tab */
  }
};

/**
 * Shares the trip being recorded through a live link. Only the points the
 * server doesn't have yet go up, with the current stats, every 20 s (and
 * straight away on pause/resume and when the connection comes back). The
 * recorded trail itself is the buffer: offline, nothing is dropped, and once
 * back online everything since the last accepted point goes up (in batches of
 * 2,000). The share ends when the trip does.
 */
export function useLiveShare({ status, startedAt, track, stats, media = [], userId = null, onPhotoUploaded }: Inputs) {
  const [share, setShare] = useState<ActiveShare | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Shown once after a share ends by itself (time ran out) */
  const [endedNotice, setEndedNotice] = useState<string | null>(null);

  /** Show photos taken on the trip on the live map (off unless chosen). */
  const [sharePhotos, setSharePhotosState] = useState(readPhotosChoice);

  // Latest values for the timer, without restarting it on every GPS fix.
  const latest = useRef({ status, track, stats, media, userId, onPhotoUploaded, sharePhotos, startedAt });
  latest.current = { status, track, stats, media, userId, onPhotoUploaded, sharePhotos, startedAt };
  /** The photo list the server has for this share (ids, in order). */
  const sentPhotos = useRef("");
  const photosBusy = useRef(false);
  const sentT = useRef(-Infinity); // time of the newest point the server has
  // Picked up a share already running (app, after a reload): ask the server
  // where it is before sending, instead of offering it the whole trail.
  const askServerFirst = useRef(false);
  const inFlight = useRef(false);
  // Asked to send while a send was going: send again when it's done (it may have
  // started before the newest points, or failed because the connection was still coming up).
  const again = useRef(false);
  const retry = useRef<{ n: number; timer: ReturnType<typeof setTimeout> | null }>({ n: 0, timer: null });
  const shareRef = useRef<ActiveShare | null>(null);
  shareRef.current = share;

  const handOff = useCallback(
    (current: ActiveShare, s: RecorderStatus, st: LiveStats, t: TrackPoint[]) => {
      if (!isInApp()) return;
      const last = t[t.length - 1];
      void callApp({
        type: "share",
        share: {
          token: current.token,
          expiresAt: current.expiresAt,
          lastT: Number.isFinite(sentT.current) ? sentT.current : null,
          status: s === "paused" ? "paused" : "recording",
          stats: st,
          last: last ? { lat: last.lat, lng: last.lng, t: last.t } : null,
          at: Date.now(),
        },
      });
    },
    [],
  );

  const end = useCallback((notice: string | null) => {
    if (isInApp()) void callApp({ type: "share", share: null });
    setShare(null);
    remember(null);
    sentT.current = -Infinity;
    sentPhotos.current = "";
    setProblem(null);
    setLastSyncAt(null);
    setEndedNotice(notice);
  }, []);

  const sync = useCallback(async (): Promise<void> => {
    const current = shareRef.current;
    if (!current) return;
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    if (retry.current.timer) clearTimeout(retry.current.timer);
    retry.current.timer = null;
    try {
      const { status: s, track: t, stats: st } = latest.current;
      if (askServerFirst.current) {
        const res = await sendLiveUpdate(current.token, [], s === "paused" ? "paused" : "recording", st);
        askServerFirst.current = false;
        if (res.lastT != null) sentT.current = res.lastT;
      }
      // At least one request (stats/status may have changed), more if there's a backlog.
      let from = firstAfter(t, sentT.current);
      do {
        const batch = t.slice(from, from + MAX_POINTS_PER_UPDATE).map(toLivePoint);
        const res = await sendLiveUpdate(current.token, batch, s === "paused" ? "paused" : "recording", st);
        if (res.lastT != null) sentT.current = res.lastT;
        const next = firstAfter(t, sentT.current);
        if (next <= from) break; // nothing accepted (bad points): don't loop
        from = next;
      } while (from < t.length && shareRef.current?.token === current.token);
      setLastSyncAt(Date.now());
      setProblem(null);
      retry.current.n = 0;
      // In the app: keep it up to date, so it can carry on while the phone is locked.
      handOff(current, s, st, t);
    } catch (e) {
      if (e instanceof LiveShareError && e.status === 410) {
        end("Your live share has ended. The link no longer works.");
      } else {
        setProblem(e instanceof Error ? e.message : "Live update failed");
        // No connection (or it's only just coming back, as phones say "online"
        // a moment before it works): don't wait for the next 20 s tick.
        if (e instanceof LiveShareError && e.status === 0 && retry.current.n < RETRY_MS.length) {
          retry.current.timer = setTimeout(() => void syncRef.current(), RETRY_MS[retry.current.n++]);
        }
      }
    } finally {
      inFlight.current = false;
      if (again.current && shareRef.current) {
        again.current = false;
        void syncRef.current();
      }
    }
  }, [end, handOff]);
  const syncRef = useRef(sync);
  syncRef.current = sync;

  /**
   * Photos, apart from the trail so a slow upload never holds up the position:
   * uploads the ones not in the cloud yet, then tells the server which to show.
   * Anything that fails is tried again on the next tick.
   */
  const syncPhotos = useCallback(async (): Promise<void> => {
    const current = shareRef.current;
    if (!current || photosBusy.current) return;
    photosBusy.current = true;
    try {
      const { media: m, userId: uid, sharePhotos: on, startedAt: from, onPhotoUploaded: uploaded } = latest.current;
      const shown: LivePhoto[] = [];
      if (on && uid) {
        for (const photo of livePhotosOf(m, from)) {
          if (shareRef.current?.token !== current.token) return;
          if (!photo.cloudPath) {
            try {
              const path = await uploadPhoto(uid, photo);
              if (!path) continue;
              uploaded?.(photo.id, path);
            } catch (e) {
              console.warn("Live photo upload failed:", e);
              continue;
            }
          }
          shown.push(toLivePhoto(photo));
        }
      }
      const key = shown.map((p) => p.id).join(",");
      // Nothing to say: no photos yet and never sent any.
      if (key === sentPhotos.current) return;
      const { status: s, stats: st } = latest.current;
      await sendLiveUpdate(current.token, [], s === "paused" ? "paused" : "recording", st, shown);
      if (shareRef.current?.token === current.token) sentPhotos.current = key;
    } catch (e) {
      if (e instanceof LiveShareError && e.status === 410) end("Your live share has ended. The link no longer works.");
    } finally {
      photosBusy.current = false;
    }
  }, [end]);
  const syncPhotosRef = useRef(syncPhotos);
  syncPhotosRef.current = syncPhotos;

  // A new photo, or photos turned on or off: send now, not at the next tick.
  const photoIds = media.map((m) => m.id).join(",");
  useEffect(() => {
    if (shareRef.current) void syncPhotosRef.current();
  }, [photoIds, sharePhotos, share]);

  const setSharePhotos = useCallback((on: boolean) => {
    setSharePhotosState(on);
    try {
      localStorage.setItem(PHOTOS_KEY, on ? "1" : "0");
    } catch {
      /* remembered for this visit only */
    }
  }, []);

  // A share that ends takes its pending retry with it.
  useEffect(() => {
    if (share) return;
    again.current = false;
    retry.current.n = 0;
    if (retry.current.timer) clearTimeout(retry.current.timer);
    retry.current.timer = null;
  }, [share]);

  // Upload on a timer while sharing.
  useEffect(() => {
    if (!share) return;
    void sync();
    const id = setInterval(() => {
      void sync();
      void syncPhotosRef.current();
    }, LIVE_UPDATE_MS);
    return () => clearInterval(id);
  }, [share, sync]);

  // Back from the background (phone unlocked): catch up straight away.
  useEffect(() => {
    if (!share) return;
    const onVisible = () => document.visibilityState === "visible" && void sync();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [share, sync]);

  // Back online after a dead zone: send the backlog now, not at the next tick.
  useEffect(() => {
    if (!share) return;
    const onOnline = () => {
      void sync();
      void syncPhotosRef.current();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [share, sync]);

  // Viewers should see "Paused" (or recording again) without waiting for the timer.
  useEffect(() => {
    if (shareRef.current && (status === "recording" || status === "paused")) void sync();
  }, [status, sync]);

  // The trip ended (finished, discarded, or a new one started): end the link.
  useEffect(() => {
    if (status === "recording" || status === "paused") return;
    const current = shareRef.current;
    if (current) {
      void stopLiveShare(current.token).catch(() => undefined);
      end(null);
    }
  }, [status, end]);

  // This tab was reloaded mid-share (the recording is gone): stop that share.
  // Per tab (sessionStorage), so another open tab can never stop this one.
  useEffect(() => {
    if (isInApp()) return; // the app may still be sharing it: see adoptOrCleanUp
    let leftover: string | null = null;
    try {
      leftover = sessionStorage.getItem(STORAGE_KEY);
    } catch {
      /* nothing to clean up */
    }
    if (leftover && !shareRef.current) {
      remember(null);
      void stopLiveShare(leftover).catch(() => undefined);
    }
  }, []);

  const start = useCallback(
    async (duration: ShareDuration) => {
      setEndedNotice(null);
      const res = await startLiveShare(duration, startedAt);
      trackUsage("live_share_started");
      sentT.current = -Infinity;
      sentPhotos.current = "";
      remember(res.token);
      setShare({ token: res.token, url: liveUrl(res.token), expiresAt: res.expiresAt, atLimit: false });
    },
    [startedAt],
  );

  const extend = useCallback(async () => {
    const current = shareRef.current;
    if (!current) return;
    try {
      const res = await extendLiveShare(current.token);
      setShare((s) => (s && s.token === current.token ? { ...s, expiresAt: res.expiresAt, atLimit: res.atLimit } : s));
    } catch (e) {
      if (e instanceof LiveShareError && e.status === 410) end("Your live share has ended. The link no longer works.");
      else throw e;
    }
  }, [end]);

  const stop = useCallback(async () => {
    const current = shareRef.current;
    if (!current) return;
    end(null);
    await stopLiveShare(current.token);
  }, [end]);

  // The server ends the link at its expiry time; reflect that here too.
  useEffect(() => {
    if (!share) return;
    const ms = share.expiresAt - Date.now();
    const id = setTimeout(() => end("Your live share has ended. The link no longer works."), Math.max(ms, 0));
    return () => clearTimeout(id);
  }, [share, end]);

  /**
   * App only, after a reload mid-trip: carry on with the share the app kept
   * going, or stop the one this tab had started if the app no longer has it.
   */
  const adoptOrCleanUp = useCallback((fromApp: { token: string; expiresAt: number } | null) => {
    let leftover: string | null = null;
    try {
      leftover = sessionStorage.getItem(STORAGE_KEY);
    } catch {
      /* nothing to clean up */
    }
    if (fromApp && fromApp.expiresAt > Date.now()) {
      sentT.current = -Infinity;
      // The server may have photos from before the reload: send the list again.
      sentPhotos.current = "?";
      askServerFirst.current = true;
      remember(fromApp.token);
      setShare({ token: fromApp.token, url: liveUrl(fromApp.token), expiresAt: fromApp.expiresAt, atLimit: false });
      return;
    }
    if (leftover) {
      remember(null);
      void stopLiveShare(leftover).catch(() => undefined);
    }
  }, []);

  return {
    share,
    adoptOrCleanUp,
    lastSyncAt,
    problem,
    endedNotice,
    dismissNotice: () => setEndedNotice(null),
    start,
    extend,
    stop,
    sharePhotos,
    setSharePhotos,
  };
}
