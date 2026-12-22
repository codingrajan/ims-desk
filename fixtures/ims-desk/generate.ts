// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * fixtures/ims-desk/generate.ts — deterministic generator for the ims-desk
 * fixture set (Stage 0B, M1 session-0 scope).
 *
 * SYNTHETIC DATA. See README.md for the full explanation, the class list,
 * and the M1 session-3 tie-out target this fixture set does not yet meet.
 *
 * Emits, deterministically, from the DOCS list below:
 *   - registers/shakti-purchase-register-aug2026-tally.csv
 *   - registers/shakti-purchase-register-aug2026-busy.csv
 *   - registers/shakti-purchase-register-aug2026-zoho.csv
 *   - portal/ims-dashboard-07AABCS1234F1ZT-082026.json
 *   - portal/gstr2b-07AABCS1234F1ZT-082026.json
 *
 * All GSTINs are produced by `withCheckDigit` (apps/ims-desk/src/engine/gstin.ts)
 * — never hand-typed — with exactly one deliberate exception (see
 * DELIBERATELY_INVALID_GSTIN below).
 *
 * Run: `node --experimental-strip-types generate.ts` from this directory, or
 * `pnpm --filter ims-desk run fixtures` from the repo root. No dependency
 * beyond Node's built-in TS type-stripping (Node 22.6+) is required.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { withCheckDigit } from "../../apps/ims-desk/src/engine/gstin.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Client / period constants
// ---------------------------------------------------------------------------

export const CLIENT_GSTIN = "07AABCS1234F1ZT";
export const CLIENT_NAME = "Shakti Polymers Pvt Ltd";
export const CLIENT_STATE = "07";
export const TAX_PERIOD_ISO = "2026-08";
export const TAX_PERIOD_PORTAL = "082026"; // MMYYYY, GSTN convention

/**
 * The one deliberately invalid GSTIN in the whole fixture set (D-028 demo
 * row, Nandivara Steel Traders' IMS-side key). Its correct check digit is
 * `2` — see DOCS["nandivara"] below, where the register carries the
 * corrected `...Z2` and the portal JSON carries this tampered `...ZZ`.
 */
export const DELIBERATELY_INVALID_GSTIN = "36AAGFN2245M1ZZ";
export const DELIBERATELY_INVALID_GSTIN_CORRECT_CHECK_DIGIT = "2";

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

type EngineDocType =
  | "b2b_invoice"
  | "debit_note"
  | "credit_note"
  | "isd_invoice"
  | "isd_credit_note"
  | "eco_document";

interface TaxAmounts {
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  rate: number | null; // null = blank column (exempt)
}

type PortalSection = "b2b" | "cdnr" | "isd" | "impg" | "eco";

interface FixtureDoc {
  key: string;
  supplierName: string;
  /** GSTIN as it appears on the register (books) side; null for imports. */
  registerGstin: string | null;
  /** GSTIN as it appears in the portal JSON, when it differs from registerGstin. */
  portalGstin?: string | null;
  voucherType: string;
  docType: EngineDocType;
  invoiceNo: string;
  date: string; // ISO yyyy-mm-dd
  hsn: string;
  isReverseCharge: boolean;
  itcEligibility: string;
  blocked175: boolean;
  inRegister: boolean;
  inPortal: boolean;
  portalSection: PortalSection | null;
  cdnrType?: "C" | "D";
  /**
   * Rate-wise lines (D-032). books: one register row per entry, in order —
   * duplicate and conflicting rows are listed literally, so the register
   * carries exactly what the engine must group. ims: the portal record's
   * itms[], one per rate.
   */
  books: TaxAmounts[] | null;
  ims: TaxAmounts[] | null;
}

// ---------------------------------------------------------------------------
// Tax helpers
// ---------------------------------------------------------------------------

/** Split a taxable value into IGST or CGST+SGST per the recipient-state rule. */
function split(taxable: number, rate: number | null, supplierState: string | null): TaxAmounts {
  if (rate === null) {
    return { taxable, igst: 0, cgst: 0, sgst: 0, cess: 0, rate: null };
  }
  const totalTax = Math.round((taxable * rate) / 100);
  if (supplierState === CLIENT_STATE) {
    const half = Math.round(totalTax / 2);
    return { taxable, igst: 0, cgst: half, sgst: totalTax - half, cess: 0, rate };
  }
  return { taxable, igst: totalTax, cgst: 0, sgst: 0, cess: 0, rate };
}

function value(t: TaxAmounts): number {
  return t.taxable + t.igst + t.cgst + t.sgst + t.cess;
}

// ---------------------------------------------------------------------------
// The 11 named documents (verbatim from design/ims-desk/mockups/02-worklist.html,
// arithmetic-verified — reproduced exactly, not recomputed).
// ---------------------------------------------------------------------------

