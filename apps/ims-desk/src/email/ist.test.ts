// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { istDateKey, istHour } from "./ist";

describe("ist.ts", () => {
  it("rolls the date key forward across the UTC midnight boundary (IST is ahead)", () => {
    // 19:00 UTC on 10 Sep = 00:30 IST on 11 Sep.
    expect(istDateKey(new Date("2026-09-10T19:00:00Z"))).toBe("2026-09-11");
    expect(istHour(new Date("2026-09-10T19:00:00Z"))).toBe(0);
  });

  it("stays on the same date well inside the IST day", () => {
    expect(istDateKey(new Date("2026-09-11T08:00:00Z"))).toBe("2026-09-11"); // 13:30 IST
    expect(istHour(new Date("2026-09-11T08:00:00Z"))).toBe(13);
  });

  it("does not roll back near the previous UTC midnight", () => {
    // 00:00 UTC on 11 Sep = 05:30 IST on 11 Sep — still the 11th, not the 10th.
    expect(istDateKey(new Date("2026-09-11T00:00:00Z"))).toBe("2026-09-11");
  });
});
