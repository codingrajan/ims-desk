// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Portal-JSON normalizer — IMS vs 2B schema detection, version guard.
 * 04-architecture.md §3: "portal-JSON normalizer (IMS vs 2B schema detection,
 * version guard)".
 *
 * SYNTHETIC SCHEMA. No real 2B / IMS-dashboard download has been read
 * (D-050); the shape read here is the one fixtures/ims-desk/portal/* carry
 * (see fixtures/ims-desk/README.md), distinguished by a `schema`
 * discriminator per D-021 F1 "reject unknown schema versions". No field
 * beyond those fixtures is read.
 *
 * Each record becomes a header + one TaxLine per `itms[]` entry (D-032).
 */

import type { DocType, PortalDocument, PortalSchemaKind, PortalSection, TaxLine } from "./types";

export class UnknownPortalSchemaError extends Error {
  constructor(public readonly schemaVersionSeen: string | undefined) {
    super(
      schemaVersionSeen
        ? `unrecognised portal JSON schema version: ${schemaVersionSeen}`
        : "portal JSON has no schema-version field",
    );
    this.name = "UnknownPortalSchemaError";
  }
}

/**
 * A readable download of the wrong kind — the §S2 rejection drawn in
 * design/ims-desk/mockups/03-import.html: names what was expected against
 * what was found; nothing is imported.
 */
export class PortalSchemaMismatchError extends Error {
  readonly title: string;
  constructor(
    public readonly found: string,
    public readonly expected: string[],
    reason: string,
  ) {
    super(
      `This looks like ${found}. Expected the ${expected.join(", or ")} from the 14th. ${reason} Nothing was imported and no row was changed.`,
    );
    this.title = `This looks like ${found}`;
    this.name = "PortalSchemaMismatchError";
  }
}

/** A record inside a recognised download that cannot be read; `path` names it, e.g. `b2b[3]`. */
export class PortalRecordError extends Error {
  constructor(
    public readonly path: string,
    detail: string,
  ) {
    super(`portal record ${path}: ${detail}`);
    this.name = "PortalRecordError";
  }
}

export interface PortalParseResult {
  kind: PortalSchemaKind;
  schemaVersion: string;
  documents: PortalDocument[];
}

export interface PortalParseOptions {
  /**
   * The invoice-number matching key. Defaults to identity until normalize.ts
   * `normalizeInvoiceNumber` (S3) lands; the caller passes it so both sides
   * share one key.
   */
  normalizeInvoiceNo?: (raw: string) => string;
}

const KNOWN_VERSIONS: Record<string, PortalSchemaKind> = {
  "ims_dashboard_v2.1": "ims_dashboard",
  gstr2b_v1: "gstr2b",
};

const EXPECTED = ["IMS dashboard JSON (schema v2.1)", "GSTR-2B JSON"];

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Distinguish an IMS-dashboard export from a generated GSTR-2B export. */
export function detectPortalSchema(json: unknown): PortalSchemaKind {
  const seen = isObject(json) && typeof json.schema === "string" ? json.schema : undefined;
  if (seen === undefined) throw new UnknownPortalSchemaError(undefined);
  const kind = KNOWN_VERSIONS[seen];
  if (kind) return kind;
  if (seen.startsWith("gstr2a")) {
    throw new PortalSchemaMismatchError(
      "GSTR-2A",
      EXPECTED,
      "2A is the supplier-side view: it carries no IMS action state, so no row in it can be accepted, rejected or pended.",
    );
  }
  throw new UnknownPortalSchemaError(seen);
}

/** "DD-MM-YYYY" → ISO "YYYY-MM-DD". */
function isoDate(raw: unknown, path: string): string {
  const m = typeof raw === "string" ? /^(\d{2})-(\d{2})-(\d{4})$/.exec(raw) : null;
  if (!m) throw new PortalRecordError(path, `date ${JSON.stringify(raw)} is not DD-MM-YYYY`);
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function text(raw: unknown, field: string, path: string): string {
  if (typeof raw !== "string" || raw === "") {
    throw new PortalRecordError(path, `missing ${field}`);
  }
  return raw;
}

function amount(raw: unknown, field: string, path: string): number {
  if (raw === undefined) return 0;
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    throw new PortalRecordError(path, `${field} ${JSON.stringify(raw)} is not a number`);
  }
  return raw;
}

