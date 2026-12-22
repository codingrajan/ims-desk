// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The export screen's data (S11): the IMS-side documents behind a stored
 * worklist and their kernel states, read through the `Store` only. Shared
 * by the screen and the golden-hash test, so the file a CA downloads and
 * the file the test hashes are built by one function.
 */
import { type ExportRow, type OfflineExport, buildOfflineExport } from "@/engine/serialize";
import type { Tieout } from "@/engine/tieout";
import type { DocState } from "@/kernel/machine";
import type { Worklist } from "@/store/documents";
import type { StoredDocument } from "@/store/types";

type GetDocument = (id: string) => Promise<StoredDocument | null>;

/** Parallel to `worklist.reconciliation.results`: the IMS document's state, or null when the row has none. */
export async function imsStates(
  worklist: Worklist,
  getDocument: GetDocument,
): Promise<Array<DocState | null>> {
  const cache = new Map<string, DocState | null>();
  const out: Array<DocState | null> = [];
  for (const ids of worklist.docIds) {
    if (!ids.ims) {
      out.push(null);
      continue;
    }
    if (!cache.has(ids.ims)) cache.set(ids.ims, (await getDocument(ids.ims))?.state ?? null);
    out.push(cache.get(ids.ims) ?? null);
  }
  return out;
}

/** Which source GSTR-3B 4B(1) was read from, as the tie-out row states it (S11b, D-057). */
export function b1SourceLabel(t: Pick<Tieout, "b1Source" | "b1PortalFallback">): string {
  if (t.b1Source === "portal") {
    return "from the portal's s.17(5) marker — map an eligibility column to use your own";
  }
  if (t.b1PortalFallback === 0) return "from your register";
  const rows = t.b1PortalFallback === 1 ? "1 row" : `${t.b1PortalFallback} rows`;
  return `from your register · ${rows} not in your register from the portal's s.17(5) marker`;
}

/** One row per IMS document (a document never appears twice, whatever the pairing). */
export function exportRows(worklist: Worklist, states: Array<DocState | null>): ExportRow[] {
  const seen = new Set<string>();
  const rows: ExportRow[] = [];
  worklist.reconciliation.results.forEach((r, i) => {
    const id = worklist.docIds[i]?.ims;
    const state = states[i];
    if (!id || !r.ims || !state || seen.has(id)) return;
    seen.add(id);
    rows.push({ doc: r.ims, state });
  });
  return rows;
}

export async function buildExportFromStore(input: {
  worklist: Worklist;
  getDocument: GetDocument;
  gstin: string;
  taxPeriod: string;
}): Promise<{ file: OfflineExport; states: Array<DocState | null> }> {
  const states = await imsStates(input.worklist, input.getDocument);
  const file = buildOfflineExport({
    gstin: input.gstin,
    taxPeriod: input.taxPeriod,
    rows: exportRows(input.worklist, states),
  });
  return { file, states };
}
