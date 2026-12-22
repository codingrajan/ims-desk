// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Offline-JSON serializer (04 §3 "offline-JSON serializer", PRD F5) — the
 * file the CA loads into the GSTN IMS Offline Tool.
 *
 * D-050: the Offline Tool's real schema has never been observed (S1 did not
 * run, `docs/ims-desk/evidence/m1/offline-tool-roundtrip.md`). This module
 * therefore targets a PROVISIONAL schema, declared here as
 * `SCHEMA_STATUS = 'UNVERIFIED'`, derived only from the IMS JSON shapes the
 * checked-in portal fixtures already use (`fixtures/ims-desk/portal/*`):
 * top-level `gstin` / `return_period` / `records`, sections `b2b` / `cdnr` /
 * `eco`, record keys `ctin` / `inum` / `idt` / `val`, and for notes
 * `nt[].{ntnum, ntdt, ntty, val}`. Two keys are not in those fixtures, and
 * both are stated rather than hidden:
 *   - `_schema_status` — the D-050 label, embedded in the file itself;
 *   - `action` — the one datum an actions file exists to carry; its values
 *     are the kernel's own action names (`accept` / `reject` / `pend`,
 *     kernel/machine.ts `ImsAction`), not a guess at the tool's spelling.
 * No other field is invented: no reason text, no timestamp, no schema
 * version string. When S1 records a real round-trip, this file is the one
 * place that changes (diff against the tool's own file, then drop the label).
 *
 * Determinism: the output depends only on the decided rows, never on input
 * order or the clock, so an unchanged period re-exports byte-identically
 * (05-export.html: "identical state produces an identical file").
 */
import { sha256Hex } from "@/kernel/audit";
import type { DocState, ImsAction } from "@/kernel/machine";
import type { DocType, PortalDocument } from "./types";

export const SCHEMA_STATUS = "UNVERIFIED" as const;
export const SCHEMA_STATUS_TEXT =
  "UNVERIFIED — not yet round-tripped through the GSTN IMS Offline Tool" as const;

/** One IMS-side document and its kernel state. */
export interface ExportRow {
  doc: PortalDocument;
  state: DocState;
}

export interface ExportInput {
  /** The recipient (client) GSTIN — the fixture files' top-level `gstin`. */
  gstin: string;
  /** "YYYY-MM"; written as the fixtures' `return_period` "MMYYYY". */
  taxPeriod: string;
  rows: ExportRow[];
}

export type ActionTally = Record<ImsAction, number>;

export interface ActionCounts extends ActionTally {
  total: number;
  byDocType: Record<DocType, ActionTally>;
}

export interface OfflineExport {
  fileName: string;
  /** The exact file text (UTF-8), trailing newline included. */
  json: string;
  counts: ActionCounts;
  /** IMS documents not in the file: undecided (`open`) and deemed by GSTN (not the CA's to send). */
  omitted: { open: number; deemed: number };
}

const ACTION_OF: Partial<Record<DocState, ImsAction>> = {
  accepted: "accept",
  rejected: "reject",
  pending: "pend",
};

const DOC_TYPES: DocType[] = [
  "b2b_invoice",
  "debit_note",
  "credit_note",
  "isd_invoice",
  "isd_credit_note",
  "eco_document",
];

/** Sections the IMS acts on. Imports (impg/impgsez) and ISD are excluded before matching. */
type ActionSection = "b2b" | "cdnr" | "eco";

function sectionOf(doc: PortalDocument): ActionSection | null {
  const s = doc.section;
  if (s === "b2b" || s === "cdnr" || s === "eco") return s;
  if (s !== undefined) return null;
  if (doc.docType === "credit_note" || doc.docType === "debit_note") return "cdnr";
  if (doc.docType === "eco_document") return "eco";
  if (doc.docType === "b2b_invoice") return "b2b";
  return null;
}

const paise = (n: number) => Math.round(n * 100) / 100;

/** The fixtures' `val`: taxable plus every tax head, over the rate-wise lines. */
function docValue(doc: PortalDocument): number {
  return paise(doc.ims.reduce((s, l) => s + l.taxableValue + l.igst + l.cgst + l.sgst + l.cess, 0));
}

/** ISO yyyy-mm-dd → the fixtures' dd-mm-yyyy. */
function portalDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}-${m}-${y}`;
}

/** "2026-08" → "082026" (the fixtures' `return_period`). */
export function returnPeriod(taxPeriod: string): string {
  const [y, m] = taxPeriod.split("-");
  return `${m}${y}`;
}

export function exportFileName(gstin: string, taxPeriod: string): string {
  return `ims-actions-${gstin}-${returnPeriod(taxPeriod)}.json`;
}

const byKeys =
  <T>(...keys: Array<(t: T) => string>) =>
  (a: T, b: T) => {
    for (const k of keys) {
      const x = k(a);
      const y = k(b);
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  };

function emptyTally(): ActionTally {
  return { accept: 0, reject: 0, pend: 0 };
}

export function buildOfflineExport(input: ExportInput): OfflineExport {
  const counts: ActionCounts = {
    ...emptyTally(),
    total: 0,
    byDocType: Object.fromEntries(DOC_TYPES.map((t) => [t, emptyTally()])) as Record<
      DocType,
      ActionTally
    >,
  };
  const omitted = { open: 0, deemed: 0 };

  type Inv = { ctin: string; inum: string; idt: string; val: number; action: ImsAction };
  type Note = { ntnum: string; ntdt: string; ntty: "C" | "D"; val: number; action: ImsAction };
  const b2b: Inv[] = [];
  const eco: Inv[] = [];
  const notes = new Map<string, Note[]>();

  for (const { doc, state } of input.rows) {
    const section = sectionOf(doc);
    if (section === null) continue;
    if (state === "open" || state === "deemed") {
      omitted[state]++;
      continue;
    }
    const action = ACTION_OF[state];
    if (!action) continue;
    counts[action]++;
    counts.total++;
    counts.byDocType[doc.docType][action]++;

    const ctin = doc.supplierGstin ?? "";
    if (section === "cdnr") {
      const list = notes.get(ctin) ?? [];
      list.push({
        ntnum: doc.invoiceNo,
        ntdt: portalDate(doc.docDate),
        ntty: doc.docType === "credit_note" ? "C" : "D",
        val: docValue(doc),
        action,
      });
      notes.set(ctin, list);
    } else {
      (section === "b2b" ? b2b : eco).push({
        ctin,
        inum: doc.invoiceNo,
        idt: portalDate(doc.docDate),
        val: docValue(doc),
        action,
      });
    }
  }

  const invOrder = byKeys<Inv>(
    (r) => r.ctin,
    (r) => r.inum,
    (r) => r.idt,
  );
  const noteOrder = byKeys<Note>(
    (r) => r.ntnum,
    (r) => r.ntdt,
    (r) => r.ntty,
  );
  const cdnr = [...notes.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([ctin, nt]) => ({ ctin, nt: [...nt].sort(noteOrder) }));

  const file = {
    _schema_status: SCHEMA_STATUS_TEXT,
    gstin: input.gstin,
    return_period: returnPeriod(input.taxPeriod),
    records: {
      b2b: b2b.sort(invOrder),
      cdnr,
      eco: eco.sort(invOrder),
    },
  };

  return {
    fileName: exportFileName(input.gstin, input.taxPeriod),
    json: `${JSON.stringify(file, null, 2)}\n`,
    counts,
    omitted,
  };
}

/** sha256 hex over the file's exact text — the `exports.content_hash` column. */
export function exportContentHash(json: string): Promise<string> {
  return sha256Hex(json);
}
