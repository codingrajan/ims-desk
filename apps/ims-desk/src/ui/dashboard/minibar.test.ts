// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { shaktiWorklist } from "@/store/fixtures.testkit";
import { getClientDashboardState } from "@/ui/dashboard/reconciliation";
import { describe, expect, it } from "vitest";
import { minibarSegments } from "./minibar";

describe("minibarSegments (D-066/F-03: three proportional segments)", () => {
  it("the Shakti row's bucket counts produce three segments in their own proportion", async () => {
    const worklist = await shaktiWorklist();
    const state = getClientDashboardState("shakti", worklist);
    const counts = state.bucketCounts;
    expect(counts).toBeDefined();
    const segments = minibarSegments(counts!);
    expect(segments).toEqual([
      { cls: "mb-matched", count: counts!.matched },
      { cls: "mb-mismatched", count: counts!.mismatched },
      { cls: "mb-notfiled", count: counts!.notFiled },
    ]);
    // Real fixture counts as of this packet's landing (drift from the
    // packet's illustrative 22:14:5 — the fixture's own numbers rule).
    expect(counts).toEqual({ matched: 7, mismatched: 14, notFiled: 5 });
  });

  it("a zero-count bucket renders no segment", () => {
    expect(minibarSegments({ matched: 10, mismatched: 0, notFiled: 3 })).toEqual([
      { cls: "mb-matched", count: 10 },
      { cls: "mb-notfiled", count: 3 },
    ]);
  });

  it("all buckets zero renders the empty bar (no segments)", () => {
    expect(minibarSegments({ matched: 0, mismatched: 0, notFiled: 0 })).toEqual([]);
  });
});
