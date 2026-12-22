// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S11: the GSTR-3B Table 4 tie-out (05-export.html). Synthetic fixtures only
 * (D-050). The ladder's arithmetic identities are asserted on the fixture
 * month through the Store path, so they hold on the rows a CA actually sees.
 */
import { FIXTURE_FILES, SHAKTI, importPair, readFixture } from "@/store/fixtures.testkit";
import { memoryKV } from "@/store/kv";
import { LocalStore } from "@/store/local";
import { imsStates } from "@/ui/export/model";
import { describe, expect, it } from "vitest";
import { computeTieout, signedTax } from "./tieout";
import type {
  MatchResult,
  NormalizedDocument,
  PortalDocument,
  Reconciliation,
  TaxLine,
} from "./types";

const line = (taxable: number, igst: number): TaxLine => ({
  rate: 18,
  taxableValue: taxable,
  igst,
  cgst: 0,
  sgst: 0,
  cess: 0,
  placeOfSupply: "07",
});
const books = (
  no: string,
  igst: number,
  over: Partial<NormalizedDocument> = {},
): NormalizedDocument => ({
  supplierGstin: "08AAFFV3345K1ZV",
  supplierName: "S",
  invoiceNo: no,
  invoiceNoNorm: no,
  docDate: "2026-08-10",
  docType: "b2b_invoice",
  books: [line(igst * 5, igst)],
  ...over,
});
const ims = (no: string, igst: number, over: Partial<PortalDocument> = {}): PortalDocument => ({
  supplierGstin: "08AAFFV3345K1ZV",
  invoiceNo: no,
  invoiceNoNorm: no,
  docDate: "2026-08-10",
  docType: "b2b_invoice",
  ims: [line(igst * 5, igst)],
  itcEligible: true,
  blockedUnder17_5: false,
  source: "gstr2b",
  section: "b2b",
  ...over,
});
const res = (
  bucket: MatchResult["bucket"],
  b?: NormalizedDocument,
  i?: PortalDocument,
): MatchResult => ({
  bucket,
  ruleTrace: "",
  books: b,
  ims: i,
  imsFiling: i ? "filed" : undefined,
});

describe("computeTieout — the 4A ladder, 4B, 4C", () => {
  const rec: Reconciliation = {
    results: [
      res("matched", books("A", 100), ims("A", 100)), // accepted
      res("mismatched", books("B", 200), ims("B", 180)), // accepted, value difference -20 → +20
      res("not_filed", books("C", 50)), // not filed
      res("mismatched", books("D", 70), ims("D", 70)), // rejected
      res("mismatched", books("E", 30), ims("E", 30)), // pending
      res("in_ims_only", undefined, ims("F", 40)), // open → deemed-acceptable, in 2B not in books
      res("matched", books("G", 90), ims("G", 90, { itcEligible: false, blockedUnder17_5: true })), // 17(5)
      res(
        "matched",
        books("H", 10, { docType: "credit_note" }),
        ims("H", 10, { docType: "credit_note", section: "cdnr" }),
      ), // CN
    ],
    excluded: [
      { reason: "excluded_import", side: "ims", record: ims("BOE", 500, { section: "impg" }) },
      { reason: "excluded_rcm", side: "books", record: books("R", 60, { reverseCharge: true }) },
      {
        reason: "excluded_isd",
        side: "ims",
        record: ims("ISD", 25, { section: "isd", docType: "isd_invoice" }),
      },
    ],
  };
  const states = [
    "accepted",
    "accepted",
    null,
    "rejected",
    "pending",
    "open",
    "accepted",
    "accepted",
  ] as const;

  const t = computeTieout({ reconciliation: rec, imsStates: [...states], rule37a: 15 });

  it("4A(1) imports, 4A(2) nil, 4A(3) RCM from books, 4A(4) ISD", () => {
    expect(t.a1).toEqual({ amount: 500, count: 1 });
    expect(t.a2).toEqual({ amount: 0, count: 0 });
    expect(t.a3).toEqual({ amount: 60, count: 1 });
    expect(t.a4).toEqual({ amount: 25, count: 1 });
  });

  it("4A(5) = 2B after IMS actions: rejected and pended out, undecided in, 17(5) in, credit notes net", () => {
    // A 100 + B 180 + F 40 + G 90 − H 10
    expect(t.a5).toEqual({ amount: 400, count: 5 });
    expect(t.undecided).toBe(1);
    expect(t.aTotal).toBe(500 + 0 + 60 + 25 + 400);
  });

  it("4B(1) is the s.17(5) marker; 4B(2) is the CA's entry; 4C = 4A − 4B", () => {
    expect(t.b1).toEqual({ amount: 90, count: 1 });
    expect(t.b2).toEqual({ amount: 15, entered: true });
    expect(t.c).toBe(t.aTotal - 90 - 15);
  });

  it("an unentered rule-37A figure counts as zero and says so", () => {
    const u = computeTieout({ reconciliation: rec, imsStates: [...states], rule37a: null });
    expect(u.b2).toEqual({ amount: 0, entered: false });
    expect(u.c).toBe(u.aTotal - 90);
  });

  it("the difference lines reconcile books to 4A(5) exactly", () => {
    // books: A100 + B200 + C50 + D70 + E30 + G90 − H10 = 530
    expect(t.books).toEqual({ amount: 530, count: 7 });
    expect(t.difference).toBe(530 - 400);
    const by = Object.fromEntries(t.diffLines.map((l) => [l.key, l]));
    expect(by.not_filed).toMatchObject({ amount: 50, count: 1 });
    expect(by.rejected).toMatchObject({ amount: 70, count: 1 });
    expect(by.pended).toMatchObject({ amount: 30, count: 1 });
    expect(by.value_differences).toMatchObject({ amount: 20, count: 1 });
    expect(by.in_2b_not_in_books).toMatchObject({ amount: -40, count: 1 });
    expect(t.diffLines.reduce((s, l) => s + l.amount, 0)).toBe(t.difference);
  });

  it("with no eligibility column mapped, 4B(1) says it came from the portal marker", () => {
    expect(t.b1Source).toBe("portal");
    expect(t.b1PortalFallback).toBe(0);
  });

  it("signs credit notes negative on either side", () => {
    expect(signedTax("credit_note", [line(100, 18)])).toBe(-18);
    expect(signedTax("isd_credit_note", [line(100, 18)])).toBe(-18);
    expect(signedTax("debit_note", [line(100, 18)])).toBe(18);
  });
});

