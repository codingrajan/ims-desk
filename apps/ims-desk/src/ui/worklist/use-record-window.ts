// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Windowed virtualization over *records* (04-architecture.md §3's rendering
 * strategy, spec per the S8 packet — not a clause): each record is one
 * `vals` + `trace` `<tr>` pair rendered as one `<tbody>`, never windowed
 * apart from its own trace line. Row heights are measured, not assumed (a
 * plain record is ~50px, a two-line supplier name ~68px, D-028), so this
 * keeps a per-record measured-height cache with a running offset table
 * rather than a fixed item size, re-measured on font load and (S9) the
 * compact toggle.
 *
 * Implementation choice recorded here: rather than a CSS `transform` on an
 * inner track (which would force the three frozen identity columns to live
 * in a second DOM tree to stay outside that transform, per the architecture
 * note), this windower renders the visible slice as ordinary flow content
 * between two spacer `<tr>`s sized to the records scrolled past. The
 * `position: sticky` identity columns then need no special-casing at all —
 * they never sit inside a transformed ancestor, so they cannot desynchronise
 * from the body by construction, which is the property the architecture
 * note is protecting.
 *
 * Windowing engages only above `WINDOW_THRESHOLD` records — below it every
 * record renders, exactly as the architecture note specifies.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

export const WINDOW_THRESHOLD = 200;
const DEFAULT_ESTIMATE = 96;
const OVERSCAN_PX = 600;

export interface RecordWindow<T> {
  /** Records to actually render, in original order, a contiguous slice. */
  visible: T[];
  startIndex: number;
  topSpacer: number;
  bottomSpacer: number;
  /** Attach to the scrollable container (`.grid-scroll`). */
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** Call with a rendered record's measured height once mounted. */
  registerHeight: (id: string, px: number) => void;
  /** True once `id` already has a measured height — lets a row skip a fresh
   * `getBoundingClientRect()` (a forced synchronous layout) on every re-render,
   * which matters at 500 records under the <100ms filter/sort budget. */
  isMeasured: (id: string) => boolean;
  windowed: boolean;
}

export function useRecordWindow<T extends { id: string }>(records: T[]): RecordWindow<T> {
  const containerRef = useRef<HTMLDivElement>(null);
  const heights = useRef<Map<string, number>>(new Map());
  const [heightVersion, setHeightVersion] = useState(0);
  const [scroll, setScroll] = useState({ top: 0, viewport: 800 });
  const windowed = records.length > WINDOW_THRESHOLD;

  const registerHeight = (id: string, px: number) => {
    if (heights.current.get(id) === px) return;
    heights.current.set(id, px);
    setHeightVersion((v) => v + 1);
  };

  // `records` is deliberately in the deps below, even though the effect body
  // never reads it by name — a filter/sort swaps the array, and the
  // scroll/viewport measurement must re-run against the new content.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional, see above
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !windowed) return;
    const onScroll = () => setScroll({ top: el.scrollTop, viewport: el.clientHeight });
    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(onScroll);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, [windowed, records]);

  // Re-measure on font load — a fired FontFaceSet.ready invalidates the
  // estimate-based offsets computed before the real IBM Plex metrics apply.
  useLayoutEffect(() => {
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    if (!fonts) return;
    fonts.ready.then(() => setHeightVersion((v) => v + 1));
  }, []);

  // `heightVersion` is deliberately in the deps below as the measured-height
  // cache's invalidation signal (`registerHeight` mutates the `heights` ref
  // directly, which a dependency array can't see) — never read by name here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional, see above
  const offsets = useMemo(() => {
    const table = new Array<number>(records.length + 1);
    table[0] = 0;
    for (let i = 0; i < records.length; i++) {
      const h = heights.current.get(records[i].id) ?? DEFAULT_ESTIMATE;
      table[i + 1] = table[i] + h;
    }
    return table;
  }, [records, heightVersion]);

  const isMeasured = (id: string) => heights.current.has(id);

  if (!windowed) {
    return {
      visible: records,
      startIndex: 0,
      topSpacer: 0,
      bottomSpacer: 0,
      containerRef,
      registerHeight,
      isMeasured,
      windowed,
    };
  }

  const total = offsets[offsets.length - 1] ?? 0;
  const lo = Math.max(0, scroll.top - OVERSCAN_PX);
  const hi = scroll.top + scroll.viewport + OVERSCAN_PX;

  let startIndex = 0;
  while (startIndex < records.length && offsets[startIndex + 1] < lo) startIndex++;
  let endIndex = startIndex;
  while (endIndex < records.length && offsets[endIndex] < hi) endIndex++;

  const topSpacer = offsets[startIndex];
  const bottomSpacer = total - offsets[endIndex];

  return {
    visible: records.slice(startIndex, endIndex),
    startIndex,
    topSpacer,
    bottomSpacer,
    containerRef,
    registerHeight,
    isMeasured,
    windowed,
  };
}
