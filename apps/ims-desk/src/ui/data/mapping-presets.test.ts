// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S11b: the eligibility column is never guessed for an unknown register — a
 * guessed column would label 4B(1) "from your register" when it is not.
 */
import { memoryKV } from "@/store/kv";
import { describe, expect, it } from "vitest";
import { DEFAULT_MAPPINGS, resolveMapping } from "./mapping-presets";

describe("resolveMapping and the optional itcEligibility column", () => {
  it("an unknown source leaves itcEligibility unset", async () => {
    const { mapping } = await resolveMapping(memoryKV(), "c1", "unknown", ["A", "B"]);
    expect(mapping.itcEligibility).toBeUndefined();
    expect(mapping.supplierGstin).toBe("A");
  });

  it("each known preset maps its own register's eligibility column", () => {
    expect(DEFAULT_MAPPINGS.tally.itcEligibility).toBe("ITC Eligibility");
    expect(DEFAULT_MAPPINGS.busy.itcEligibility).toBe("ITC Status");
    expect(DEFAULT_MAPPINGS.zoho.itcEligibility).toBe("ITC Eligibility");
  });
});