function lines(rec: Record<string, unknown>, pos: string, path: string): TaxLine[] {
  const itms = rec.itms;
  if (!Array.isArray(itms) || itms.length === 0) throw new PortalRecordError(path, "no itms[]");
  return itms.map((it, i) => {
    const p = `${path}.itms[${i}]`;
    const det = isObject(it) ? it.itm_det : undefined;
    if (!isObject(det)) throw new PortalRecordError(p, "no itm_det");
    if (typeof det.rt !== "number") throw new PortalRecordError(p, "no rt");
    return {
      rate: det.rt,
      taxableValue: amount(det.txval, "txval", p),
      igst: amount(det.iamt, "iamt", p),
      cgst: amount(det.camt, "camt", p),
      sgst: amount(det.samt, "samt", p),
      cess: amount(det.csamt, "csamt", p),
      placeOfSupply: pos,
    };
  });
}

/**
 * The synthetic schema carries `itc_eligible` / `blocked_17_5` on b2b and eco
 * records only; a record in another section is read as available and not
 * blocked (its presence in the download is the availability).
 */
function flags(
  rec: Record<string, unknown>,
): Pick<PortalDocument, "itcEligible" | "blockedUnder17_5"> {
  return {
    itcEligible: rec.itc_eligible !== false,
    blockedUnder17_5: rec.blocked_17_5 === true,
  };
}

function records(
  sections: Record<string, unknown>,
  name: PortalSection,
): Record<string, unknown>[] {
  const raw = sections[name];
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new PortalRecordError(name, "section is not an array");
  return raw.map((r, i) => {
    if (!isObject(r)) throw new PortalRecordError(`${name}[${i}]`, "not an object");
    return r;
  });
}

/**
 * Parse and normalize a portal JSON payload. Throws UnknownPortalSchemaError
 * for a schema-version this build does not recognise (PRD F1: "reject
 * unknown schema versions with a readable error naming the version seen"),
 * PortalSchemaMismatchError for a GSTR-2A download, PortalRecordError for an
 * unreadable record. All-or-nothing: a throw imports nothing.
 */
export function parsePortalJson(
  json: unknown,
  options: PortalParseOptions = {},
): PortalParseResult {
  const kind = detectPortalSchema(json);
  const root = json as Record<string, unknown>;
  const container =
    kind === "gstr2b" ? (root.data as Record<string, unknown>)?.docdata : root.records;
  if (!isObject(container)) {
    throw new PortalRecordError(kind === "gstr2b" ? "data.docdata" : "records", "missing");
  }
  const norm = options.normalizeInvoiceNo ?? ((raw: string) => raw);
  const documents: PortalDocument[] = [];

  const push = (
    section: PortalSection,
    docType: DocType,
    supplierGstin: string | null,
    invoiceNo: string,
    docDate: string,
    rec: Record<string, unknown>,
    path: string,
  ) => {
    const pos = typeof rec.pos === "string" ? rec.pos : "";
    documents.push({
      supplierGstin,
      invoiceNo,
      invoiceNoNorm: norm(invoiceNo),
      docDate,
      docType,
      ims: lines(rec, pos, path),
      ...flags(rec),
      source: kind,
      section,
    });
  };

  for (const section of ["b2b", "eco"] as const) {
    records(container, section).forEach((r, i) => {
      const path = `${section}[${i}]`;
      push(
        section,
        section === "b2b" ? "b2b_invoice" : "eco_document",
        text(r.ctin, "ctin", path),
        text(r.inum, "inum", path),
        isoDate(r.idt, path),
        r,
        path,
      );
    });
  }

  records(container, "cdnr").forEach((r, i) => {
    const ctin = text(r.ctin, "ctin", `cdnr[${i}]`);
    if (!Array.isArray(r.nt)) throw new PortalRecordError(`cdnr[${i}]`, "no nt[]");
    r.nt.forEach((n, j) => {
      const path = `cdnr[${i}].nt[${j}]`;
      if (!isObject(n)) throw new PortalRecordError(path, "not an object");
      if (n.ntty !== "C" && n.ntty !== "D") {
        throw new PortalRecordError(path, `ntty ${JSON.stringify(n.ntty)} is neither C nor D`);
      }
      push(
        "cdnr",
        n.ntty === "C" ? "credit_note" : "debit_note",
        ctin,
        text(n.ntnum, "ntnum", path),
        isoDate(n.ntdt, path),
        n,
        path,
      );
    });
  });

  for (const section of ["impg", "impgsez"] as const) {
    records(container, section).forEach((r, i) => {
      const path = `${section}[${i}]`;
      push(
        section,
        "b2b_invoice",
        typeof r.ctin === "string" && r.ctin !== "" ? r.ctin : null,
        text(r.boe_num, "boe_num", path),
        isoDate(r.boe_date, path),
        r,
        path,
      );
    });
  }

  records(container, "isd").forEach((r, i) => {
    const path = `isd[${i}]`;
    push(
      "isd",
      "isd_invoice",
      text(r.ctin, "ctin", path),
      text(r.inum, "inum", path),
      isoDate(r.idt, path),
      r,
      path,
    );
  });

  return { kind, schemaVersion: root.schema as string, documents };
}
