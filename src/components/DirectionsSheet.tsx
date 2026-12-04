import React, { useEffect, useMemo, useState } from "react";
import { Navigation, Crosshair, Loader2, Car, Bike, Footprints, TrainFront, ExternalLink, Bookmark, Check } from "lucide-react";
import type { RouteHistoryItem } from "../services/routeHistoryService";
import { TRAVEL_MODES, transitUrl, type TravelMode } from "../services/travelMode";
import type { SearchResult } from "../services/searchService";
import { searchPlaces, distanceLabel } from "../services/searchService";
import { debounce } from "../utils/debounce";
import { isMapLink, placeFromLink } from "../services/mapLinks";
import { LocationData } from "../hooks/useLocationTracking";

interface DirectionsSheetProps {
  origin: SearchResult | null;
  destination: SearchResult | null;
  locationData: LocationData | null;
  onSelectOrigin: (result: SearchResult) => void;
  onSelectDestination: (result: SearchResult) => void;
  onClearDirections: () => void;
  /** Saves the route to Saved (synced like Favourites) */
  onSaveRoute?: () => Promise<void>;
  /** these ends and this mode are already in Saved › Routes */
  routeIsSaved?: boolean;
  /** Routes looked up recently on this device */
  routeHistory?: RouteHistoryItem[];
  onSelectRoute?: (item: RouteHistoryItem) => void;
  /** One-tap destinations */
  shortcuts?: { label: string; onPick: () => void }[];
  mode: TravelMode;
  onModeChange: (mode: TravelMode) => void;
  /** the route is on the map (after Show route) */
  routeShown: boolean;
  onShowRoute: () => void;
  /** where searches are near when neither end is set: you, or the map's middle */
  near: [number, number] | null;
}

const MODE_ICON = { car: Car, bike: Bike, foot: Footprints } as const;

