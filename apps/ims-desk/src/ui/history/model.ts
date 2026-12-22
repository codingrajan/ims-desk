// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The period timeline's view model (S17; 02-ux.md S7 History / audit):
 * one row per import batch and per audit event — who, action, doc, reason,
 * time in IST — plus the action filter. Pure; the screen and the audit CSV
 * both read these rows, so what is shown is what is exported.
 */
import type { PeriodHistoryEntry } from "@/store/types";

export type HistoryFilter =
  | "all"
  | "import"
  | "accept"
  | "reject"
  | "pend"
  | "deem"
  | "reopen"
  | "export"
  | "other";

export const HISTORY_FILTERS: ReadonlyArray<{ key: HistoryFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "import", label: "Imports" },
  { key: "accept", label: "Accepted" },
  { key: "reject", label: "Rejected" },
  { key: "pend", label: "Pending" },
  { key: "deem", label: "Deemed" },
  { key: "reopen", label: "Reopened" },
  { key: "export", label: "Exports" },
  { key: "other", label: "Other" },
];

/** Kernel audit actions (kernel/machine.ts `AuditAction`, plus `export`) → filter + label. */
const ACTION: Record<string, { filter: HistoryFilter; label: string }> = {
  approve: { filter: "accept", label: "Accepted" },
  reject: { filter: "reject", label: "Rejected" },
  return: { filter: "pend", label: "Pending" },
  deem: { filter: "deem", label: "Deemed accepted" },
  "ims:supersede": { filter: "reopen", label: "Reopened on a changed re-import" },
  export: { filter: "export", label: "Exported" },
};

const BATCH_LABEL: Record<string, string> = { register: "register", ims: "IMS", "2b": "GSTR-2B" };

export interface TimelineRow {
  key: string;
  at: string;
  timeIst: string;
  filter: HistoryFilter;
  action: string;
  who: string;
  /** "Supplier · invoice no", or the subject id when the document is gone. */
  doc: string;
  supplierName: string;
  supplierGstin: string;
  invoiceNo: string;
  fromState: string;
  toState: string;
  reason: string;
  /** The event's `this_hash` (the audit chain link), or the batch's source fingerprint. */
  hash: string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const IST_OFFSET_MS = (5 * 60 + 30) * 60_000;

/** "11 Sep 2026, 14:05 IST" — IST is a fixed +5:30, no DST (email/ist.ts). */
export function formatIst(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const d = new Date(t + IST_OFFSET_MS);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm} IST`;
}

export function timelineRows(entries: ReadonlyArray<PeriodHistoryEntry>): TimelineRow[] {
  return entries.map((e) => {
    if (e.kind === "import") {
      const n = e.batch.documents;
      return {
        key: `import:${e.batch.id}`,
        at: e.at,
        timeIst: formatIst(e.at),
        filter: "import",
        action: `Imported ${BATCH_LABEL[e.batch.kind] ?? e.batch.kind} · ${n} document${n === 1 ? "" : "s"}`,
        who: "—",
        doc: "",
        supplierName: "",
        supplierGstin: "",
        invoiceNo: "",
        fromState: "",
        toState: "",
        reason: "",
        hash: e.batch.sourceFingerprint,
      };
    }
    const ev = e.event;
    const a = ACTION[ev.action] ?? { filter: "other" as const, label: ev.action };
    const d = e.document;
    const doc = d
      ? [d.supplierName, d.invoiceNo].filter((s): s is string => !!s).join(" · ")
      : ev.subject_id;
    return {
      key: `event:${ev.id}`,
      at: e.at,
      timeIst: formatIst(e.at),
      filter: a.filter,
      action: a.label,
      who: ev.actor_name,
      doc,
      supplierName: d?.supplierName ?? "",
      supplierGstin: d?.supplierGstin ?? "",
      invoiceNo: d?.invoiceNo ?? "",
      fromState: ev.from_state ?? "",
      toState: ev.to_state ?? "",
      reason: ev.reason ?? "",
      hash: ev.this_hash,
    };
  });
}

export function filterRows(rows: ReadonlyArray<TimelineRow>, f: HistoryFilter): TimelineRow[] {
  return f === "all" ? [...rows] : rows.filter((r) => r.filter === f);
}

export function filterCounts(rows: ReadonlyArray<TimelineRow>): Record<HistoryFilter, number> {
  const out = Object.fromEntries(HISTORY_FILTERS.map((f) => [f.key, 0])) as Record<
    HistoryFilter,
    number
  >;
  out.all = rows.length;
  for (const r of rows) out[r.filter]++;
  return out;
}
