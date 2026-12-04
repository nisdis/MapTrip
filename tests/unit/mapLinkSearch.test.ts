import { describe, expect, it } from "vitest";
import { linkSearches } from "../../src/services/mapLinks";

describe("linkSearches", () => {
  it("tries the full text, then the name with its area, then the address", () => {
    expect(linkSearches("Toit, 298, 100 Feet Rd, Indiranagar, Bengaluru, Karnataka 560038")).toEqual([
      "Toit, 298, 100 Feet Rd, Indiranagar, Bengaluru, Karnataka 560038",
      "Toit, Indiranagar, Bengaluru, Karnataka",
      "Toit, Bengaluru, Karnataka",
      "100 Feet Rd, Indiranagar, Bengaluru, Karnataka",
    ]);
  });

  it("drops plus codes", () => {
    expect(linkSearches("Chai Point, X4QR+2V Bengaluru, Karnataka")[1]).toBe("Chai Point, Bengaluru, Karnataka");
  });

  it("leaves a lone name as it is", () => {
    expect(linkSearches("Cubbon Park")).toEqual(["Cubbon Park"]);
  });
});
