// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Tie-out test for fixtures/ims-desk (Stage 0B, M1 session-0 scope).
 *
 * This reads the GENERATED fixture files from disk (registers/*.csv,
 * portal/*.json) and re-derives every number independently of
 * fixtures/ims-desk/generate.ts's internal document list — the expected
 * values below are copied verbatim from the task brief, not from the
 * generator, so a bug in the generator has somewhere to be caught.
 *
 * Beyond gstin.ts it calls only the two real D-032 functions —
 * normalize.ts `groupRegisterLines` and match.ts `compareLines` — in the
 * multi-rate block at the end; bucket and trace behaviour on these files is
 * match.test.ts's (S5). No network, no database — pure fs + arithmetic.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { computeCheckDigit, validateGstin } from "./gstin";
import { compareLines } from "./match";
import { groupRegisterLines } from "./normalize";
import type { DocType, RegisterLine, TaxLine } from "./types";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES_ROOT = join(__dirname, "../../../../fixtures/ims-desk");
const REGISTERS_DIR = join(FIXTURES_ROOT, "registers");
const PORTAL_DIR = join(FIXTURES_ROOT, "portal");

const CLIENT_GSTIN = "07AABCS1234F1ZT";
const TAX_PERIOD_PORTAL = "082026";
const DELIBERATELY_INVALID_GSTIN = "36AAGFN2245M1ZZ";

// ---------------------------------------------------------------------------
// CSV parsing (RFC4180-ish: quoted fields, embedded commas, escaped quotes)
// ---------------------------------------------------------------------------

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (c === ",") {
      row.push(field);
      field = "";
      i++;
      continue;
    }
    if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
      continue;
    }
    field += c;
    i++;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

function readCsvRows(path: string): Array<Record<string, string>> {
  const text = readFileSync(path, "utf8");
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  return rows.map((r) => Object.fromEntries(header.map((h, idx) => [h, r[idx] ?? ""])));
}

// ---------------------------------------------------------------------------
// Field normalizers — tolerate the three presets' formatting quirks
// ---------------------------------------------------------------------------

/** DD-MM-YY / DD/MM/YYYY / DD-MM-YYYY -> ISO yyyy-mm-dd. */
function parseFlexibleDate(raw: string): string {
  const parts = raw.split(/[-/]/);
  const [d, m, yRaw] = parts;
  const y = yRaw.length === 2 ? `20${yRaw}` : yRaw;
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

/** "18" / "18%" / "0.18" / "" -> 18 / 18 / 18 / null. */
function parseRate(raw: string): number | null {
  const s = raw.trim();
  if (s === "") return null;
  if (s.endsWith("%")) return Number.parseFloat(s.slice(0, -1));
  const n = Number.parseFloat(s);
  return n < 1 ? Math.round(n * 100 * 1000) / 1000 : n;
}

/** "" -> 0; "8,370" / "1,76,000" (quoted Indian grouping) -> numeric. */
function parseAmount(raw: string): number {
  const s = raw.trim();
  if (s === "") return 0;
  return Number.parseFloat(s.replace(/,/g, ""));
}

interface NormalizedRow {
  gstin: string;
  invoiceNo: string;
  dateIso: string;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  rate: number | null;
  value: number;
  voucherType: string;
  isReverseCharge: boolean;
  itcEligibility: string;
}

type HeaderMap = Record<
  | "gstin"
  | "invoiceNo"
  | "date"
  | "taxable"
  | "igst"
  | "cgst"
  | "sgst"
  | "cess"
  | "rate"
  | "value"
  | "voucherType"
  | "rcm"
  | "itc",
  string
>;

const TALLY_MAP: HeaderMap = {
  gstin: "GST No.",
  invoiceNo: "Voucher No.",
  date: "Bill Dt.",
  taxable: "Taxable Amt",
  igst: "IGST Amt",
  cgst: "CGST Amt",
  sgst: "SGST/UTGST Amt",
  cess: "Cess Amt",
  rate: "Rate",
  value: "Invoice Value",
  voucherType: "Voucher Type",
  rcm: "Is Reverse Charge",
  itc: "ITC Eligibility",
};

const BUSY_MAP: HeaderMap = {
  gstin: "GSTIN",
  invoiceNo: "Doc No.",
  date: "Doc Date",
  taxable: "Taxable Value",
  igst: "IGST",
  cgst: "CGST",
  sgst: "SGST",
  cess: "Cess",
  rate: "Tax Rate",
  value: "Total Value",
  voucherType: "Doc Type",
  rcm: "RCM Applicable",
  itc: "ITC Status",
};

const ZOHO_MAP: HeaderMap = {
  gstin: "Vendor GSTIN",
  invoiceNo: "Bill No.",
  date: "Bill Date",
  taxable: "Taxable Amount",
  igst: "IGST Amount",
  cgst: "CGST Amount",
  sgst: "SGST Amount",
  cess: "Cess Amount",
  rate: "Tax Rate",
  value: "Invoice Total",
  voucherType: "Transaction Type",
  rcm: "Reverse Charge",
  itc: "ITC Eligibility",
};

function normalizeRow(raw: Record<string, string>, map: HeaderMap): NormalizedRow {
  return {
    gstin: raw[map.gstin] ?? "",
    invoiceNo: raw[map.invoiceNo] ?? "",
    dateIso: parseFlexibleDate(raw[map.date] ?? ""),
    taxable: parseAmount(raw[map.taxable] ?? ""),
    igst: parseAmount(raw[map.igst] ?? ""),
    cgst: parseAmount(raw[map.cgst] ?? ""),
    sgst: parseAmount(raw[map.sgst] ?? ""),
    cess: parseAmount(raw[map.cess] ?? ""),
    rate: parseRate(raw[map.rate] ?? ""),
    value: parseAmount(raw[map.value] ?? ""),
    voucherType: raw[map.voucherType] ?? "",
    isReverseCharge: (raw[map.rcm] ?? "").trim().toLowerCase() === "yes",
    itcEligibility: raw[map.itc] ?? "",
  };
}

const TALLY_CSV = join(REGISTERS_DIR, "shakti-purchase-register-aug2026-tally.csv");
const BUSY_CSV = join(REGISTERS_DIR, "shakti-purchase-register-aug2026-busy.csv");
const ZOHO_CSV = join(REGISTERS_DIR, "shakti-purchase-register-aug2026-zoho.csv");

const tallyRows = readCsvRows(TALLY_CSV).map((r) => normalizeRow(r, TALLY_MAP));
const busyRows = readCsvRows(BUSY_CSV).map((r) => normalizeRow(r, BUSY_MAP));
const zohoRows = readCsvRows(ZOHO_CSV).map((r) => normalizeRow(r, ZOHO_MAP));

// ---------------------------------------------------------------------------
// Portal JSON
// ---------------------------------------------------------------------------

interface PortalItemDet {
  txval: number;
  rt: number;
  iamt: number;
  camt: number;
  samt: number;
  csamt: number;
}
interface PortalB2bLike {
  ctin: string;
  inum: string;
  idt: string;
  val: number;
  itc_eligible?: boolean;
  blocked_17_5?: boolean;
  itms: Array<{ itm_det: PortalItemDet }>;
}
interface PortalCdnrLike {
  ctin: string;
  nt: Array<{
    ntnum: string;
    ntdt: string;
    ntty: "C" | "D";
    val: number;
    itms: Array<{ itm_det: PortalItemDet }>;
  }>;
}
interface PortalIsdLike {
  ctin: string;
  inum: string;
  idt: string;
  val: number;
  itms: Array<{ itm_det: PortalItemDet }>;
}
interface PortalImpgLike {
  boe_num: string;
  boe_date: string;
  val: number;
  itms: Array<{ itm_det: PortalItemDet }>;
}
interface PortalSections {
  b2b: PortalB2bLike[];
  cdnr: PortalCdnrLike[];
  isd: PortalIsdLike[];
  impg: PortalImpgLike[];
  eco: PortalB2bLike[];
}

function readPortalJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8"));
}

function sectionsOf(json: Record<string, unknown>): PortalSections {
  // Discriminate by schema, per docs/ims-desk/04-architecture.md §3 (detectPortalSchema).
  if (json.schema === "ims_dashboard_v2.1") {
    return json.records as unknown as PortalSections;
  }
  if (json.schema === "gstr2b_v1") {
    const data = json.data as { docdata: PortalSections };
    return data.docdata;
  }
  throw new Error(`unrecognized portal schema discriminator: ${String(json.schema)}`);
}

const IMS_DASHBOARD_PATH = join(
  PORTAL_DIR,
  `ims-dashboard-${CLIENT_GSTIN}-${TAX_PERIOD_PORTAL}.json`,
);
const GSTR2B_PATH = join(PORTAL_DIR, `gstr2b-${CLIENT_GSTIN}-${TAX_PERIOD_PORTAL}.json`);

const imsDashboardJson = readPortalJson(IMS_DASHBOARD_PATH);
const gstr2bJson = readPortalJson(GSTR2B_PATH);
const imsDashboardSections = sectionsOf(imsDashboardJson);
const gstr2bSections = sectionsOf(gstr2bJson);

function allPortalGstins(sections: PortalSections): string[] {
  return [
    ...sections.b2b.map((r) => r.ctin),
    ...sections.cdnr.map((r) => r.ctin),
    ...sections.isd.map((r) => r.ctin),
    ...sections.eco.map((r) => r.ctin),
  ].filter((g): g is string => Boolean(g));
}

function allPortalInvoiceNos(sections: PortalSections): string[] {
  return [
    ...sections.b2b.map((r) => r.inum),
    ...sections.cdnr.flatMap((r) => r.nt.map((n) => n.ntnum)),
    ...sections.isd.map((r) => r.inum),
    ...sections.impg.map((r) => r.boe_num),
    ...sections.eco.map((r) => r.inum),
  ];
}

function totalTax(det: { iamt: number; camt: number; samt: number; csamt: number }): number {
  return det.iamt + det.camt + det.samt + det.csamt;
}

function findB2bOrEco(
  sections: PortalSections,
  ctin: string,
  inum: string,
): PortalB2bLike | undefined {
  return [...sections.b2b, ...sections.eco].find((r) => r.ctin === ctin && r.inum === inum);
}

function findCdnr(
  sections: PortalSections,
  ctin: string,
  ntnum: string,
): { ctin: string; nt: PortalCdnrLike["nt"][number] } | undefined {
  for (const rec of sections.cdnr) {
    if (rec.ctin !== ctin) continue;
    const nt = rec.nt.find((n) => n.ntnum === ntnum);
    if (nt) return { ctin: rec.ctin, nt };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Test 1 — every GSTIN validates, except the one deliberate exception
// ---------------------------------------------------------------------------

describe("GSTIN validity across the whole fixture set", () => {
  const allGstins = new Set<string>([
    CLIENT_GSTIN,
    ...tallyRows.map((r) => r.gstin).filter(Boolean),
    ...busyRows.map((r) => r.gstin).filter(Boolean),
    ...zohoRows.map((r) => r.gstin).filter(Boolean),
    ...allPortalGstins(imsDashboardSections),
    ...allPortalGstins(gstr2bSections),
  ]);

  it("found a non-trivial number of distinct GSTINs to check", () => {
    expect(allGstins.size).toBeGreaterThan(20);
  });

  it("every GSTIN validates, except the single deliberate exception", () => {
    for (const gstin of allGstins) {
      if (gstin === DELIBERATELY_INVALID_GSTIN) continue;
      expect(validateGstin(gstin), `expected ${gstin} to be a valid GSTIN`).toEqual({
        valid: true,
      });
    }
  });

  it("the deliberate exception fails with checksum_mismatch, not malformed", () => {
    expect(allGstins.has(DELIBERATELY_INVALID_GSTIN)).toBe(true);
    const result = validateGstin(DELIBERATELY_INVALID_GSTIN);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe("checksum_mismatch");
  });

  it("the deliberate exception's correct check digit is 2", () => {
    expect(computeCheckDigit(DELIBERATELY_INVALID_GSTIN.slice(0, 14))).toBe("2");
  });
});

// ---------------------------------------------------------------------------
// Test 2 & 3 — arithmetic on every register row
// ---------------------------------------------------------------------------

describe("register row arithmetic (all three variants)", () => {
  const allVariants: Array<[string, NormalizedRow[]]> = [
    ["tally", tallyRows],
    ["busy", busyRows],
    ["zoho", zohoRows],
  ];

  for (const [name, rows] of allVariants) {
    it(`${name}: taxable * rate/100 equals the tax charged on every rated row`, () => {
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        if (row.rate === null) {
          expect(row.igst + row.cgst + row.sgst + row.cess, `exempt row ${row.invoiceNo}`).toBe(0);
          continue;
        }
        const expectedTax = Math.round((row.taxable * row.rate) / 100);
        const chargedTax = row.igst > 0 ? row.igst : row.cgst + row.sgst;
        expect(chargedTax, `${row.invoiceNo} at rate ${row.rate}`).toBe(expectedTax);
      }
    });

    it(`${name}: Invoice Value equals taxable + igst + cgst + sgst + cess on every row`, () => {
      for (const row of rows) {
        expect(row.value, row.invoiceNo).toBe(
          row.taxable + row.igst + row.cgst + row.sgst + row.cess,
        );
      }
    });
  }
});

// ---------------------------------------------------------------------------
// Test 4 — the 11 named documents, verbatim from the brief
// ---------------------------------------------------------------------------

interface NamedDocSpec {
  supplierName: string;
  registerGstin: string | null;
  portalGstin: string;
  invoiceNo: string;
  section: "b2b" | "cdnr";
  books: { taxable: number; igst: number; cgst: number; sgst: number; rate: number | null } | null;
  ims: { taxable: number; igst: number; cgst: number; sgst: number; rate: number };
  deltaTaxable: number | null;
  deltaTax: number | null;
}

const NAMED_DOCS: NamedDocSpec[] = [
  {
    supplierName: "Varnika Cotton Mills",
    registerGstin: "08AAFFV3345K1ZV",
    portalGstin: "08AAFFV3345K1ZV",
    invoiceNo: "INV/1765/26-27",
    section: "b2b",
    books: { taxable: 176000, igst: 8800, cgst: 0, sgst: 0, rate: 5 },
    ims: { taxable: 176000, igst: 0, cgst: 4400, sgst: 4400, rate: 5 },
    deltaTaxable: 0,
    deltaTax: 0,
  },
  {
    supplierName: "Kwality Packaging Industries",
    registerGstin: "06AAAFK7723N1Z3",
    portalGstin: "06AAAFK7723N1Z3",
    invoiceNo: "CN/0142/26-27",
    section: "cdnr",
    books: { taxable: 46500, igst: 8370, cgst: 0, sgst: 0, rate: 18 },
    ims: { taxable: 45300, igst: 8154, cgst: 0, sgst: 0, rate: 18 },
    deltaTaxable: -1200,
    deltaTax: -216,
  },
  {
    supplierName: "Deccan Chemicals Pvt Ltd",
    registerGstin: "29AABCD5567P1ZX",
    portalGstin: "29AABCD5567P1ZX",
    invoiceNo: "CN/0088/26-27",
    section: "cdnr",
    books: { taxable: 67000, igst: 12060, cgst: 0, sgst: 0, rate: 18 },
    ims: { taxable: 61500, igst: 11070, cgst: 0, sgst: 0, rate: 18 },
    deltaTaxable: -5500,
    deltaTax: -990,
  },
  {
    supplierName: "Nandivara Steel Traders",
    registerGstin: "36AAGFN2245M1Z2",
    portalGstin: DELIBERATELY_INVALID_GSTIN,
    invoiceNo: "INV/0334/26-27",
    section: "b2b",
    books: { taxable: 218900, igst: 39402, cgst: 0, sgst: 0, rate: 18 },
    ims: { taxable: 218900, igst: 39402, cgst: 0, sgst: 0, rate: 18 },
    deltaTaxable: 0,
    deltaTax: 0,
  },
  {
    supplierName: "Ekta Enterprises",
    registerGstin: "03AAEFE8891Q1ZQ",
    portalGstin: "03AAEFE8891Q1ZQ",
    invoiceNo: "INV/0456/26-27",
    section: "b2b",
    books: { taxable: 296000, igst: 53280, cgst: 0, sgst: 0, rate: 18 },
    ims: { taxable: 304000, igst: 54720, cgst: 0, sgst: 0, rate: 18 },
    deltaTaxable: 8000,
    deltaTax: 1440,
  },
  {
    supplierName: "Bharat Rubber Works",
    registerGstin: "27AAFFB2290H1ZK",
    portalGstin: "27AAFFB2290H1ZK",
    invoiceNo: "INV/0620/26-27",
    section: "b2b",
    books: { taxable: 145000, igst: 26100, cgst: 0, sgst: 0, rate: 18 },
    ims: { taxable: 145000, igst: 26100, cgst: 0, sgst: 0, rate: 18 },
    deltaTaxable: 0,
    deltaTax: 0,
  },
  {
    supplierName: "Om Sai Traders",
    registerGstin: "24AAOFO9987T1ZP",
    portalGstin: "24AAOFO9987T1ZP",
    invoiceNo: "GST-0764",
    section: "b2b",
    books: { taxable: 55400, igst: 9972, cgst: 0, sgst: 0, rate: 18 },
    ims: { taxable: 57500, igst: 10350, cgst: 0, sgst: 0, rate: 18 },
    deltaTaxable: 2100,
    deltaTax: 378,
  },
  {
    supplierName: "Kwality Packaging Industries",
    registerGstin: "06AAAFK7723N1Z3",
    portalGstin: "06AAAFK7723N1Z3",
    invoiceNo: "INV/0998/26-27",
    section: "b2b",
    books: { taxable: 28600, igst: 5148, cgst: 0, sgst: 0, rate: 18 },
    ims: { taxable: 28600, igst: 1430, cgst: 0, sgst: 0, rate: 5 },
    deltaTaxable: 0,
    deltaTax: -3718,
  },
  {
    supplierName: "Ganesh Poly Bags",
    registerGstin: null,
    portalGstin: "33AGZPG6612D1ZF",
    invoiceNo: "INV/0212/26-27",
    section: "b2b",
    books: null,
    ims: { taxable: 39900, igst: 1995, cgst: 0, sgst: 0, rate: 5 },
    deltaTaxable: null,
    deltaTax: null,
  },
  {
    supplierName: "Ramesh Traders",
    registerGstin: "07AJTPR1123H1Z2",
    portalGstin: "07AJTPR1123H1Z2",
    invoiceNo: "INV/0987/26-27",
    section: "b2b",
    books: { taxable: 62300, igst: 0, cgst: 0, sgst: 0, rate: null },
    ims: { taxable: 62300, igst: 0, cgst: 5607, sgst: 5607, rate: 18 },
    deltaTaxable: 0,
    deltaTax: 11214,
  },
  {
    supplierName: "Suryoday Coal Depot",
    registerGstin: null,
    portalGstin: "23AAFFS4477K1ZV",
    invoiceNo: "INV/0455/26-27",
    section: "b2b",
    books: null,
    ims: { taxable: 200000, igst: 36000, cgst: 0, sgst: 0, rate: 18 },
    deltaTaxable: null,
    deltaTax: null,
  },
];

function describeDocSpec(spec: NamedDocSpec): void {
  describe(`${spec.supplierName} · ${spec.invoiceNo}`, () => {
    if (spec.books && spec.registerGstin) {
      const books = spec.books;
      const registerGstin = spec.registerGstin;
      it("books side matches on all three register variants", () => {
        for (const rows of [tallyRows, busyRows, zohoRows]) {
          const row = rows.find((r) => r.gstin === registerGstin && r.invoiceNo === spec.invoiceNo);
          expect(row, `${spec.invoiceNo} missing from a register variant`).toBeDefined();
          expect(row?.taxable).toBe(books.taxable);
          expect(row?.igst).toBe(books.igst);
          expect(row?.cgst).toBe(books.cgst);
          expect(row?.sgst).toBe(books.sgst);
          expect(row?.rate).toBe(books.rate);
        }
      });
    } else {
      it("has no books-side row (in_ims_only)", () => {
        for (const rows of [tallyRows, busyRows, zohoRows]) {
          expect(rows.find((r) => r.invoiceNo === spec.invoiceNo)).toBeUndefined();
        }
      });
    }

    it("IMS side matches on both portal files", () => {
      for (const sections of [imsDashboardSections, gstr2bSections]) {
        const found =
          spec.section === "b2b"
            ? findB2bOrEco(sections, spec.portalGstin, spec.invoiceNo)
            : findCdnr(sections, spec.portalGstin, spec.invoiceNo);
        expect(found, `${spec.invoiceNo} missing from a portal file`).toBeDefined();
        const det =
          spec.section === "b2b"
            ? (found as PortalB2bLike).itms[0].itm_det
            : (found as { nt: PortalCdnrLike["nt"][number] }).nt.itms[0].itm_det;
        expect(det.txval).toBe(spec.ims.taxable);
        expect(det.iamt).toBe(spec.ims.igst);
        expect(det.camt).toBe(spec.ims.cgst);
        expect(det.samt).toBe(spec.ims.sgst);
        expect(det.rt).toBe(spec.ims.rate);
      }
    });

    if (spec.books && spec.deltaTaxable !== null && spec.deltaTax !== null) {
      const books = spec.books;
      const deltaTaxable = spec.deltaTaxable;
      const deltaTax = spec.deltaTax;
      it("delta (ims - books) matches the brief on taxable and total tax", () => {
        const booksTotalTax = books.igst + books.cgst + books.sgst;
        const imsTotalTax = spec.ims.igst + spec.ims.cgst + spec.ims.sgst;
        expect(spec.ims.taxable - books.taxable).toBeCloseTo(deltaTaxable, 2);
        expect(imsTotalTax - booksTotalTax).toBeCloseTo(deltaTax, 2);
      });
    }
  });
}

describe("the 11 named documents match the brief exactly", () => {
  for (const spec of NAMED_DOCS) describeDocSpec(spec);

  it("Nandivara's register GSTIN and portal GSTIN differ by design (the GSTIN-key failure)", () => {
    const nandivara = NAMED_DOCS.find((d) => d.supplierName === "Nandivara Steel Traders");
    expect(nandivara?.registerGstin).toBe("36AAGFN2245M1Z2");
    expect(nandivara?.portalGstin).toBe(DELIBERATELY_INVALID_GSTIN);
    expect(nandivara?.registerGstin).not.toBe(nandivara?.portalGstin);
  });
});

// ---------------------------------------------------------------------------
// Test 4b — the rows 02-worklist.html draws beyond the 11 (S5), verbatim from
// the mockup, so every drawn worklist row has a fixture behind it
// ---------------------------------------------------------------------------

const MOCKUP_ROW_DOCS: NamedDocSpec[] = [
  {
    supplierName: "Trimurti Polymers Pvt Ltd",
    registerGstin: "09AAECT2211Q1Z3",
    portalGstin: "09AAECT2211Q1Z3",
    invoiceNo: "INV/1120/26-27",
    section: "b2b",
    books: { taxable: 84200, igst: 15156, cgst: 0, sgst: 0, rate: 18 },
    ims: { taxable: 84200.4, igst: 15156.07, cgst: 0, sgst: 0, rate: 18 },
    deltaTaxable: 0.4,
    deltaTax: 0.07,
  },
  {
    supplierName: "Deccan Chemicals Pvt Ltd",
    registerGstin: "29AABCD5567P1ZX",
    portalGstin: "29AABCD5567P1ZX",
    invoiceNo: "DCP/0451/26-27",
    section: "b2b",
    books: { taxable: 30000, igst: 5400, cgst: 0, sgst: 0, rate: 18 },
    ims: { taxable: 30000, igst: 5400, cgst: 0, sgst: 0, rate: 18 },
    deltaTaxable: 0,
    deltaTax: 0,
  },
  {
    supplierName: "Ganesh Flour Mills",
    registerGstin: "07AABFG4455H1ZI",
    portalGstin: "07AABFG4455H1ZI",
    invoiceNo: "GFM/0263/26-27",
    section: "b2b",
    books: { taxable: 48750, igst: 0, cgst: 0, sgst: 0, rate: null },
    ims: { taxable: 48750, igst: 0, cgst: 0, sgst: 0, rate: 0 },
    deltaTaxable: 0,
    deltaTax: 0,
  },
  {
    supplierName: "Metro Auto Components Pvt Ltd",
    registerGstin: "27AABCM8812J1ZA",
    portalGstin: "27AABCM8812J1ZA",
    invoiceNo: "DN/0031/26-27",
    section: "cdnr",
    books: { taxable: 88000, igst: 15840, cgst: 0, sgst: 0, rate: 18 },
    ims: { taxable: 92400, igst: 16632, cgst: 0, sgst: 0, rate: 18 },
    deltaTaxable: 4400,
    deltaTax: 792,
  },
  {
    supplierName: "Rajdhani Interiors & Works",
    registerGstin: "07AAGFR8890P1Z6",
    portalGstin: "07AAGFR8890P1Z6",
    invoiceNo: "RIW/0212/26-27",
    section: "b2b",
    books: { taxable: 270000, igst: 0, cgst: 24300, sgst: 24300, rate: 18 },
    ims: { taxable: 270000, igst: 0, cgst: 24300, sgst: 24300, rate: 18 },
    deltaTaxable: 0,
    deltaTax: 0,
  },
];

describe("the further worklist rows drawn in 02-worklist.html match it exactly (S5)", () => {
  for (const spec of MOCKUP_ROW_DOCS) describeDocSpec(spec);
});

// ---------------------------------------------------------------------------
// Test 5 — the three register variants describe the same set of documents
// ---------------------------------------------------------------------------

describe("register variants are the same document set", () => {
  function tuples(rows: NormalizedRow[]): string[] {
    return rows
      .map((r) =>
        JSON.stringify([r.gstin, r.invoiceNo, r.taxable, r.igst + r.cgst + r.sgst + r.cess]),
      )
      .sort();
  }

  it("tally, busy and zoho have the same row count", () => {
    expect(busyRows.length).toBe(tallyRows.length);
    expect(zohoRows.length).toBe(tallyRows.length);
  });

  it("tally, busy and zoho carry the same (gstin, invoice no, taxable, total tax) tuples", () => {
    const tallyTuples = tuples(tallyRows);
    expect(tuples(busyRows)).toEqual(tallyTuples);
    expect(tuples(zohoRows)).toEqual(tallyTuples);
  });
});

// ---------------------------------------------------------------------------
// Test 6 — portal vs register: not-filed rows absent from portal
// ---------------------------------------------------------------------------

describe("portal JSON vs register: presence and absence", () => {
  const NOT_FILED_INVOICE_NOS = ["VMI/0334", "RKF/0087", "SPP/0456", "PET/0678", "GGC/0789"];

  it("the not-filed rows are present in the register", () => {
    for (const invoiceNo of NOT_FILED_INVOICE_NOS) {
      expect(
        tallyRows.find((r) => r.invoiceNo === invoiceNo),
        invoiceNo,
      ).toBeDefined();
    }
  });

  it("the not-filed rows are absent from both portal files", () => {
    const imsInvoiceNos = new Set(allPortalInvoiceNos(imsDashboardSections));
    const gstr2bInvoiceNos = new Set(allPortalInvoiceNos(gstr2bSections));
    for (const invoiceNo of NOT_FILED_INVOICE_NOS) {
      expect(imsInvoiceNos.has(invoiceNo), invoiceNo).toBe(false);
      expect(gstr2bInvoiceNos.has(invoiceNo), invoiceNo).toBe(false);
    }
  });

  it("both portal files carry the _synthetic label and a note", () => {
    for (const json of [imsDashboardJson, gstr2bJson]) {
      expect(json._synthetic).toBe(true);
      expect(typeof json._note).toBe("string");
      expect((json._note as string).length).toBeGreaterThan(10);
    }
  });

  it("ims-dashboard and gstr2b carry distinct schema discriminators", () => {
    expect(imsDashboardJson.schema).toBe("ims_dashboard_v2.1");
    expect(gstr2bJson.schema).toBe("gstr2b_v1");
  });
});

// ---------------------------------------------------------------------------
// Test 7 — class-coverage minimums
// ---------------------------------------------------------------------------

describe("class-coverage minimums (tally file, the canonical register)", () => {
  it(">= 6 exempt / nil-rated rows", () => {
    expect(tallyRows.filter((r) => r.rate === null).length).toBeGreaterThanOrEqual(6);
  });

  it(">= 4 RCM rows", () => {
    expect(tallyRows.filter((r) => r.isReverseCharge).length).toBeGreaterThanOrEqual(4);
  });

  it(">= 3 import rows", () => {
    expect(
      tallyRows.filter((r) => r.voucherType === "Purchase (Import)").length,
    ).toBeGreaterThanOrEqual(3);
  });

  it(">= 3 ISD credit rows", () => {
    expect(tallyRows.filter((r) => r.voucherType === "ISD Credit").length).toBeGreaterThanOrEqual(
      3,
    );
  });

  it(">= 2 debit notes", () => {
    expect(tallyRows.filter((r) => r.voucherType === "Debit Note").length).toBeGreaterThanOrEqual(
      2,
    );
  });

  it(">= 3 credit notes (2 named mismatched + >= 1 further)", () => {
    expect(tallyRows.filter((r) => r.voucherType === "Credit Note").length).toBeGreaterThanOrEqual(
      3,
    );
  });

  it(">= 1 ECO document", () => {
    expect(
      tallyRows.filter((r) => r.voucherType === "Purchase (ECO)").length,
    ).toBeGreaterThanOrEqual(1);
  });

  it(">= 5 supplier-not-filed rows (in register, absent from portal)", () => {
    const imsInvoiceNos = new Set(allPortalInvoiceNos(imsDashboardSections));
    const notFiled = tallyRows.filter((r) => !imsInvoiceNos.has(r.invoiceNo));
    expect(notFiled.length).toBeGreaterThanOrEqual(5);
  });

  it("carries the Rajdhani Interiors blocked-u/s-17(5) row (4B(1) demo)", () => {
    const row = tallyRows.find((r) => r.invoiceNo === "RIW/0212/26-27");
    expect(row).toBeDefined();
    expect(row?.itcEligibility).toBe("Blocked u/s 17(5)");
    expect(row?.taxable).toBe(270000);
    expect((row?.cgst ?? 0) + (row?.sgst ?? 0)).toBe(48600);

    const portalRow = findB2bOrEco(gstr2bSections, row?.gstin ?? "", "RIW/0212/26-27");
    expect(portalRow?.blocked_17_5).toBe(true);
  });

  it("total register rows are in the 40-60 class-coverage range (not the 311-row ledger)", () => {
    expect(tallyRows.length).toBeGreaterThanOrEqual(40);
    expect(tallyRows.length).toBeLessThanOrEqual(60);
  });
});

// ---------------------------------------------------------------------------
// Test 8 — multi-rate documents (D-032): header + rate-wise lines per side.
// Expected values are literal (the S0b packet's cases), not read from the
// generator: a two-rate invoice that matches, a rate-split mismatch whose
// header totals agree exactly, a conflicting duplicate, and a byte-identical
// duplicate row.
// ---------------------------------------------------------------------------

interface LineSpec {
  rate: number;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
}

interface MultiRateSpec {
  supplierName: string;
  gstin: string;
  invoiceNo: string;
  registerLines: LineSpec[]; // one per register row, in file order
  portalLines: LineSpec[]; // the b2b record's itms[], in order
}

const TWO_RATE_MATCHED: MultiRateSpec = {
  supplierName: "Sahyadri Plastics Pvt Ltd",
  gstin: "07AAHCS4410M1Z8",
  invoiceNo: "SPL/0311",
  registerLines: [
    { rate: 5, taxable: 120000, igst: 0, cgst: 3000, sgst: 3000 },
    { rate: 18, taxable: 45000, igst: 0, cgst: 4050, sgst: 4050 },
  ],
  portalLines: [
    { rate: 5, taxable: 120000, igst: 0, cgst: 3000, sgst: 3000 },
    { rate: 18, taxable: 45000, igst: 0, cgst: 4050, sgst: 4050 },
  ],
};

const RATE_SPLIT_MISMATCH: MultiRateSpec = {
  supplierName: "Konark Packaging Co",
  gstin: "21AAKFK5527C1ZQ",
  invoiceNo: "KPC/0527",
  registerLines: [
    { rate: 5, taxable: 33000, igst: 1650, cgst: 0, sgst: 0 },
    { rate: 18, taxable: 7000, igst: 1260, cgst: 0, sgst: 0 },
  ],
  portalLines: [
    { rate: 5, taxable: 27000, igst: 1350, cgst: 0, sgst: 0 },
    { rate: 12, taxable: 13000, igst: 1560, cgst: 0, sgst: 0 },
  ],
};

const CONFLICTING_DUPLICATE: MultiRateSpec = {
  supplierName: "Malwa Industrial Supplies",
  gstin: "23AAMFM6640D1ZG",
  invoiceNo: "MIS/0640",
  registerLines: [
    { rate: 18, taxable: 52000, igst: 9360, cgst: 0, sgst: 0 },
    { rate: 18, taxable: 25000, igst: 4500, cgst: 0, sgst: 0 },
  ],
  portalLines: [{ rate: 18, taxable: 52000, igst: 9360, cgst: 0, sgst: 0 }],
};

const IDENTICAL_DUPLICATE: MultiRateSpec = {
  supplierName: "Tapti Fasteners",
  gstin: "24AATFT2218E1Z8",
  invoiceNo: "TF/0218",
  registerLines: [
    { rate: 12, taxable: 38900, igst: 4668, cgst: 0, sgst: 0 },
    { rate: 12, taxable: 38900, igst: 4668, cgst: 0, sgst: 0 },
  ],
  portalLines: [{ rate: 12, taxable: 38900, igst: 4668, cgst: 0, sgst: 0 }],
};

const MULTI_RATE_SPECS = [
  TWO_RATE_MATCHED,
  RATE_SPLIT_MISMATCH,
  CONFLICTING_DUPLICATE,
  IDENTICAL_DUPLICATE,
];

const VOUCHER_DOC_TYPE: Record<string, DocType> = {
  "Credit Note": "credit_note",
  "Debit Note": "debit_note",
  "ISD Credit": "isd_invoice",
  "Purchase (ECO)": "eco_document",
};

/** Test-side mapping of a register row to the engine's RegisterLine (invoice no used as its own norm). */
function toRegisterLine(row: NormalizedRow, rowIndex: number): RegisterLine {
  return {
    rowIndex,
    supplierGstin: row.gstin === "" ? null : row.gstin,
    supplierName: "",
    invoiceNo: row.invoiceNo,
    invoiceNoNorm: row.invoiceNo,
    docDate: row.dateIso,
    docType: VOUCHER_DOC_TYPE[row.voucherType] ?? "b2b_invoice",
    line: {
      rate: row.rate,
      taxableValue: row.taxable,
      igst: row.igst,
      cgst: row.cgst,
      sgst: row.sgst,
      cess: row.cess,
      placeOfSupply: "07",
    },
  };
}

function portalTaxLines(sections: PortalSections, ctin: string, inum: string): TaxLine[] {
  const rec = findB2bOrEco(sections, ctin, inum);
  return (rec?.itms ?? []).map(({ itm_det: d }) => ({
    rate: d.rt,
    taxableValue: d.txval,
    igst: d.iamt,
    cgst: d.camt,
    sgst: d.samt,
    cess: d.csamt,
    placeOfSupply: "07",
  }));
}

function specTaxLines(lines: LineSpec[]): TaxLine[] {
  return lines.map((l) => ({
    rate: l.rate,
    taxableValue: l.taxable,
    igst: l.igst,
    cgst: l.cgst,
    sgst: l.sgst,
    cess: 0,
    placeOfSupply: "07",
  }));
}

describe("multi-rate documents (D-032)", () => {
  for (const spec of MULTI_RATE_SPECS) {
    describe(`${spec.supplierName} · ${spec.invoiceNo}`, () => {
      it("GSTIN validates", () => {
        expect(validateGstin(spec.gstin)).toEqual({ valid: true });
      });

      it("register carries one row per spec line, on all three variants", () => {
        for (const rows of [tallyRows, busyRows, zohoRows]) {
          const found = rows
            .filter((r) => r.gstin === spec.gstin && r.invoiceNo === spec.invoiceNo)
            .map((r) => ({
              rate: r.rate,
              taxable: r.taxable,
              igst: r.igst,
              cgst: r.cgst,
              sgst: r.sgst,
            }));
          expect(found).toEqual(spec.registerLines);
        }
      });

      it("both portal files carry the spec's rate-wise items", () => {
        for (const sections of [imsDashboardSections, gstr2bSections]) {
          expect(portalTaxLines(sections, spec.gstin, spec.invoiceNo)).toEqual(
            specTaxLines(spec.portalLines),
          );
        }
      });
    });
  }

  const grouped = groupRegisterLines(tallyRows.map(toRegisterLine));
  const docOf = (spec: MultiRateSpec) =>
    grouped.documents.find((d) => d.supplierGstin === spec.gstin && d.invoiceNo === spec.invoiceNo);

  it("grouping the whole tally register reports only the conflicting duplicate's rows", () => {
    const conflictRows = tallyRows
      .map((r, i) => [r, i] as const)
      .filter(
        ([r]) =>
          r.gstin === CONFLICTING_DUPLICATE.gstin &&
          r.invoiceNo === CONFLICTING_DUPLICATE.invoiceNo,
      )
      .map(([, i]) => i);
    expect(conflictRows).toHaveLength(2);
    expect(grouped.issues.map((i) => i.rowIndex)).toEqual(conflictRows);
    expect(docOf(CONFLICTING_DUPLICATE)).toBeUndefined();
  });

  it("every other (GSTIN, invoice no) in the register becomes exactly one document", () => {
    const keys = new Set(tallyRows.map((r) => `${r.gstin}|${r.invoiceNo}`));
    keys.delete(`${CONFLICTING_DUPLICATE.gstin}|${CONFLICTING_DUPLICATE.invoiceNo}`);
    expect(grouped.documents).toHaveLength(keys.size);
  });

  it("the two-rate invoice is one document with two lines that match IMS rate by rate", () => {
    const doc = docOf(TWO_RATE_MATCHED);
    expect(doc?.books).toEqual(specTaxLines(TWO_RATE_MATCHED.registerLines));
    const c = compareLines(
      doc?.books ?? [],
      portalTaxLines(gstr2bSections, TWO_RATE_MATCHED.gstin, TWO_RATE_MATCHED.invoiceNo),
    );
    expect(c.linesAgree).toBe(true);
    expect(c.perRate.map((r) => r.rate)).toEqual([5, 18]);
  });

  it("the rate-split invoice agrees on header totals but is caught per rate", () => {
    const doc = docOf(RATE_SPLIT_MISMATCH);
    expect(doc?.books).toHaveLength(2);
    const c = compareLines(
      doc?.books ?? [],
      portalTaxLines(gstr2bSections, RATE_SPLIT_MISMATCH.gstin, RATE_SPLIT_MISMATCH.invoiceNo),
    );
    expect(c.headerTaxableDelta).toBe(0);
    expect(c.headerTaxDelta).toBe(0);
    expect(c.headerAgrees).toBe(true);
    expect(c.rateSplitMismatch).toBe(true);
    expect(c.perRate.map((r) => [r.rate, r.taxableDelta, r.taxDelta])).toEqual([
      [5, -6000, -300],
      [12, 13000, 1560],
      [18, -7000, -1260],
    ]);
  });

  it("the byte-identical duplicate row is idempotent: one document, one line, matched", () => {
    const doc = docOf(IDENTICAL_DUPLICATE);
    expect(doc?.books).toEqual(specTaxLines([IDENTICAL_DUPLICATE.registerLines[0]]));
    const c = compareLines(
      doc?.books ?? [],
      portalTaxLines(gstr2bSections, IDENTICAL_DUPLICATE.gstin, IDENTICAL_DUPLICATE.invoiceNo),
    );
    expect(c.linesAgree).toBe(true);
  });
});
