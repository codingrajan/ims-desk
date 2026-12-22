// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S11b (D-057): the export screen names which source 4B(1) was read from.
 */
import { describe, expect, it } from "vitest";
import { b1SourceLabel } from "./model";

describe("b1SourceLabel", () => {
  it("names the register when the eligibility column is mapped", () => {
    expect(b1SourceLabel({ b1Source: "register", b1PortalFallback: 0 })).toBe("from your register");
  });

  it("says which rows had no register row and fell back to the portal marker", () => {
    expect(b1SourceLabel({ b1Source: "register", b1PortalFallback: 2 })).toBe(
      "from your register · 2 rows not in your register from the portal's s.17(5) marker",
    );
  });

  it("names the portal marker, and how to use your own, when the column is not mapped", () => {
    expect(b1SourceLabel({ b1Source: "portal", b1PortalFallback: 0 })).toBe(
      "from the portal's s.17(5) marker — map an eligibility column to use your own",
    );
  });
});
