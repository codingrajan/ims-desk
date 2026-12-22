// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Pure segment layout for the dashboard minibar (D-066/F-03, packet S27 item
 * 1): the mockup's `.mb-matched`/`.mb-mismatched`/`.mb-notfiled` markup,
 * proportional to the three bucket counts. A zero-count bucket renders no
 * segment; all-zero renders the empty bar (today's behaviour). CSS for the
 * three classes already exists in `globals.css` — this only decides which
 * segments to render and how big, `DashboardView.tsx` consumes it.
 */
export interface MinibarCounts {
  matched: number;
  mismatched: number;
  notFiled: number;
}

export interface MinibarSegment {
  cls: "mb-matched" | "mb-mismatched" | "mb-notfiled";
  count: number;
}

export function minibarSegments(counts: MinibarCounts): MinibarSegment[] {
  const all: MinibarSegment[] = [
    { cls: "mb-matched", count: counts.matched },
    { cls: "mb-mismatched", count: counts.mismatched },
    { cls: "mb-notfiled", count: counts.notFiled },
  ];
  return all.filter((s) => s.count > 0);
}
