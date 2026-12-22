// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The audit-trail CSV (05 §3 export window: "CSV: documents, chase log,
 * audit trail per period"; 02-ux S7 "CSV download"). Columns are the
 * timeline's own fields plus the chain hash, so the file carries what the
 * screen shows. Every cell passes through the one shared sanitizer (`toCsv`,
 * 05 §8) — a supplier name is data a CA did not write.
 */
import { toCsv } from "./csv";

export interface AuditCsvRow {
  timeIst: string;
  who: string;
  action: string;
  supplierName: string;
  supplierGstin: string;
  invoiceNo: string;
  fromState: string;
  toState: string;
  reason: string;
  hash: string;
}

export const AUDIT_CSV_HEADER = [
  "time_ist",
  "actor",
  "action",
  "supplier_name",
  "supplier_gstin",
  "invoice_no",
  "from_state",
  "to_state",
  "reason",
  "hash",
] as const;

export function auditCsv(rows: ReadonlyArray<AuditCsvRow>): string {
  return toCsv([
    [...AUDIT_CSV_HEADER],
    ...rows.map((r) => [
      r.timeIst,
      r.who,
      r.action,
      r.supplierName,
      r.supplierGstin,
      r.invoiceNo,
      r.fromState,
      r.toState,
      r.reason,
      r.hash,
    ]),
  ]);
}

export function auditCsvFilename(clientId: string, periodId: string): string {
  const safe = (s: string) => s.replace(/[^A-Za-z0-9-]+/g, "_");
  return `audit-${safe(clientId)}-${safe(periodId)}.csv`;
}
