import { useState, useEffect, useRef, useCallback } from 'react';
import type { LatLngTuple } from 'leaflet';
import { SpeedEstimator } from '../utils/speedEstimator';
import { callApp, isInApp, onAppMessage, type NativeFix, type NativeGpsStatus } from '../services/appBridge';

export interface LocationData {
  position: LatLngTuple;
  /** Smoothed speed in m/s (see SpeedEstimator); 0 when stopped. */
  speed: number;
  /** Direction of travel in degrees, kept from the last moving fix when the device omits it. */
  heading: number | null;
  altitude: number | null;
  accuracy: number;
  timestamp: number;
  /** Exactly what the device reported (null where it gave nothing), for storing. */
  device: {
    speed: number | null;
    heading: number | null;
    altitudeAccuracy: number | null;
    headingAccuracy: number | null;
    speedAccuracy: number | null;
  };
}

/**
 * "on": GPS is working (or starting). "off": the phone's location is switched
 * off. "denied": this app/site isn't allowed to use it.
 */
export type GpsState = 'on' | 'off' | 'denied';

export type FixListener = (batch: LocationData[]) => void;

interface RawFix {
  lat: number;
  lng: number;
  t: number;
  accuracy: number;
  speed: number | null;
  speedAccuracy?: number | null;
  heading: number | null;
  altitude: number | null;
  altitudeAccuracy?: number | null;
  headingAccuracy?: number | null;
}

/**
 * GPS for the whole app. In a browser it comes from navigator.geolocation; in
 * the Record My Trip app it comes from the app, which also hands over fixes it
 * recorded while this page was frozen (phone locked), as one batch.
 *
 * `locationData` is the latest fix (for the map and speed display).
 * `subscribe` gets every fix, in order, in batches (for the trip recorder).
 */
export function useLocationTracking() {
  const [locationData, setLocationData] = useState<LocationData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gps, setGps] = useState<GpsState>('on');
  // Starts GPS again (set up in the effect below).
  const restart = useRef<() => void>(() => undefined);
  const listeners = useRef(new Set<FixListener>());
  // App mode: fixes wait here until the page is ready for them (see attachApp).
  const app = useRef<{ attached: boolean; queue: NativeFix[]; lastSeq: number; take: (fixes: NativeFix[]) => void }>({
    attached: false,
    queue: [],
    lastSeq: 0,
    take: () => undefined,
  });

  const subscribe = useCallback((listener: FixListener) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  useEffect(() => {
    const estimator = new SpeedEstimator();
    let lastHeading: number | null = null;

    const toData = (f: RawFix): LocationData => {
      const speed = estimator.update({
        lat: f.lat,
        lng: f.lng,
        t: f.t,
        accuracy: f.accuracy,
        speed: f.speed,
        speedAccuracy: f.speedAccuracy,
      });
      // Heading is only meaningful while moving; keep the last good one otherwise.
      if (f.heading != null && !Number.isNaN(f.heading) && speed > 0) lastHeading = f.heading;
      return {
        position: [f.lat, f.lng],
        speed,
        heading: speed > 0 ? lastHeading : null,
        altitude: f.altitude,
        accuracy: f.accuracy,
        timestamp: f.t,
        device: {
          speed: f.speed ?? null,
          heading: f.heading ?? null,
          altitudeAccuracy: f.altitudeAccuracy ?? null,
          headingAccuracy: f.headingAccuracy ?? null,
          speedAccuracy: f.speedAccuracy ?? null,
        },
      };
    };
    const emit = (batch: LocationData[]) => {
      if (!batch.length) return;
      listeners.current.forEach((l) => l(batch));
      setLocationData(batch[batch.length - 1]);
      setError(null);
      setGps('on');
    };

    if (isInApp()) {
      const state = app.current;
      state.take = (fixes) => {
        const fresh = fixes.filter((f) => f.seq > state.lastSeq).sort((a, b) => a.seq - b.seq);
        if (!fresh.length) return;
        state.lastSeq = fresh[fresh.length - 1].seq;
        emit(fresh.map(toData));
        // Tell the app these are safely here; it can forget them.
        void callApp({ type: 'ack', seq: state.lastSeq });
      };
      const fromApp = (s: NativeGpsStatus | undefined) => {
        if (s === 'off' || s === 'denied') setGps(s);
        else if (s === 'on') setGps('on');
      };
      restart.current = () => {
        void callApp<{ status?: NativeGpsStatus }>({ type: 'retryGps' }).then((r) => fromApp(r?.status));
      };
      const stop = onAppMessage((msg) => {
        if (msg.type === 'gps') fromApp(msg.status);
        if (msg.type !== 'fixes') return;
        if (state.attached) state.take(msg.fixes);
        else state.queue.push(...msg.fixes);
      });
      // Older app versions don't answer; then nothing is shown.
      void callApp<{ status?: NativeGpsStatus }>({ type: 'gpsStatus' }).then((r) => fromApp(r?.status));
      return stop;
    }

    if (!navigator.geolocation) {
      setError('Geolocation is not supported by your browser');
      return;
    }
    const geo = navigator.geolocation;
    let watchId: number | null = null;
    let again: ReturnType<typeof setTimeout> | undefined;
    let failing = false;
    const start = () => {
      clearTimeout(again);
      if (watchId != null) geo.clearWatch(watchId);
      watchId = geo.watchPosition(
        (position) => {
          failing = false;
          const c = position.coords;
          emit([
            toData({
              lat: c.latitude,
              lng: c.longitude,
              t: position.timestamp,
              accuracy: c.accuracy,
              speed: c.speed,
              heading: c.heading,
              altitude: c.altitude,
              altitudeAccuracy: c.altitudeAccuracy,
            }),
          ]);
        },
        (err) => {
          setError(err.message);
          // 1 = not allowed, 2 = no location (e.g. switched off), 3 = slow fix.
          // A slow fix isn't a problem: the watch keeps going.
          if (err.code === 3) return;
          failing = true;
          setGps(err.code === 1 ? 'denied' : 'off');
          // Some browsers stop the watch after this, so start a new one. When
          // location is switched back on, this picks it up within seconds.
          if (err.code !== 1) again = setTimeout(start, 3000);
        },
        {
          enableHighAccuracy: true,
          timeout: 10000,
          maximumAge: 0,
        }
      );
    };
    start();
    restart.current = start;
    // Coming back from the phone's settings: try again.
    const onVisible = () => {
      if (document.visibilityState === 'visible' && failing) start();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      clearTimeout(again);
      document.removeEventListener('visibilitychange', onVisible);
      if (watchId != null) geo.clearWatch(watchId);
    };
  }, []);

  /** Try to get GPS going again (e.g. "my location" was tapped). */
  const retry = useCallback(() => restart.current(), []);

  /**
   * App mode: start using the app's fixes, beginning with the ones it kept for
   * us (`pending`). Called once the recorder is ready for them, so a trip that
   * continued while the page was gone can be picked up first.
   */
  const attachApp = useCallback((pending: NativeFix[]) => {
    const state = app.current;
    state.attached = true;
    const all = [...pending, ...state.queue];
    state.queue = [];
    state.take(all);
  }, []);

  return { locationData, error, gps, retry, subscribe, attachApp };
}