export function DirectionsSheet({
  origin,
  destination,
  onSelectOrigin,
  onSelectDestination,
  onClearDirections,
  locationData,
  onSaveRoute,
  routeIsSaved = false,
  routeHistory = [],
  onSelectRoute,
  shortcuts = [],
  mode,
  onModeChange,
  routeShown,
  onShowRoute,
  near,
}: DirectionsSheetProps) {
  // Each end's search is near the other end, once that's set; otherwise near you.
  const nearRef = React.useRef({ origin: near, destination: near });
  nearRef.current = {
    origin: destination?.location ? [destination.location[0], destination.location[1]] : near,
    destination: origin?.location ? [origin.location[0], origin.location[1]] : near,
  };
  const [originInput, setOriginInput] = useState(origin?.name || "");
  const [destinationInput, setDestinationInput] = useState(destination?.name || "");
  const [originResults, setOriginResults] = useState<SearchResult[]>([]);
  const [destinationResults, setDestinationResults] = useState<SearchResult[]>([]);
  const [isLoadingOrigin, setIsLoadingOrigin] = useState(false);
  const [isLoadingDestination, setIsLoadingDestination] = useState(false);
  const [showOriginResults, setShowOriginResults] = useState(false);
  const [showDestinationResults, setShowDestinationResults] = useState(false);
  const [isGettingLocation, setIsGettingLocation] = useState(false);

  useEffect(() => {
    // Fill each field as soon as its place is set (e.g. a destination tapped on the map).
    if (origin) setOriginInput(origin.name);
    if (destination) setDestinationInput(destination.name);
  }, [origin, destination]);

  // One stable debounced function per input so their timers are independent.
  const searchOrigin = useMemo(
    () =>
      debounce(async (query: string) => {
        if (!query.trim()) {
          setOriginResults([]);
          setIsLoadingOrigin(false);
          return;
        }
        setIsLoadingOrigin(true);
        try {
          const results = await searchPlaces(query, nearRef.current.origin, setOriginResults);
          setOriginResults(results);
        } catch (error) {
          console.error("Failed to search origin:", error);
        } finally {
          setIsLoadingOrigin(false);
        }
      }, 500),
    [],
  );

  const searchDestination = useMemo(
    () =>
      debounce(async (query: string) => {
        if (!query.trim()) {
          setDestinationResults([]);
          setIsLoadingDestination(false);
          return;
        }
        setIsLoadingDestination(true);
        try {
          const results = await searchPlaces(query, nearRef.current.destination, setDestinationResults);
          setDestinationResults(results);
        } catch (error) {
          console.error("Failed to search destination:", error);
        } finally {
          setIsLoadingDestination(false);
        }
      }, 500),
    [],
  );

  useEffect(() => {
    return () => {
      searchOrigin.cancel();
      searchDestination.cancel();
    };
  }, [searchOrigin, searchDestination]);

  // A pasted map link or coordinates: use that spot straight away.
  const [linkError, setLinkError] = useState<{ end: "origin" | "destination"; message: string } | null>(null);
  const linkAbort = React.useRef<AbortController | null>(null);
  useEffect(() => () => linkAbort.current?.abort(), []);
  const openLink = (end: "origin" | "destination", text: string) => {
    linkAbort.current?.abort();
    const controller = new AbortController();
    linkAbort.current = controller;
    const setLoading = end === "origin" ? setIsLoadingOrigin : setIsLoadingDestination;
    setLoading(true);
    setLinkError(null);
    let address: string | null = null;
    // Show the link's address in the field while it's looked up.
    placeFromLink(text, nearRef.current[end], controller.signal, (a) => {
      address = a;
      (end === "origin" ? setOriginInput : setDestinationInput)(a);
    })
      .then((place) => {
        if (controller.signal.aborted) return;
        if (place) {
          if (end === "origin") handleSelectOriginResult(place);
          else handleSelectDestinationResult(place);
        } else if (address) {
          // Show what the address search finds, to pick from.
          setLinkError({ end, message: "Couldn't pin that exact address. Pick it below, or shorten the address." });
          (end === "origin" ? searchOrigin : searchDestination)(address);
          (end === "origin" ? setShowOriginResults : setShowDestinationResults)(true);
        } else {
          setLinkError({ end, message: "That link doesn't show a place." });
        }
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        console.error("Map link failed:", error);
        setLinkError({ end, message: navigator.onLine ? "Couldn't open that link. Try again in a moment." : "You're offline. Map links need a connection to open." });
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
  };

  const handleOriginChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setOriginInput(value);
    setLinkError(null);
    if (isMapLink(value)) {
      searchOrigin.cancel();
      setShowOriginResults(false);
      openLink("origin", value);
      return;
    }
    searchOrigin(value);
    setShowOriginResults(true);
  };

  const handleDestinationChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setDestinationInput(value);
    setLinkError(null);
    if (isMapLink(value)) {
      searchDestination.cancel();
      setShowDestinationResults(false);
      openLink("destination", value);
      return;
    }
    searchDestination(value);
    setShowDestinationResults(true);
  };

  const handleSelectOriginResult = (result: SearchResult) => {
    onSelectOrigin(result);
    setOriginInput(result.name);
    setShowOriginResults(false);
    setOriginResults([]);
  };

  const handleSelectDestinationResult = (result: SearchResult) => {
    onSelectDestination(result);
    setDestinationInput(result.name);
    setShowDestinationResults(false);
    setDestinationResults([]);
  };

  const handleClear = () => {
    setOriginInput("");
    setDestinationInput("");
    setOriginResults([]);
    setDestinationResults([]);
    setShowOriginResults(false);
    setShowDestinationResults(false);
    onClearDirections();
  };

  const selectCurrentLocation = async (lat: number, lon: number) => {
    const location: [number, number] = [lat, lon];
    let currentLocation: SearchResult = {
      id: -1,
      name: "Current location",
      displayName: `Current location (${lat.toFixed(5)}, ${lon.toFixed(5)})`,
      location,
      type: "current",
      importance: 1,
    };
    try {
      const results = await searchPlaces(`${lat},${lon}`);
      if (results.length > 0) {
        currentLocation = { ...results[0], location };
      }
    } catch (error) {
      // Offline or lookup failed: still use the raw coordinates.
      console.error("Failed to get location details:", error);
    }
    handleSelectOriginResult(currentLocation);
    setIsGettingLocation(false);
  };

  const handleUseCurrentLocation = () => {
    if (!navigator.geolocation) {
      alert("Geolocation is not supported by your browser");
      return;
    }
    setIsGettingLocation(true);
    if (locationData) {
      void selectCurrentLocation(
        locationData.position[0],
        locationData.position[1],
      );
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        void selectCurrentLocation(
          position.coords.latitude,
          position.coords.longitude,
        );
      },
      (error) => {
        console.error("Geolocation error:", error);
        alert("Failed to get your current location");
        setIsGettingLocation(false);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <Navigation className="w-5 h-5 text-blue-600" />
          <h2 className="font-semibold text-lg text-gray-800">Directions</h2>
        </div>
        <button
          onClick={handleClear}
          className="text-sm text-gray-500 hover:text-gray-700"
        >
          Clear
        </button>
      </div>

      <div className="mb-4 flex gap-2">
        <div role="radiogroup" aria-label="Travel mode" className="flex flex-1 gap-1 rounded-xl bg-gray-100 p-1">
          {TRAVEL_MODES.map(({ mode: m, label }) => {
            const Icon = MODE_ICON[m];
            const on = m === mode;
            return (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => onModeChange(m)}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-medium ${
                  on ? "bg-white text-blue-700 shadow-sm" : "text-gray-600 hover:text-gray-900"
                }`}
              >
                <Icon aria-hidden className="h-4 w-4" />
                {label}
              </button>
            );
          })}
        </div>
      </div>
      {destination && (
        <a
          href={transitUrl(origin, destination)}
          target="_blank"
          rel="noopener noreferrer"
          className="mb-4 flex items-center gap-3 rounded-xl border border-gray-200 px-3 py-2.5 text-sm hover:bg-gray-50"
        >
          <TrainFront aria-hidden className="h-5 w-5 flex-shrink-0 text-gray-600" />
          <span className="flex-1">
            <span className="block font-medium text-gray-900">Public transport</span>
            <span className="block text-xs text-gray-500">Opens Google Maps</span>
          </span>
          <ExternalLink aria-hidden className="h-4 w-4 text-gray-400" />
        </a>
      )}

      <div className="space-y-4 flex-1">
        <div className="relative">
          <label className="block text-sm font-medium text-gray-700 mb-1">
            From
          </label>
          <div className="relative">
            <input
              type="text"
              value={originInput}
              onChange={handleOriginChange}
              placeholder="Starting point, or paste a map link"
              className="w-full px-4 py-3 bg-gray-100 border-0 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-base"
            />
            {isLoadingOrigin && (
              <Loader2 className="absolute right-4 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400 animate-spin" />
            )}
          </div>
          {linkError?.end === "origin" && (
            <p role="alert" className="mt-2 text-sm text-[#9a6700]">{linkError.message}</p>
          )}
          <button
            onClick={handleUseCurrentLocation}
            disabled={isGettingLocation}
            className="mt-2 flex items-center gap-2 text-sm text-blue-600 hover:text-blue-700"
          >
            <Crosshair className="w-4 h-4" />
            {isGettingLocation ? "Getting location..." : "Use current location"}
          </button>
          {showOriginResults && originResults.length > 0 && (
            <div className="absolute z-10 w-full mt-1 bg-white rounded-xl shadow-lg max-h-48 overflow-y-auto">
              {originResults.map((result) => (
                <button
                  key={result.id}
                  onClick={() => handleSelectOriginResult(result)}
                  className="w-full px-4 py-3 text-left hover:bg-gray-50 focus:bg-gray-50 focus:outline-none border-b border-gray-100 last:border-0"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-medium text-gray-900">{result.name}</span>
                    {result.distanceKm !== undefined && <span className="flex-shrink-0 text-xs text-gray-500">{distanceLabel(result.distanceKm)}</span>}
                  </div>
                  <div className="text-sm text-gray-500 truncate">
                    {result.displayName}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="relative">
          <label className="block text-sm font-medium text-gray-700 mb-1">
            To
          </label>
          {shortcuts.length > 0 && (
            <div className="mb-2 flex gap-2">
              {shortcuts.map((sc) => (
                <button
                  key={sc.label}
                  type="button"
                  onClick={sc.onPick}
                  className="rounded-full border border-gray-300 px-3 py-1 text-sm font-medium text-gray-700 hover:bg-gray-50"
                >
                  {sc.label}
                </button>
              ))}
            </div>
          )}
          <div className="relative">
            <input
              type="text"
              value={destinationInput}
              onChange={handleDestinationChange}
              placeholder="Destination, or paste a map link"
              className="w-full px-4 py-3 bg-gray-100 border-0 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-base"
            />
            {isLoadingDestination && (
              <Loader2 className="absolute right-4 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400 animate-spin" />
            )}
          </div>
          {linkError?.end === "destination" && (
            <p role="alert" className="mt-2 text-sm text-[#9a6700]">{linkError.message}</p>
          )}
          {origin && destination && !routeShown && (
            <button
              onClick={onShowRoute}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 py-3 font-medium text-white"
            >
              <Navigation aria-hidden className="h-4 w-4" /> Show route
            </button>
          )}
          {origin && destination && routeShown && onSaveRoute && (
            <button
              onClick={() => void onSaveRoute()}
              disabled={routeIsSaved}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 py-3 font-medium text-white disabled:bg-green-700"
            >
              {routeIsSaved ? (
                <>
                  <Check aria-hidden className="h-4 w-4" /> Saved to Saved › Routes
                </>
              ) : (
                <>
                  <Bookmark aria-hidden className="h-4 w-4" /> Save route
                </>
              )}
            </button>
          )}
          {showDestinationResults && destinationResults.length > 0 && (
            <div className="absolute z-10 w-full mt-1 bg-white rounded-xl shadow-lg max-h-48 overflow-y-auto">
              {destinationResults.map((result) => (
                <button
                  key={result.id}
                  onClick={() => handleSelectDestinationResult(result)}
                  className="w-full px-4 py-3 text-left hover:bg-gray-50 focus:bg-gray-50 focus:outline-none border-b border-gray-100 last:border-0"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-medium text-gray-900">{result.name}</span>
                    {result.distanceKm !== undefined && <span className="flex-shrink-0 text-xs text-gray-500">{distanceLabel(result.distanceKm)}</span>}
                  </div>
                  <div className="text-sm text-gray-500 truncate">
                    {result.displayName}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {!destination && routeHistory.length > 0 && onSelectRoute && (
        <section className="mt-6 pb-20">
          <h2 className="mb-2 font-semibold text-gray-800">Recent routes</h2>
          <ul className="space-y-2">
            {routeHistory.slice(0, 10).map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => onSelectRoute(item)}
                  className="w-full rounded-xl bg-gray-50 p-3 text-left hover:bg-gray-100"
                >
                  <div className="truncate font-medium text-gray-900">{item.origin.name}</div>
                  <div className="truncate text-sm text-gray-500">
                    to {item.destination.name} · {new Date(item.timestamp).toLocaleDateString()}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}