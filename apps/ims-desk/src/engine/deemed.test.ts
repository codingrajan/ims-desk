// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S11: deemed transitions on a fake clock (QRMP-aware, D-021). Pure — the
 * cron route applies the plan through the Store (app/api/cron/deemed).
 */
import { describe, expect, it } from "vitest";
import { type DeemCandidate, applyDeemed, istDate } from "./deemed";

const cand = (over: Partial<DeemCandidate>): DeemCandidate => ({
  id: "d1",
  clientId: "monthly",
  taxPeriod: "2026-08",
  side: "ims",
  state: "open",
  classification: "matchable",
  inImsUnfiled: false,
  ...over,
});
const clocks = {
  monthly: { qrmp: false, stateCode: "07" },
  quarterly: { qrmp: true, stateCode: "07" },
};

describe("applyDeemed (pure, fake clock)", () => {
  it("a monthly period's open IMS record is deemed from 00:00 IST on the 14th of the next month", () => {
    const before = new Date("2026-09-13T18:29:59Z"); // 23:59:59 IST, 13 Sep
    const at = new Date("2026-09-13T18:30:00Z"); // 00:00:00 IST, 14 Sep
    expect(istDate(before)).toBe("2026-09-13");
    expect(istDate(at)).toBe("2026-09-14");
    expect(applyDeemed(before, [cand({})], clocks).deem).toEqual([]);
    expect(applyDeemed(at, [cand({})], clocks).deem).toEqual([
      { id: "d1", gen2bDate: "2026-09-14" },
    ]);
  });

  it("QRMP: a quarter's month waits for the quarter's 2B, not the monthly date", () => {
    const now = new Date("2026-09-20T09:30:00Z"); // 15:00 IST, 20 Sep
    const docs = [
      cand({ id: "m-jul", clientId: "monthly", taxPeriod: "2026-07" }),
      cand({ id: "q-jul", clientId: "quarterly", taxPeriod: "2026-07" }),
    ];
    const plan = applyDeemed(now, docs, clocks);
    expect(plan.deem.map((d) => d.id)).toEqual(["m-jul"]);
    expect(plan.skipped.notDue).toBe(1);
    const oct = applyDeemed(new Date("2026-10-14T09:30:00Z"), docs, clocks);
    expect(oct.deem).toEqual([
      { id: "m-jul", gen2bDate: "2026-08-14" },
      { id: "q-jul", gen2bDate: "2026-10-14" },
    ]);
  });

  it("only open, filed, non-excluded IMS-side documents are deemed; the rest are counted by reason", () => {
    const now = new Date("2026-09-15T09:30:00Z");
    const plan = applyDeemed(
      now,
      [
        cand({ id: "ok" }),
        cand({ id: "acc", state: "accepted" }),
        cand({ id: "pen", state: "pending" }),
        cand({ id: "rej", state: "rejected" }),
        cand({ id: "dmd", state: "deemed" }),
        cand({ id: "exc", classification: "excluded_isd" }),
        cand({ id: "unf", inImsUnfiled: true }),
        cand({ id: "bks", side: "books" }),
        cand({ id: "nck", clientId: "nobody" }),
      ],
      clocks,
    );
    expect(plan.deem.map((d) => d.id)).toEqual(["ok"]);
    expect(plan.skipped).toEqual({
      books: 1,
      notOpen: 4,
      excluded: 1,
      unfiled: 1,
      noClock: 1,
      notDue: 0,
    });
  });

  it("is idempotent in effect: a deemed document is never planned again", () => {
    const now = new Date("2026-09-15T09:30:00Z");
    expect(applyDeemed(now, [cand({ state: "deemed" })], clocks).deem).toEqual([]);
  });
});
