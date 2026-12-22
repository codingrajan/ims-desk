// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Rule-trace formatting (S5). The register is the worklist mockup's:
 * "books 84,200.00 against IMS 84,200.40", Indian digit grouping,
 * U+2212 minus on signed deltas. SYNTHETIC ONLY (D-050).
 */
import { describe, expect, it } from "vitest";
import {
  buildRuleTrace,
  explainAmountDifference,
  explainHeadMismatch,
  formatDelta,
  formatInr,
} from "./trace";

describe("formatInr — Indian digit grouping", () => {
  it("groups lakhs and crores in twos after the first three", () => {
    expect(formatInr(176000)).toBe("1,76,000");
    expect(formatInr(200000)).toBe("2,00,000");
    expect(formatInr(12345678)).toBe("1,23,45,678");
    expect(formatInr(8800)).toBe("8,800");
    expect(formatInr(216)).toBe("216");
    expect(formatInr(0)).toBe("0");
  });

  it("prints paise only when asked or when the figure carries them", () => {
    expect(formatInr(84200.4)).toBe("84,200.40");
    expect(formatInr(84200, { paise: true })).toBe("84,200.00");
    expect(formatInr(0.07)).toBe("0.07");
  });

  it("formats a negative figure with a leading minus", () => {
    expect(formatInr(-1200)).toBe("-1,200");
  });
});

describe("formatDelta — the grid's signed Δ", () => {
  it("signs with + and U+2212, zero bare", () => {
    expect(formatDelta(8000)).toBe("+8,000");
    expect(formatDelta(-1200)).toBe("−1,200");
    expect(formatDelta(0)).toBe("0");
    expect(formatDelta(0.4)).toBe("+0.40");
    expect(formatDelta(200000)).toBe("+2,00,000");
  });
});

describe("explainAmountDifference", () => {
  it("reads books against IMS, paise on both sides when either has paise", () => {
    expect(explainAmountDifference(84200, 84200.4)).toBe("books 84,200.00 against IMS 84,200.40");
    expect(explainAmountDifference(46500, 45300)).toBe("books 46,500 against IMS 45,300");
  });
});

describe("explainHeadMismatch", () => {
  it("names the heads each side charges", () => {
    expect(explainHeadMismatch(8800, 0, 0, 0, 4400, 4400)).toBe(
      "Books charge IGST 8,800; IMS reports CGST 4,400 + SGST 4,400",
    );
    expect(explainHeadMismatch(0, 9000, 9000, 18000, 0, 0)).toBe(
      "Books charge CGST 9,000 + SGST 9,000; IMS reports IGST 18,000",
    );
  });
});

describe("buildRuleTrace", () => {
  it("leads with the label and joins the clauses", () => {
    expect(
      buildRuleTrace([
        { field: "label", detail: "Rule trace" },
        { field: "key", detail: "Matched on GSTIN + normalised invoice number + FY 26-27" },
        { field: "amount", detail: "every figure agrees" },
      ]),
    ).toBe(
      "Rule trace: Matched on GSTIN + normalised invoice number + FY 26-27; every figure agrees.",
    );
  });

  it("without a label is the clauses alone", () => {
    expect(buildRuleTrace([{ field: "amount", detail: "every figure agrees" }])).toBe(
      "every figure agrees.",
    );
  });

  it("refuses an empty trace — every assignment is explained", () => {
    expect(() => buildRuleTrace([])).toThrow();
  });
});
