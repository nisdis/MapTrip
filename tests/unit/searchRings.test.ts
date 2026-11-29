import { describe, expect, it } from "vitest";
import { distanceLabel, rankAround, ringOf, startsFurtherAway, type SearchResult } from "../../src/services/searchService";

const HERE: [number, number] = [12.97, 77.59]; // Bangalore
/** A result `km` north of HERE. */
const at = (id: number, km: number, importance: number): SearchResult => ({
  id,
  name: `P${id}`,
  displayName: `P${id}`,
  location: [HERE[0] + km / 111.2, HERE[1]],
  type: "x",
  importance,
});

describe("search rings", () => {
  it("rings are 5, 25 and 100 km, then further away", () => {
    expect([1, 5, 6, 25, 30, 100, 101].map(ringOf)).toEqual([0, 0, 1, 1, 2, 2, 3]);
  });

  it("closer rings first; inside a ring the better match first; far ones last", () => {
    const ranked = rankAround([at(1, 300, 0.9), at(2, 20, 0.2), at(3, 8, 0.6), at(4, 2, 0.1), at(5, 3, 0.4), at(6, 60, 0.9)], HERE);
    expect(ranked.map((r) => r.id)).toEqual([5, 4, 3, 2, 6, 1]);
    expect(ranked[0].distanceKm).toBeCloseTo(3, 0);
    expect(startsFurtherAway(ranked, 5)).toBe(true);
    expect(startsFurtherAway(ranked, 4)).toBe(false);
  });

  it("keeps at most 8 nearby and 3 further away, without repeats", () => {
    const many = [...Array.from({ length: 12 }, (_, i) => at(i, 1 + i, 0.5)), ...Array.from({ length: 5 }, (_, i) => at(100 + i, 500, 0.5)), at(0, 1, 0.5)];
    const ranked = rankAround(many, HERE);
    expect(ranked.filter((r) => r.distanceKm! <= 100)).toHaveLength(8);
    expect(ranked.filter((r) => r.distanceKm! > 100)).toHaveLength(3);
    expect(new Set(ranked.map((r) => r.id)).size).toBe(ranked.length);
  });

  it("distance labels", () => {
    expect(distanceLabel(0.43)).toBe("430 m");
    expect(distanceLabel(4.24)).toBe("4.2 km");
    expect(distanceLabel(35.4)).toBe("35 km");
    expect(distanceLabel(1240)).toBe("1,240 km");
  });
});
