// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import {
  computeCheckDigit,
  hasValidStructure,
  isValidGstin,
  normalizeGstin,
  panHolderType,
  validateGstin,
  withCheckDigit,
} from "./gstin";

describe("computeCheckDigit", () => {
  it("matches the published GSTN reference example (27AAPFU0939F1ZV)", () => {
    expect(computeCheckDigit("27AAPFU0939F1Z")).toBe("V");
  });

  it("rejects input that is not exactly 14 characters", () => {
    expect(() => computeCheckDigit("27AAPFU0939F1")).toThrow();
    expect(() => computeCheckDigit("27AAPFU0939F1ZZ")).toThrow();
  });

  it("rejects invalid characters", () => {
    expect(() => computeCheckDigit("27AAPFU0939F1@")).toThrow();
  });
});

describe("withCheckDigit / validateGstin round-trip", () => {
  const cases: Array<[string, string, string]> = [
    ["27", "AAPFU0939F", "1"],
    ["07", "AAACH7409R", "1"],
    ["29", "AABCU9603R", "1"],
    ["33", "AAAAA0000A", "1"],
    ["09", "BBBBB1111B", "2"],
  ];

  it.each(cases)(
    "generates a checksum-valid GSTIN for state %s / PAN %s",
    (stateCode, pan, entity) => {
      const gstin = withCheckDigit(stateCode, pan, entity);
      expect(gstin).toHaveLength(15);
      expect(hasValidStructure(gstin)).toBe(true);
      expect(isValidGstin(gstin)).toBe(true);
      expect(validateGstin(gstin)).toEqual({ valid: true });
    },
  );

  it("rejects a malformed PAN", () => {
    expect(() => withCheckDigit("27", "not-a-pan")).toThrow();
  });

  it("rejects a bad state code", () => {
    expect(() => withCheckDigit("XX", "AAPFU0939F")).toThrow();
  });
});

describe("validateGstin — the D-028 diagnosis requirement", () => {
  it("reports 'checksum_mismatch' (not 'malformed') for a structurally valid GSTIN with a flipped check digit", () => {
    const valid = withCheckDigit("27", "AAPFU0939F", "1");
    const goodDigit = valid[14];
    const wrongDigit = goodDigit === "0" ? "1" : "0";
    const tampered = valid.slice(0, 14) + wrongDigit;

    const result = validateGstin(tampered);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("checksum_mismatch");
  });

  it("reports 'malformed' for a structurally invalid string", () => {
    const result = validateGstin("not-a-gstin-at-all");
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("malformed");
  });

  it("reports 'malformed' for a real-looking but too-short string", () => {
    const result = validateGstin("27AAPFU0939F1Z");
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("malformed");
  });
});

describe("normalizeGstin", () => {
  it("trims and uppercases", () => {
    expect(normalizeGstin("  27aapfu0939f1zv  ")).toBe("27AAPFU0939F1ZV");
  });

  it("is applied before validation, so lowercase input still validates", () => {
    const gstin = withCheckDigit("27", "AAPFU0939F", "1");
    expect(isValidGstin(gstin.toLowerCase())).toBe(true);
  });
});

describe("panHolderType", () => {
  it("returns the 4th character of the PAN", () => {
    expect(panHolderType("AAPFU0939F")).toBe("F");
    expect(panHolderType("AAACH7409R")).toBe("C");
  });

  it("throws for a malformed PAN", () => {
    expect(() => panHolderType("short")).toThrow();
  });
});