const NAMED_DOCS: FixtureDoc[] = [
  {
    key: "varnika",
    supplierName: "Varnika Cotton Mills",
    registerGstin: "08AAFFV3345K1ZV",
    voucherType: "Purchase",
    docType: "b2b_invoice",
    invoiceNo: "INV/1765/26-27",
    date: "2026-08-18",
    hsn: "5205",
    isReverseCharge: false,
    itcEligibility: "Eligible",
    blocked175: false,
    inRegister: true,
    inPortal: true,
    portalSection: "b2b",
    // books: correct — supplier (08, Rajasthan) -> recipient (07, Delhi) is inter-state, IGST.
    books: [{ taxable: 176000, igst: 8800, cgst: 0, sgst: 0, cess: 0, rate: 5 }],
    // ims: wrong head — supplier filed as if intra-state (head_mismatch); same total tax.
    ims: [{ taxable: 176000, igst: 0, cgst: 4400, sgst: 4400, cess: 0, rate: 5 }],
  },
  {
    key: "kwality-cn",
    supplierName: "Kwality Packaging Industries",
    registerGstin: "06AAAFK7723N1Z3",
    voucherType: "Credit Note",
    docType: "credit_note",
    invoiceNo: "CN/0142/26-27",
    date: "2026-08-09",
    hsn: "3923",
    isReverseCharge: false,
    itcEligibility: "Eligible",
    blocked175: false,
    inRegister: true,
    inPortal: true,
    portalSection: "cdnr",
    cdnrType: "C",
    books: [{ taxable: 46500, igst: 8370, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
    ims: [{ taxable: 45300, igst: 8154, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
  },
  {
    key: "deccan-cn",
    supplierName: "Deccan Chemicals Pvt Ltd",
    registerGstin: "29AABCD5567P1ZX",
    voucherType: "Credit Note",
    docType: "credit_note",
    invoiceNo: "CN/0088/26-27",
    date: "2026-08-12",
    hsn: "2915",
    isReverseCharge: false,
    itcEligibility: "Eligible",
    blocked175: false,
    inRegister: true,
    inPortal: true,
    portalSection: "cdnr",
    cdnrType: "C",
    books: [{ taxable: 67000, igst: 12060, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
    ims: [{ taxable: 61500, igst: 11070, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
  },
  {
    key: "nandivara",
    supplierName: "Nandivara Steel Traders",
    registerGstin: "36AAGFN2245M1Z2",
    portalGstin: DELIBERATELY_INVALID_GSTIN, // the one deliberate exception
    voucherType: "Purchase",
    docType: "b2b_invoice",
    invoiceNo: "INV/0334/26-27",
    date: "2026-08-11",
    hsn: "7213",
    isReverseCharge: false,
    itcEligibility: "Eligible",
    blocked175: false,
    inRegister: true,
    inPortal: true,
    portalSection: "b2b",
    // Same amounts both sides — the row exists to fail on the GSTIN key, not the arithmetic.
    books: [{ taxable: 218900, igst: 39402, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
    ims: [{ taxable: 218900, igst: 39402, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
  },
  {
    key: "ekta",
    supplierName: "Ekta Enterprises",
    registerGstin: "03AAEFE8891Q1ZQ",
    voucherType: "Purchase",
    docType: "b2b_invoice",
    invoiceNo: "INV/0456/26-27",
    date: "2026-08-02",
    hsn: "3926",
    isReverseCharge: false,
    itcEligibility: "Eligible",
    blocked175: false,
    inRegister: true,
    inPortal: true,
    portalSection: "b2b",
    books: [{ taxable: 296000, igst: 53280, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
    ims: [{ taxable: 304000, igst: 54720, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
  },
  {
    key: "bharat-rubber",
    supplierName: "Bharat Rubber Works",
    registerGstin: "27AAFFB2290H1ZK",
    voucherType: "Purchase",
    docType: "b2b_invoice",
    invoiceNo: "INV/0620/26-27",
    date: "2026-07-24", // July document arriving in the Aug IMS — cross_period
    hsn: "4016",
    isReverseCharge: false,
    itcEligibility: "Eligible",
    blocked175: false,
    inRegister: true,
    inPortal: true,
    portalSection: "b2b",
    books: [{ taxable: 145000, igst: 26100, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
    ims: [{ taxable: 145000, igst: 26100, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
  },
  {
    key: "om-sai",
    supplierName: "Om Sai Traders",
    registerGstin: "24AAOFO9987T1ZP",
    voucherType: "Purchase",
    docType: "b2b_invoice",
    invoiceNo: "GST-0764",
    date: "2026-08-15",
    hsn: "3920",
    isReverseCharge: false,
    itcEligibility: "Eligible",
    blocked175: false,
    inRegister: true,
    inPortal: true,
    portalSection: "b2b",
    // GSTR-1A amendment — "changed after action".
    books: [{ taxable: 55400, igst: 9972, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
    ims: [{ taxable: 57500, igst: 10350, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
  },
  {
    key: "kwality-b2b",
    supplierName: "Kwality Packaging Industries",
    registerGstin: "06AAAFK7723N1Z3",
    voucherType: "Purchase",
    docType: "b2b_invoice",
    invoiceNo: "INV/0998/26-27",
    date: "2026-07-29", // ageing pend, carried into Aug; s.16(4) warning
    hsn: "3923",
    isReverseCharge: false,
    itcEligibility: "Eligible",
    blocked175: false,
    inRegister: true,
    inPortal: true,
    portalSection: "b2b",
    // Rate differs, not just the amount — 18% booked vs 5% filed.
    books: [{ taxable: 28600, igst: 5148, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
    ims: [{ taxable: 28600, igst: 1430, cgst: 0, sgst: 0, cess: 0, rate: 5 }],
  },
  {
    key: "ganesh-poly-bags",
    supplierName: "Ganesh Poly Bags",
    registerGstin: "33AGZPG6612D1ZF",
    voucherType: "Purchase",
    docType: "b2b_invoice",
    invoiceNo: "INV/0212/26-27",
    date: "2026-08-21",
    hsn: "3923",
    isReverseCharge: false,
    itcEligibility: "Eligible",
    blocked175: false,
    inRegister: false, // not booked — in_ims_only, 2B eligible
    inPortal: true,
    portalSection: "b2b",
    books: null,
    ims: [{ taxable: 39900, igst: 1995, cgst: 0, sgst: 0, cess: 0, rate: 5 }],
  },
  {
    key: "ramesh-traders",
    supplierName: "Ramesh Traders",
    registerGstin: "07AJTPR1123H1Z2",
    voucherType: "Purchase",
    docType: "b2b_invoice",
    invoiceNo: "INV/0987/26-27",
    date: "2026-08-24",
    hsn: "3926",
    isReverseCharge: false,
    itcEligibility: "Eligible",
    blocked175: false,
    inRegister: true,
    inPortal: true,
    portalSection: "b2b",
    // Booked exempt (wrong) — actually 18% intra-state (supplier state 07 == recipient 07).
    books: [{ taxable: 62300, igst: 0, cgst: 0, sgst: 0, cess: 0, rate: null }],
    ims: [{ taxable: 62300, igst: 0, cgst: 5607, sgst: 5607, cess: 0, rate: 18 }],
  },
  {
    key: "suryoday-coal",
    supplierName: "Suryoday Coal Depot",
    registerGstin: "23AAFFS4477K1ZV",
    voucherType: "Purchase",
    docType: "b2b_invoice",
    invoiceNo: "INV/0455/26-27",
    date: "2026-08-06",
    hsn: "2701",
    isReverseCharge: false,
    itcEligibility: "Eligible",
    blocked175: false,
    inRegister: false, // in_ims_only
    inPortal: true,
    portalSection: "b2b",
    books: null,
    // Coal, post-Sept-2025 rationalisation: 18%, no compensation cess.
    ims: [{ taxable: 200000, igst: 36000, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
  },
];

// ---------------------------------------------------------------------------
// Filler documents — class coverage (40-60 register rows total, per brief).
// All GSTINs below are produced by withCheckDigit; supplier names are
// synthetic and do not reuse any real company's name-plus-GSTIN pairing.
// ---------------------------------------------------------------------------

const FILLER_DOCS: FixtureDoc[] = [
  // -- >= 6 exempt / nil-rated rows (match-but-never-chase) -----------------
  ...(
    [
      ["Nilgiri Agro Produce", "33", "AABFN2345L", "PUR/E101", "2026-08-03", 42000, "1006"],
      [
        "Himalayan Handloom Cooperative",
        "06",
        "AAAFH6789K",
        "PUR/E102",
        "2026-08-05",
        18500,
        "5007",
      ],
      ["Coastal Fisheries Supply Co", "27", "AABFC3456M", "PUR/E103", "2026-08-07", 26400, "0302"],
      ["Vindhya Grain Traders", "23", "AABFV5678N", "PUR/E104", "2026-08-10", 31200, "1001"],
      ["Sundarban Jute Mills", "19", "AAAFS7890P", "PUR/E105", "2026-08-14", 15750, "5310"],
      ["Anand Dairy Cooperative", "24", "AABFA8901Q", "PUR/E106", "2026-08-19", 22800, "0401"],
    ] as const
  ).map(([name, state, pan, inv, date, taxable, hsn]) => {
    const gstin = withCheckDigit(state, pan, "1");
    const amt = split(taxable, null, state);
    return exemptDoc(name, gstin, inv, date, hsn, amt);
  }),

  // -- >= 4 RCM rows (excluded before matching) -----------------------------
  ...(
    [
      ["Advocate Legal Chambers", "07", "AABFL1122R", "ALC/0091", "2026-08-06", 15000, 18, "9982"],
      [
        "Swift Goods Transport Agency",
        "09",
        "AABFS2233T",
        "SGT/0456",
        "2026-08-11",
        48000,
        5,
        "9965",
      ],
      ["Om Security Services", "07", "AABFO3344U", "OSS/0212", "2026-08-16", 21000, 18, "9985"],
      [
        "Rajput Sponsorship Events",
        "08",
        "AABFR4455V",
        "RSE/0078",
        "2026-08-20",
        30000,
        18,
        "9983",
      ],
    ] as const
  ).map(([name, state, pan, inv, date, taxable, rate, hsn]) => {
    const gstin = withCheckDigit(state, pan, "1");
    const amt = split(taxable, rate, state);
    return matchedDoc(name, gstin, inv, date, hsn, amt, {
      voucherType: "Purchase",
      isReverseCharge: true,
      inPortal: false,
      portalSection: null,
    });
  }),

  // -- >= 3 import rows (Purchase (Import), no supplier GSTIN, excluded) ----
  ...(
    [
      ["Sino Textile Machinery Co (Import)", "BOE-IMP-000456", "2026-08-04", 850000, "8446"],
      ["Nordic Polymer Resins AB (Import)", "BOE-IMP-000512", "2026-08-12", 620000, "3901"],
      ["Kansai Specialty Coatings KK (Import)", "BOE-IMP-000578", "2026-08-25", 275000, "3208"],
    ] as const
  ).map(([name, inv, date, taxable, hsn]) => {
    const amt = split(taxable, 18, null); // imports are always IGST
    return matchedDoc(name, null, inv, date, hsn, amt, {
      voucherType: "Purchase (Import)",
      inPortal: true,
      portalSection: "impg",
    });
  }),

  // -- >= 3 ISD credit rows (excluded before matching) ----------------------
  ...(
    [
      ["Shakti Polymers Pvt Ltd — ISD (Mumbai)", "27", "2", "ISD/AUG/0001", "2026-08-01", 120000],
      ["Shakti Polymers Pvt Ltd — ISD (Bengaluru)", "29", "3", "ISD/AUG/0002", "2026-08-08", 65000],
      ["Shakti Polymers Pvt Ltd — ISD (Chennai)", "33", "4", "ISD/AUG/0003", "2026-08-15", 40000],
    ] as const
  ).map(([name, state, entity, inv, date, taxable]) => {
    // Same PAN as the client — an ISD registration is the same legal entity,
    // a different state registration distributing cross-charged credit.
    const gstin = withCheckDigit(state, "AABCS1234F", entity);
    const amt = split(taxable, 18, state);
    return matchedDoc(name, gstin, inv, date, "9997", amt, {
      voucherType: "ISD Credit",
      docType: "isd_invoice",
      inPortal: true,
      portalSection: "isd",
    });
  }),

  // -- >= 2 debit notes ------------------------------------------------------
  ...(
    [
      [
        "Bhagwati Engineering Works",
        "27",
        "AABFB6677W",
        "DN/0044/26-27",
        "2026-08-09",
        36000,
        "8483",
      ],
      [
        "Tridhara Fasteners Pvt Ltd",
        "24",
        "AABCT7788X",
        "DN/0067/26-27",
        "2026-08-22",
        21500,
        "7318",
      ],
    ] as const
  ).map(([name, state, pan, inv, date, taxable, hsn]) => {
    const gstin = withCheckDigit(state, pan, "1");
    const amt = split(taxable, 18, state);
    return matchedDoc(name, gstin, inv, date, hsn, amt, {
      voucherType: "Debit Note",
      docType: "debit_note",
      inPortal: true,
      portalSection: "cdnr",
      cdnrType: "D",
    });
  }),

  // -- >= 1 further credit note (beyond the 2 named, mismatched ones) -------
  matchedDoc(
    "Meridian Packaging Solutions",
    withCheckDigit("07", "AABFM8899Y", "1"),
    "CN/0201/26-27",
    "2026-08-17",
    "3920",
    split(12000, 18, "07"),
    {
      voucherType: "Credit Note",
      docType: "credit_note",
      inPortal: true,
      portalSection: "cdnr",
      cdnrType: "C",
    },
  ),

  // -- >= 5 "supplier not filed" rows (in register, absent from portal) -----
  ...(
    [
      ["Vishwakarma Metal Industries", "27", "AABFV9900Z", "VMI/0334", "2026-08-02", 84000, "7326"],
      ["Radhe Krishna Fabricators", "07", "AABFR0011A", "RKF/0087", "2026-08-06", 39500, "7308"],
      ["Sagar Plastics & Polymers", "24", "AABFS1123B", "SPP/0456", "2026-08-13", 56200, "3926"],
      ["Prakash Electricals Trading", "29", "AABFP2234C", "PET/0678", "2026-08-18", 27300, "8544"],
      ["Golden Gate Chemicals", "33", "AABFG3345D", "GGC/0789", "2026-08-23", 63400, "2917"],
    ] as const
  ).map(([name, state, pan, inv, date, taxable, hsn]) => {
    const gstin = withCheckDigit(state, pan, "1");
    const amt = split(taxable, 18, state);
    return matchedDoc(name, gstin, inv, date, hsn, amt, {
      voucherType: "Purchase",
      inPortal: false,
      portalSection: null,
    });
  }),

  // -- >= 1 row blocked u/s 17(5) — the mockup's 4B(1) row ------------------
  // Identity and figures as drawn in 02-worklist.html's "Accepted row"
  // variant (S5: every drawn worklist row reproducible from the fixtures):
  // intra-state 07, CGST 24,300 + SGST 24,300 — still 48,600 of 4B(1).
  matchedDoc(
    "Rajdhani Interiors & Works",
    withCheckDigit("07", "AAGFR8890P", "1"),
    "RIW/0212/26-27",
    "2026-08-22",
    "9954",
    split(270000, 18, "07"),
    {
      voucherType: "Purchase",
      itcEligibility: "Blocked u/s 17(5)",
      blocked175: true,
      inPortal: true,
      portalSection: "b2b",
    },
  ),

  // -- >= 1 ECO document -----------------------------------------------------
  matchedDoc(
    "QuickCart Marketplace Services Pvt Ltd",
    withCheckDigit("07", "AABCQ5567F", "1"),
    "ECO/0912",
    "2026-08-27",
    "9968",
    split(18000, 18, "07"),
    {
      voucherType: "Purchase (ECO)",
      docType: "eco_document",
      inPortal: true,
      portalSection: "eco",
    },
  ),

  // -- a handful of plain exact-matched B2B rows -----------------------------
  ...(
    [
      [
        "Lotus Engineering Components",
        "27",
        "AABFL6678G",
        "LEC/0345",
        "2026-08-05",
        92000,
        18,
        "8483",
      ],
      [
        "Silverline Packaging Pvt Ltd",
        "07",
        "AABCS7789H",
        "SPL/0221",
        "2026-08-09",
        47500,
        18,
        "3923",
      ],
      [
        "Amrut Chemicals Industries",
        "24",
        "AABFA8890I",
        "ACI/0567",
        "2026-08-14",
        38900,
        12,
        "2902",
      ],
      [
        "Northern Steel Corporation",
        "06",
        "AABFN9901J",
        "NSC/0432",
        "2026-08-19",
        155000,
        18,
        "7208",
      ],
      ["Everest Trading Company", "07", "AABFE0012K", "ETC/0198", "2026-08-22", 29800, 5, "4819"],
      ["Pioneer Industrial Gases", "29", "AABFP1123L", "PIG/0765", "2026-08-28", 67200, 18, "2804"],
    ] as const
  ).map(([name, state, pan, inv, date, taxable, rate, hsn]) => {
    const gstin = withCheckDigit(state, pan, "1");
    const amt = split(taxable, rate, state);
    return matchedDoc(name, gstin, inv, date, hsn, amt, {
      voucherType: "Purchase",
      inPortal: true,
      portalSection: "b2b",
    });
  }),
];

/** Build an exempt row: identical zero-tax TaxAmounts on both sides, matched, never chased. */
function exemptDoc(
  name: string,
  gstin: string,
  invoiceNo: string,
  date: string,
  hsn: string,
  amt: TaxAmounts,
): FixtureDoc {
  return {
    key: `${name}-${invoiceNo}`,
    supplierName: name,
    registerGstin: gstin,
    voucherType: "Purchase",
    docType: "b2b_invoice",
    invoiceNo,
    date,
    hsn,
    isReverseCharge: false,
    itcEligibility: "Not Applicable",
    blocked175: false,
    inRegister: true,
    inPortal: true,
    portalSection: "b2b",
    books: [amt],
    ims: [amt],
  };
}

/** Build a row that is identical on both sides (books === ims) unless caller overrides. */
function matchedDoc(
  name: string,
  gstin: string | null,
  invoiceNo: string,
  date: string,
  hsn: string,
  amt: TaxAmounts,
  opts: {
    voucherType: string;
    docType?: EngineDocType;
    isReverseCharge?: boolean;
    itcEligibility?: string;
    blocked175?: boolean;
    inRegister?: boolean;
    inPortal: boolean;
    portalSection: PortalSection | null;
    cdnrType?: "C" | "D";
  },
): FixtureDoc {
  return {
    key: `${name}-${invoiceNo}`,
    supplierName: name,
    registerGstin: gstin,
    voucherType: opts.voucherType,
    docType: opts.docType ?? "b2b_invoice",
    invoiceNo,
    date,
    hsn,
    isReverseCharge: opts.isReverseCharge ?? false,
    itcEligibility: opts.itcEligibility ?? "Eligible",
    blocked175: opts.blocked175 ?? false,
    inRegister: opts.inRegister ?? true,
    inPortal: opts.inPortal,
    portalSection: opts.portalSection,
    cdnrType: opts.cdnrType,
    books: [amt],
    ims: opts.inPortal ? [amt] : null,
  };
}

// ---------------------------------------------------------------------------
// Multi-rate documents (D-032): a document is a header + rate-wise lines per
// side. Appended after the filler so every earlier row keeps its bytes.
//   1. two-rate invoice, matched rate by rate (intra-state, CGST+SGST)
//   2. rate-split mismatch: header taxable AND total tax agree exactly
//      (40000 / 2910) but the per-rate lines do not — invisible to a
//      header-only matcher
//   3. conflicting duplicate: two different register rows at the same rate
//      for one invoice — the validation report must name both, never keep one
//   4. byte-identical duplicate row — idempotent
// ---------------------------------------------------------------------------

function multiRateDoc(
  name: string,
  state: string,
  pan: string,
  invoiceNo: string,
  date: string,
  hsn: string,
  books: TaxAmounts[],
  ims: TaxAmounts[],
): FixtureDoc {
  return {
    key: `${name}-${invoiceNo}`,
    supplierName: name,
    registerGstin: withCheckDigit(state, pan, "1"),
    voucherType: "Purchase",
    docType: "b2b_invoice",
    invoiceNo,
    date,
    hsn,
    isReverseCharge: false,
    itcEligibility: "Eligible",
    blocked175: false,
    inRegister: true,
    inPortal: true,
    portalSection: "b2b",
    books,
    ims,
  };
}

const MULTI_RATE_DOCS: FixtureDoc[] = [
  multiRateDoc(
    "Sahyadri Plastics Pvt Ltd",
    "07",
    "AAHCS4410M",
    "SPL/0311",
    "2026-08-17",
    "3923",
    [split(120000, 5, "07"), split(45000, 18, "07")],
    [split(120000, 5, "07"), split(45000, 18, "07")],
  ),
  multiRateDoc(
    "Konark Packaging Co",
    "21",
    "AAKFK5527C",
    "KPC/0527",
    "2026-08-20",
    "4819",
    [split(33000, 5, "21"), split(7000, 18, "21")],
    [split(27000, 5, "21"), split(13000, 12, "21")],
  ),
  multiRateDoc(
    "Malwa Industrial Supplies",
    "23",
    "AAMFM6640D",
    "MIS/0640",
    "2026-08-25",
    "8481",
    [split(52000, 18, "23"), split(25000, 18, "23")],
    [split(52000, 18, "23")],
  ),
  multiRateDoc(
    "Tapti Fasteners",
    "24",
    "AATFT2218E",
    "TF/0218",
    "2026-08-26",
    "7318",
    [split(38900, 12, "24"), split(38900, 12, "24")],
    [split(38900, 12, "24")],
  ),
];

// ---------------------------------------------------------------------------
// Mockup rows (S5): rows drawn in design/ims-desk/mockups/02-worklist.html
// that the named/filler set could not produce, so the matcher's reproduction
// test (apps/ims-desk/src/engine/match.test.ts) has a fixture behind every
// drawn row. Figures verbatim from the mockup. Appended last so every
// earlier row keeps its bytes.
//   1. Trimurti Polymers — the tolerance match: IMS taxable 0.40 and IGST
//      0.07 higher, inside ±₹1 (the paise sit on the IMS side only)
//   2. Deccan Chemicals DCP/0451 — a plain match beside the same supplier's
//      mismatched CN/0088 (a separate key)
//   3. Ganesh Flour Mills — exempt on both sides, matched, never chased
//   4. Metro Auto Components DN/0031 — the Jul-dated debit note the mockup
//      draws deemed-locked; the engine sees books 88,000 against IMS 92,400
// ---------------------------------------------------------------------------

const MOCKUP_ROW_DOCS: FixtureDoc[] = [
  {
    ...matchedDoc(
      "Trimurti Polymers Pvt Ltd",
      withCheckDigit("09", "AAECT2211Q", "1"),
      "INV/1120/26-27",
      "2026-08-05",
      "3902",
      split(84200, 18, "09"),
      { voucherType: "Purchase", inPortal: true, portalSection: "b2b" },
    ),
    ims: [{ taxable: 84200.4, igst: 15156.07, cgst: 0, sgst: 0, cess: 0, rate: 18 }],
  },
  matchedDoc(
    "Deccan Chemicals Pvt Ltd",
    "29AABCD5567P1ZX",
    "DCP/0451/26-27",
    "2026-08-19",
    "2915",
    split(30000, 18, "29"),
    { voucherType: "Purchase", inPortal: true, portalSection: "b2b" },
  ),
  exemptDoc(
    "Ganesh Flour Mills",
    withCheckDigit("07", "AABFG4455H", "1"),
    "GFM/0263/26-27",
    "2026-08-27",
    "1101",
    split(48750, null, "07"),
  ),
  {
    ...matchedDoc(
      "Metro Auto Components Pvt Ltd",
      withCheckDigit("27", "AABCM8812J", "1"),
      "DN/0031/26-27",
      "2026-07-19",
      "8708",
      split(88000, 18, "27"),
      {
        voucherType: "Debit Note",
        docType: "debit_note",
        inPortal: true,
        portalSection: "cdnr",
        cdnrType: "D",
      },
    ),
    ims: [split(92400, 18, "27")],
  },
];

export const DOCS: FixtureDoc[] = [
  ...NAMED_DOCS,
  ...FILLER_DOCS,
  ...MULTI_RATE_DOCS,
  ...MOCKUP_ROW_DOCS,
];

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function isoToDDMMYY(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}-${m}-${y.slice(2)}`;
}

function isoToDDMMYYYYSlash(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function isoToDDMMYYYYDash(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}-${m}-${y}`;
}

/** Indian digit grouping, e.g. 176000 -> "1,76,000". */
function indianFormat(n: number): string {
  const negative = n < 0;
  const s = Math.abs(Math.round(n)).toString();
  let last3 = s.slice(-3);
  let other = s.slice(0, -3);
  if (other !== "") {
    last3 = `,${last3}`;
    other = other.replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  }
  return `${negative ? "-" : ""}${other}${last3}`;
}

function csvCell(v: string | number): string {
  const s = String(v);
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function csvRow(cells: Array<string | number>): string {
  return cells.map(csvCell).join(",");
}

function amountOrBlank(n: number, format: (n: number) => string = String): string {
  return n === 0 ? "" : format(n);
}

// ---------------------------------------------------------------------------
// Register CSV — Tally preset (21 columns, A..U, per design/ims-desk/mockups/03-import.html)
// ---------------------------------------------------------------------------

export const TALLY_HEADERS = [
  "Sl No.", // A — inert
  "Voucher Date", // B — inert
  "Party Name", // C — bound: supplier name
  "Narration", // D — inert
  "GST No.", // E — bound: supplier GSTIN
  "Voucher No.", // F — bound: invoice no
  "Ledger", // G — inert
  "Bill Dt.", // H — bound: invoice date
  "GSTIN Status", // I — inert
  "Invoice Value", // J — bound
  "Taxable Amt", // K — bound
  "IGST Amt", // L — bound
  "CGST Amt", // M — bound
  "SGST/UTGST Amt", // N — bound
  "Cess Amt", // O — bound
  "Rate", // P — bound
  "Place of Supply", // Q — bound
  "Voucher Type", // R — bound
  "Is Reverse Charge", // S — bound
  "ITC Eligibility", // T — bound
  "HSN/SAC", // U — bound
];

/**
 * Row indices (into the emitted register rows, register order) that carry the
 * mockup's mixed date-format quirk in the Tally file (DD/MM/YYYY instead of
 * DD-MM-YY). Chosen from filler rows so the 11 named documents stay exact.
 */
const TALLY_DATE_QUIRK_INVOICES = new Set(["VMI/0334", "LEC/0345"]);

function tallyRateFormat(rate: number | null, rowIndex: number): string {
  if (rate === null) return "";
  const forms = [String(rate), `${rate}%`, String(rate / 100)];
  return forms[rowIndex % forms.length];
}

function buildTallyCsv(docs: FixtureDoc[]): string {
  const lines = [csvRow(TALLY_HEADERS)];
  let sl = 1;
  for (const doc of docs) {
    if (!doc.inRegister || !doc.books) continue;
    for (const b of doc.books) {
      const dateStr = TALLY_DATE_QUIRK_INVOICES.has(doc.invoiceNo)
        ? isoToDDMMYYYYSlash(doc.date)
        : isoToDDMMYY(doc.date);
      lines.push(
        csvRow([
          sl,
          isoToDDMMYY(doc.date),
          doc.supplierName,
          `Being purchase per ${doc.invoiceNo}`,
          doc.registerGstin ?? "",
          doc.invoiceNo,
          `Purchases @ ${b.rate ?? "Exempt"}`,
          dateStr,
          doc.registerGstin ? "Active" : "N/A",
          value(b),
          b.taxable,
          amountOrBlank(b.igst),
          amountOrBlank(b.cgst),
          amountOrBlank(b.sgst),
          amountOrBlank(b.cess),
          tallyRateFormat(b.rate, sl),
          CLIENT_STATE,
          doc.voucherType,
          doc.isReverseCharge ? "Yes" : "No",
          doc.itcEligibility,
          doc.hsn,
        ]),
      );
      sl++;
    }
  }
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// Register CSV — Busy preset (own header set/order; DD/MM/YYYY; rate "18%")
// ---------------------------------------------------------------------------

export const BUSY_HEADERS = [
  "Entry No.",
  "GSTIN",
  "Supplier",
  "Doc No.",
  "Doc Date",
  "Doc Type",
  "Taxable Value",
  "IGST",
  "CGST",
  "SGST",
  "Cess",
  "Tax Rate",
  "Total Value",
  "Place Of Supply",
  "RCM Applicable",
  "ITC Status",
  "HSN Code",
  "Remarks",
];

function buildBusyCsv(docs: FixtureDoc[]): string {
  const lines = [csvRow(BUSY_HEADERS)];
  let entry = 1;
  for (const doc of docs) {
    if (!doc.inRegister || !doc.books) continue;
    for (const b of doc.books) {
      lines.push(
        csvRow([
          entry,
          doc.registerGstin ?? "",
          doc.supplierName,
          doc.invoiceNo,
          isoToDDMMYYYYSlash(doc.date),
          doc.voucherType,
          b.taxable,
          amountOrBlank(b.igst),
          amountOrBlank(b.cgst),
          amountOrBlank(b.sgst),
          amountOrBlank(b.cess),
          b.rate === null ? "" : `${b.rate}%`,
          value(b),
          CLIENT_STATE,
          doc.isReverseCharge ? "Yes" : "No",
          doc.itcEligibility,
          doc.hsn,
          "",
        ]),
      );
      entry++;
    }
  }
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// Register CSV — Zoho preset (own header set/order; rate as fraction;
// amounts with thousands separators, which forces CSV quoting)
// ---------------------------------------------------------------------------

export const ZOHO_HEADERS = [
  "Vendor GSTIN",
  "Vendor Name",
  "Bill No.",
  "Bill Date",
  "Taxable Amount",
  "IGST Amount",
  "CGST Amount",
  "SGST Amount",
  "Cess Amount",
  "Tax Rate",
  "Invoice Total",
  "Supply State",
  "Transaction Type",
  "Reverse Charge",
  "ITC Eligibility",
  "HSN/SAC",
  "Category",
];

function buildZohoCsv(docs: FixtureDoc[]): string {
  const lines = [csvRow(ZOHO_HEADERS)];
  for (const doc of docs) {
    if (!doc.inRegister || !doc.books) continue;
    for (const b of doc.books) {
      lines.push(
        csvRow([
          doc.registerGstin ?? "",
          doc.supplierName,
          doc.invoiceNo,
          isoToDDMMYYYYDash(doc.date),
          indianFormat(b.taxable),
          amountOrBlank(b.igst, indianFormat),
          amountOrBlank(b.cgst, indianFormat),
          amountOrBlank(b.sgst, indianFormat),
          amountOrBlank(b.cess, indianFormat),
          b.rate === null ? "" : String(b.rate / 100),
          indianFormat(value(b)),
          CLIENT_STATE,
          doc.voucherType,
          doc.isReverseCharge ? "Yes" : "No",
          doc.itcEligibility,
          doc.hsn,
          "Purchases",
        ]),
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// Portal JSON — IMS dashboard (schema v2.1, pre-14th) and GSTR-2B (post-generation)
// ---------------------------------------------------------------------------

interface PortalItem {
  num: number;
  itm_det: { txval: number; rt: number; iamt: number; camt: number; samt: number; csamt: number };
}

function toItem(t: TaxAmounts, num: number): PortalItem {
  return {
    num,
    itm_det: {
      txval: t.taxable,
      rt: t.rate ?? 0,
      iamt: t.igst,
      camt: t.cgst,
      samt: t.sgst,
      csamt: t.cess,
    },
  };
}

function buildPortalSections(docs: FixtureDoc[]) {
  const b2b: unknown[] = [];
  const cdnr: unknown[] = [];
  const isd: unknown[] = [];
  const impg: unknown[] = [];
  const eco: unknown[] = [];

  for (const doc of docs) {
    if (!doc.inPortal || !doc.portalSection || !doc.ims) continue;
    const ctin = doc.portalGstin !== undefined ? doc.portalGstin : doc.registerGstin;
    const idt = isoToDDMMYYYYDash(doc.date);
    const val = doc.ims.reduce((acc, t) => acc + value(t), 0);
    const itms = doc.ims.map((t, i) => toItem(t, i + 1));

    if (doc.portalSection === "b2b" || doc.portalSection === "eco") {
      const record = {
        ctin,
        inum: doc.invoiceNo,
        idt,
        val,
        pos: CLIENT_STATE,
        typ: "R",
        itc_eligible: !doc.blocked175,
        blocked_17_5: doc.blocked175,
        itms,
      };
      (doc.portalSection === "b2b" ? b2b : eco).push(record);
    } else if (doc.portalSection === "cdnr") {
      cdnr.push({
        ctin,
        nt: [{ ntnum: doc.invoiceNo, ntdt: idt, ntty: doc.cdnrType ?? "C", val, itms }],
      });
    } else if (doc.portalSection === "isd") {
      isd.push({ ctin, inum: doc.invoiceNo, idt, val, itms });
    } else if (doc.portalSection === "impg") {
      impg.push({ boe_num: doc.invoiceNo, boe_date: idt, port_code: "INNSA1", val, itms });
    }
  }

  return { b2b, cdnr, isd, impg, eco };
}

const SYNTHETIC_NOTE =
  "SYNTHETIC fixture, not exported from the GST portal. The offline-tool/2B JSON " +
  "schema below is docs/ims-desk/04-architecture.md's documented best guess, not a " +
  "verified capture — see fixtures/ims-desk/README.md.";

function buildImsDashboardJson(docs: FixtureDoc[]) {
  return {
    _synthetic: true,
    _note: SYNTHETIC_NOTE,
    schema: "ims_dashboard_v2.1",
    gstin: CLIENT_GSTIN,
    return_period: TAX_PERIOD_PORTAL,
    generated_at: `${TAX_PERIOD_ISO}-13T09:00:00+05:30`, // pre-14th download
    records: buildPortalSections(docs),
  };
}

function buildGstr2bJson(docs: FixtureDoc[]) {
  return {
    _synthetic: true,
    _note: SYNTHETIC_NOTE,
    schema: "gstr2b_v1",
    data: {
      gstin: CLIENT_GSTIN,
      fp: TAX_PERIOD_PORTAL,
      gendt: "15-09-2026", // generated on the 14th+1 per D-021
      ...(FIXTURE_SEED !== DEFAULT_FIXTURE_SEED ? { _seed: FIXTURE_SEED } : {}),
      docdata: buildPortalSections(docs),
    },
  };
}

/**
 * GSTR-2A (S7 packet point 3): the §S2 rejection fixture — a readable
 * download of the WRONG kind for the import portal slot. 2A is the
 * supplier-side view (no IMS action state), so `detectPortalSchema`
 * (engine/portal.ts) must reject any `schema` starting "gstr2a" with
 * `PortalSchemaMismatchError` before a single record is read; this fixture's
 * `records` block is deliberately never reached by that code path, but is
 * shaped plausibly (2A's real b2b/cdnr sections) so the file reads as an
 * honest 2A export, not a stub.
 */
function buildGstr2aJson(docs: FixtureDoc[]) {
  return {
    _synthetic: true,
    _note: SYNTHETIC_NOTE,
    schema: "gstr2a_v1",
    gstin: CLIENT_GSTIN,
    return_period: TAX_PERIOD_PORTAL,
    records: buildPortalSections(docs),
  };
}

// ---------------------------------------------------------------------------
// Write
// ---------------------------------------------------------------------------

/**
 * Output directory and seed, added for `scripts/fixture-drift/run.sh` (card
 * 4). Both fall back to today's behavior when unset: `FIXTURE_OUT_DIR`
 * defaults to this file's own directory (the checked-in fixture location),
 * and `FIXTURE_SEED` defaults to `DEFAULT_FIXTURE_SEED`, which never perturbs
 * output. A non-default `FIXTURE_SEED` stamps a `_seed` key into the GSTR-2B
 * JSON only, purely so a drift check has a deterministic way to force a
 * DIFF against a scratch dir — it is not a randomness seed.
 */
export const DEFAULT_FIXTURE_SEED = "default";
const FIXTURE_SEED = process.env.FIXTURE_SEED ?? DEFAULT_FIXTURE_SEED;
const OUT_DIR = process.env.FIXTURE_OUT_DIR ?? __dirname;

export function generateFixtures(): void {
  const registersDir = join(OUT_DIR, "registers");
  const portalDir = join(OUT_DIR, "portal");
  mkdirSync(registersDir, { recursive: true });
  mkdirSync(portalDir, { recursive: true });

  writeFileSync(
    join(registersDir, "shakti-purchase-register-aug2026-tally.csv"),
    buildTallyCsv(DOCS),
  );
  writeFileSync(
    join(registersDir, "shakti-purchase-register-aug2026-busy.csv"),
    buildBusyCsv(DOCS),
  );
  writeFileSync(
    join(registersDir, "shakti-purchase-register-aug2026-zoho.csv"),
    buildZohoCsv(DOCS),
  );

  writeFileSync(
    join(portalDir, `ims-dashboard-${CLIENT_GSTIN}-${TAX_PERIOD_PORTAL}.json`),
    `${JSON.stringify(buildImsDashboardJson(DOCS), null, 2)}\n`,
  );
  writeFileSync(
    join(portalDir, `gstr2b-${CLIENT_GSTIN}-${TAX_PERIOD_PORTAL}.json`),
    `${JSON.stringify(buildGstr2bJson(DOCS), null, 2)}\n`,
  );
  writeFileSync(
    join(portalDir, `gstr2a-${CLIENT_GSTIN}-${TAX_PERIOD_PORTAL}.json`),
    `${JSON.stringify(buildGstr2aJson(DOCS), null, 2)}\n`,
  );
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  generateFixtures();
  console.log(
    `Wrote ${DOCS.reduce((n, d) => n + (d.inRegister && d.books ? d.books.length : 0), 0)} register rows and fixtures to ${OUT_DIR}`,
  );
}