describe("computeTieout — 4B(1) from the register's eligibility column (S11b, D-057)", () => {
  // The CA's own judgement outranks the supplier's marker: A is blocked in
  // the books though the portal says eligible; G is portal-blocked but the
  // books say eligible. F has no books side, so no register judgement exists.
  const rec: Reconciliation = {
    results: [
      res("matched", books("A", 100, { itcBlocked17_5: true }), ims("A", 100)),
      res(
        "matched",
        books("G", 90, { itcBlocked17_5: false }),
        ims("G", 90, { itcEligible: false, blockedUnder17_5: true }),
      ),
      res("in_ims_only", undefined, ims("F", 40, { itcEligible: false, blockedUnder17_5: true })),
      res("matched", books("K", 20, { itcBlocked17_5: false }), ims("K", 20)),
    ],
    excluded: [],
  };
  const states = ["accepted", "accepted", "accepted", "accepted"] as const;
  const t = computeTieout({ reconciliation: rec, imsStates: [...states], rule37a: null });

  it("reads the books' eligibility where the column is mapped, not the portal marker", () => {
    expect(t.b1Source).toBe("register");
    // A (register-blocked) 100 + F (no books row → portal marker) 40; G is out.
    expect(t.b1).toEqual({ amount: 140, count: 2 });
    expect(t.b1PortalFallback).toBe(1);
  });

  it("4A(5) is unchanged by the 4B(1) source (it is as per 2B)", () => {
    expect(t.a5).toEqual({ amount: 250, count: 4 });
    expect(t.c).toBe(250 - 140);
  });

  it("mapped on an excluded (RCM) row alone still counts; a books row without the key falls back", () => {
    const only = computeTieout({
      reconciliation: {
        results: [res("matched", books("Z", 10), ims("Z", 10, { blockedUnder17_5: true }))],
        excluded: [
          {
            reason: "excluded_rcm",
            side: "books",
            record: books("R", 60, { reverseCharge: true, itcBlocked17_5: false }),
          },
        ],
      },
      imsStates: ["accepted"],
      rule37a: null,
    });
    expect(only.b1Source).toBe("register");
    // Z's register row carries no judgement, so the portal marker decides it.
    expect(only.b1).toEqual({ amount: 10, count: 1 });
    expect(only.b1PortalFallback).toBe(1);
  });
});

describe("computeTieout on the fixture month through the Store (Shakti · Aug 2026, GSTR-2B)", () => {
  it("holds every identity and sources 4A(3) from the register's RCM column", async () => {
    const store = new LocalStore(memoryKV(), {
      tenantId: SHAKTI.clientId,
      actor: { kind: "authenticated", id: "t", name: "t" },
    });
    await importPair(store, readFixture(FIXTURE_FILES.tally), readFixture(FIXTURE_FILES.gstr2b));
    const wl = await store.getWorklist(SHAKTI.clientId, SHAKTI.periodId);
    const states = await imsStates(wl, (id) => store.getDocument(id));
    const t = computeTieout({
      reconciliation: wl.reconciliation,
      imsStates: states,
      rule37a: null,
    });

    expect(t.a3.count).toBeGreaterThanOrEqual(4);
    expect(t.a3.amount).toBeGreaterThan(0);
    expect(t.a1.count).toBe(3);
    expect(t.a4.count).toBe(3);
    expect(t.b1.count).toBe(1);
    // The Tally preset maps "ITC Eligibility" (S11b), so 4B(1) is the register's.
    expect(t.b1Source).toBe("register");
    expect(t.b1PortalFallback).toBe(0);
    const cents = (n: number) => Math.round(n * 100);
    expect(cents(t.aTotal)).toBe(
      cents(t.a1.amount + t.a2.amount + t.a3.amount + t.a4.amount + t.a5.amount),
    );
    expect(cents(t.diffLines.reduce((s, l) => s + l.amount, 0))).toBe(
      cents(t.books.amount - t.a5.amount),
    );
    expect(cents(t.c)).toBe(cents(t.aTotal - t.b1.amount));
  });
});
