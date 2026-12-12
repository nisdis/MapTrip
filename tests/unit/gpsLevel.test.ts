import { describe, expect, it } from "vitest";
import { gpsLevel } from "../../src/utils/gpsLevel";

describe("GPS strength", () => {
  it("goes by how close the reading is", () => {
    expect(gpsLevel("on", 5, 0)).toBe("strong");
    expect(gpsLevel("on", 10, 0)).toBe("strong");
    expect(gpsLevel("on", 25, 0)).toBe("fair");
    expect(gpsLevel("on", 80, 0)).toBe("weak");
  });
  it("is searching with no reading, or none for 15 s", () => {
    expect(gpsLevel("on", null, 0)).toBe("searching");
    expect(gpsLevel("on", 5, 16_000)).toBe("searching");
    expect(gpsLevel("on", 5, 14_000)).toBe("strong");
  });
  it("says when location is off or not allowed, whatever the last reading", () => {
    expect(gpsLevel("off", 5, 0)).toBe("off");
    expect(gpsLevel("denied", 5, 0)).toBe("denied");
  });
});
