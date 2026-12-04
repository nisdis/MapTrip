import React, { useEffect, useRef, useState } from "react";
import { Search, Loader2 } from "lucide-react";
import { SearchResults } from "./SearchResults";
import { searchPlaces, type SearchResult } from "../services/searchService";
import { isMapLink, placeFromLink } from "../services/mapLinks";
import { NEARBY_CATEGORIES, type NearbyCategory } from "../services/placeService";
import { categoryStyle } from "../utils/categoryStyle";

interface SearchSheetProps {
  onSearch: (location: SearchResult) => void;
  /** Search in and around here first (the middle of the map). */
  near?: [number, number] | null;
  /** List places of a kind (restaurants, petrol…) on the map. */
  onCategory?: (category: NearbyCategory) => void;
}

const DEBOUNCE_MS = 500;

export function SearchSheet({ onSearch, near, onCategory }: SearchSheetProps) {
  // Read when a search starts, so moving the map doesn't search again.
  const nearRef = useRef(near);
  nearRef.current = near;
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;
  const inputRef = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  // Query that should be searched right now (set by debounce or submit).
  const [activeQuery, setActiveQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // A pasted map link or coordinates: show its address, look it up and pin it.
  const [readingLink, setReadingLink] = useState(false);
  const [linkNote, setLinkNote] = useState<string | null>(null);
  const linkAbort = useRef<AbortController | null>(null);
  // The address from a link, while it's being looked up (not searched as typed).
  const linkAddress = useRef<string | null>(null);
  useEffect(() => () => linkAbort.current?.abort(), []);
  const openLink = (text: string) => {
    linkAbort.current?.abort();
    const controller = new AbortController();
    linkAbort.current = controller;
    setReadingLink(true);
    setFailed(null);
    setResults([]);
    let address: string | null = null;
    placeFromLink(text, nearRef.current, controller.signal, (a) => {
      address = a;
      linkAddress.current = a;
      setQuery(a);
    })
      .then((place) => {
        if (controller.signal.aborted) return;
        if (place) {
          onSearchRef.current(place);
          return;
        }
        if (address) {
          // Show what the address search finds, to pick from.
          linkAddress.current = null;
          setActiveQuery(address);
          setLinkNote("Couldn't pin that exact address. Pick it below, or shorten the address.");
        } else {
          setFailed("That link doesn't show a place.");
        }
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        console.error("Map link failed:", error);
        setFailed(navigator.onLine ? "Couldn't open that link. Try again in a moment." : "You're offline. Map links need a connection to open.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setReadingLink(false);
      });
  };

  const handleChange = (value: string) => {
    setQuery(value);
    setLinkNote(null);
    linkAddress.current = null;
    if (isMapLink(value)) openLink(value);
    else if (readingLink) {
      linkAbort.current?.abort();
      setReadingLink(false);
    }
  };

  // Debounce typing into activeQuery.
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || isMapLink(trimmed) || trimmed === linkAddress.current) {
      setActiveQuery("");
      return;
    }
    const timer = setTimeout(() => setActiveQuery(trimmed), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  // Run the search; ignore stale responses.
  useEffect(() => {
    if (!activeQuery) {
      setResults([]);
      setIsLoading(false);
      return;
    }
    let cancelled = false;
    setIsLoading(true);
    setFailed(null);
    searchPlaces(activeQuery, nearRef.current, (r) => {
      // Nearby results first; the wider search keeps going.
      if (!cancelled) {
        setResults(r);
        setIsLoading(false);
      }
    })
      .then((r) => {
        if (!cancelled) setResults(r);
      })
      .catch((error) => {
        console.error("Search failed:", error);
        if (!cancelled) {
          setResults([]);
          setFailed(navigator.onLine ? "Search isn't answering. Try again in a moment." : "You're offline. Search needs a connection; searches you've made recently still work.");
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeQuery]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (trimmed) setActiveQuery(trimmed);
  };

  const handleSelectResult = (result: SearchResult) => {
    onSearch(result);
    setQuery(result.name);
    setActiveQuery("");
    setResults([]);
  };

  return (
    <div className="flex flex-col h-full">
      <form onSubmit={handleSubmit} className="mt-2 mb-4">
        <div className="relative">
          <Search className="absolute left-4 top-1/2 transform -translate-y-1/2  text-gray-400 w-5 h-5" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => handleChange(e.target.value)}
            placeholder="Search, or paste a map link"
            className="w-full px-4 py-3 pl-12 pr-12 bg-gray-100 border-0 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-base"
          />
          {(isLoading || readingLink) && (
            <Loader2 className="absolute right-4 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400 animate-spin" />
          )}
        </div>
      </form>
      {(failed ?? linkNote) && (
        <p role="alert" className="mt-2 text-sm text-[#9a6700]">
          {failed ?? linkNote}
        </p>
      )}
      {onCategory && !query.trim() && (
        <section aria-label="Find nearby" className="mb-4">
          <h3 className="mb-2 text-sm font-medium text-gray-500">Find nearby</h3>
          <div className="grid grid-cols-2 gap-2">
            {NEARBY_CATEGORIES.map((c) => {
              const { color, Icon } = categoryStyle(c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onCategory(c)}
                  className="flex items-center gap-2.5 rounded-xl border border-gray-200 px-3 py-2.5 text-left text-sm font-medium text-gray-900 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500"
                >
                  <Icon aria-hidden className="h-5 w-5 flex-shrink-0" style={{ color }} strokeWidth={2.25} />
                  {c.label}
                </button>
              );
            })}
          </div>
        </section>
      )}
      <SearchResults
        results={results}
        onSelectResult={handleSelectResult}
        isLoading={isLoading}
      />
    </div>
  );
}
