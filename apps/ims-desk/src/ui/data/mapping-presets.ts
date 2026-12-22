// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Register column-mapping presets (D-008: "import mapping saved per client,
 * with source presets"). `detectSourcePreset` (engine/normalize.ts, S3) names
 * Tally/Busy/Zoho from the header row; `DEFAULT_MAPPINGS` below is this
 * build's hard-coded default `ColumnMapping` for each, read straight off the
 * three fixture registers' real header rows
 * (fixtures/ims-desk/registers/shakti-purchase-register-aug2026-*.csv) — not
 * guessed. A client's confirmed mapping is then saved keyed by
 * (clientId, preset) so the next month's import for the same client carries
 * it forward without asking again.
 */
import type { ColumnMapping, SourcePreset } from "@/engine/normalize";
import type { KV } from "@/store/kv";

export const DEFAULT_MAPPINGS: Record<Exclude<SourcePreset, "unknown">, ColumnMapping> = {
  tally: {
    supplierGstin: "GST No.",
    supplierName: "Party Name",
    invoiceNo: "Voucher No.",
    docDate: "Bill Dt.",
    docType: "Voucher Type",
    taxableValue: "Taxable Amt",
    igst: "IGST Amt",
    cgst: "CGST Amt",
    sgst: "SGST/UTGST Amt",
    cess: "Cess Amt",
    rate: "Rate",
    placeOfSupply: "Place of Supply",
    reverseCharge: "Is Reverse Charge",
    itcEligibility: "ITC Eligibility",
  },
  busy: {
    supplierGstin: "GSTIN",
    supplierName: "Supplier",
    invoiceNo: "Doc No.",
    docDate: "Doc Date",
    docType: "Doc Type",
    taxableValue: "Taxable Value",
    igst: "IGST",
    cgst: "CGST",
    sgst: "SGST",
    cess: "Cess",
    rate: "Tax Rate",
    placeOfSupply: "Place Of Supply",
    reverseCharge: "RCM Applicable",
    itcEligibility: "ITC Status",
  },
  zoho: {
    supplierGstin: "Vendor GSTIN",
    supplierName: "Vendor Name",
    invoiceNo: "Bill No.",
    docDate: "Bill Date",
    docType: "Transaction Type",
    taxableValue: "Taxable Amount",
    igst: "IGST Amount",
    cgst: "CGST Amount",
    sgst: "SGST Amount",
    cess: "Cess Amount",
    rate: "Tax Rate",
    placeOfSupply: "Supply State",
    reverseCharge: "Reverse Charge",
    itcEligibility: "ITC Eligibility",
  },
};

/** The ColumnMapping fields the wizard shows, in mockup order (identity, then values, then classification). */
export const MAPPING_FIELD_ORDER: Array<{
  key: keyof ColumnMapping;
  label: string;
  group: string;
}> = [
  { key: "supplierName", label: "Supplier name", group: "Identity and keys" },
  { key: "supplierGstin", label: "Supplier GSTIN", group: "Identity and keys" },
  { key: "invoiceNo", label: "Invoice number", group: "Identity and keys" },
  { key: "docDate", label: "Invoice date", group: "Identity and keys" },
  { key: "taxableValue", label: "Taxable value", group: "Values and tax heads" },
  { key: "igst", label: "IGST", group: "Values and tax heads" },
  { key: "cgst", label: "CGST", group: "Values and tax heads" },
  { key: "sgst", label: "SGST / UTGST", group: "Values and tax heads" },
  { key: "cess", label: "Compensation cess", group: "Values and tax heads" },
  { key: "rate", label: "Rate (%)", group: "Values and tax heads" },
  { key: "placeOfSupply", label: "Place of supply", group: "Values and tax heads" },
  { key: "docType", label: "Document type", group: "Classification and eligibility" },
  // S11: optional — RCM rows are excluded before matching and feed GSTR-3B 4A(3).
  { key: "reverseCharge", label: "Reverse charge (RCM)", group: "Classification and eligibility" },
  // S11b: optional — the register's own eligibility is GSTR-3B 4B(1)'s source (D-057).
  {
    key: "itcEligibility",
    label: "ITC eligibility (s.17(5))",
    group: "Classification and eligibility",
  },
];

function key(clientId: string, preset: SourcePreset): string {
  return `mapping:${clientId}:${preset}`;
}

export interface SavedMapping {
  mapping: ColumnMapping;
  confirmedAt: string;
}

export async function getSavedMapping(
  kv: KV,
  clientId: string,
  preset: SourcePreset,
): Promise<SavedMapping | null> {
  return (await kv.get<SavedMapping>(key(clientId, preset))) ?? null;
}

export async function saveMapping(
  kv: KV,
  clientId: string,
  preset: SourcePreset,
  mapping: ColumnMapping,
): Promise<void> {
  await kv.set<SavedMapping>(key(clientId, preset), {
    mapping,
    confirmedAt: new Date().toISOString(),
  });
}

/** The mapping wizard's starting point: the client's saved mapping, else the built-in default. */
export async function resolveMapping(
  kv: KV,
  clientId: string,
  preset: SourcePreset,
  headers: string[],
): Promise<{ mapping: ColumnMapping; carried: boolean }> {
  const saved = await getSavedMapping(kv, clientId, preset);
  if (saved) return { mapping: saved.mapping, carried: true };

  if (preset === "unknown") {
    // The eligibility column stays unset until the CA picks one: a guessed
    // column would label 4B(1) "from your register" when it is not (S11b).
    const blank = Object.fromEntries(
      MAPPING_FIELD_ORDER.filter((f) => f.key !== "itcEligibility").map((f) => [
        f.key,
        headers[0] ?? "",
      ]),
    ) as unknown as ColumnMapping;
    return { mapping: blank, carried: false };
  }
  return { mapping: DEFAULT_MAPPINGS[preset], carried: false };
}
