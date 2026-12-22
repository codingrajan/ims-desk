// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { computeClock, formatDayMonth, formatHeaderStamp } from "./clock";

const AUG_2026 = "2026-08";

describe("computeClock — monthly client", () => {
  it("generates 2B on the 14th and the 3B wall on the 20th of the following month", () => {
    const r = computeClock(
      { taxPeriod: AUG_2026, qrmp: false, stateCode: "07" },
      new Date("2026-09-01T00:00:00Z"),
    );
    expect(r.gen2bDate).toBe("2026-09-14");
    expect(r.dueDate).toBe("2026-09-20");
  });

  it("stage is info with more than 3 days to go (mockup: 7 days -> info)", () => {
    const r = computeClock(
      { taxPeriod: AUG_2026, qrmp: false, stateCode: "07" },
      new Date("2026-09-07T00:00:00Z"),
    );
    expect(r.daysToGen2b).toBe(7);
    expect(r.stage).toBe("info");
  });

  it("stage is caution at exactly T-3 (mockup: 3 days -> caution, the live state)", () => {
    const r = computeClock(
      { taxPeriod: AUG_2026, qrmp: false, stateCode: "07" },
      new Date("2026-09-11T00:00:00Z"),
    );
    expect(r.daysToGen2b).toBe(3);
    expect(r.stage).toBe("caution");
  });

  it("stage is danger at T-2 and T-1 (mockup: 2 days -> danger; 02-ux.md: no panic-red before T-2)", () => {
    const twoDays = computeClock(
      { taxPeriod: AUG_2026, qrmp: false, stateCode: "07" },
      new Date("2026-09-12T00:00:00Z"),
    );
    expect(twoDays.daysToGen2b).toBe(2);
    expect(twoDays.stage).toBe("danger");

    const oneDay = computeClock(
      { taxPeriod: AUG_2026, qrmp: false, stateCode: "07" },
      new Date("2026-09-13T00:00:00Z"),
    );
    expect(oneDay.daysToGen2b).toBe(1);
    expect(oneDay.stage).toBe("danger");
  });

  it("stage is locked on and after generation day (mockup: 0 -> locked)", () => {
    const onDay = computeClock(
      { taxPeriod: AUG_2026, qrmp: false, stateCode: "07" },
      new Date("2026-09-14T00:00:00Z"),
    );
    expect(onDay.daysToGen2b).toBe(0);
    expect(onDay.stage).toBe("locked");

    const afterDay = computeClock(
      { taxPeriod: AUG_2026, qrmp: false, stateCode: "07" },
      new Date("2026-09-20T00:00:00Z"),
    );
    expect(afterDay.daysToGen2b).toBe(0);
    expect(afterDay.stage).toBe("locked");
  });

  it("crosses a year boundary (Dec period -> Jan generation)", () => {
    const r = computeClock(
      { taxPeriod: "2026-12", qrmp: false, stateCode: "07" },
      new Date("2027-01-01T00:00:00Z"),
    );
    expect(r.gen2bDate).toBe("2027-01-14");
    expect(r.dueDate).toBe("2027-01-20");
  });
});

describe("computeClock — QRMP client", () => {
  it("generates 2B on the 14th of the month after the QUARTER ends, not the period month (mockup: Jul-Sep -> 14 Oct)", () => {
    const r = computeClock(
      { taxPeriod: AUG_2026, qrmp: true, stateCode: "07" },
      new Date("2026-09-11T00:00:00Z"),
    );
    expect(r.gen2bDate).toBe("2026-10-14");
    expect(r.quarterLabel).toBe("Jul-Sep 2026");
  });

  it("Delhi (07) files in the 24th QRMP group, matching the mockup's own note", () => {
    const r = computeClock(
      { taxPeriod: AUG_2026, qrmp: true, stateCode: "07" },
      new Date("2026-09-11T00:00:00Z"),
    );
    expect(r.dueDate).toBe("2026-10-24");
  });

  it("Category-X states (e.g. Maharashtra, 27) file by the 22nd", () => {
    const r = computeClock(
      { taxPeriod: AUG_2026, qrmp: true, stateCode: "27" },
      new Date("2026-09-11T00:00:00Z"),
    );
    expect(r.dueDate).toBe("2026-10-22");
  });

  it("stages key off the QRMP generation date, same boundaries as monthly", () => {
    const r = computeClock(
      { taxPeriod: AUG_2026, qrmp: true, stateCode: "07" },
      new Date("2026-10-11T00:00:00Z"),
    );
    expect(r.daysToGen2b).toBe(3);
    expect(r.stage).toBe("caution");
  });

  it("a period at the start of a quarter still resolves to that quarter's end", () => {
    const r = computeClock(
      { taxPeriod: "2026-07", qrmp: true, stateCode: "07" },
      new Date("2026-08-01T00:00:00Z"),
    );
    expect(r.quarterLabel).toBe("Jul-Sep 2026");
    expect(r.gen2bDate).toBe("2026-10-14");
  });
});

describe("formatDayMonth (D-066/F-04, S27 item 3: voice rule's 'D Mon')", () => {
  it("renders 'D Mon' with no leading zero and no year", () => {
    expect(formatDayMonth("2026-09-14")).toBe("14 Sep");
    expect(formatDayMonth("2026-09-20")).toBe("20 Sep");
    expect(formatDayMonth("2026-01-05")).toBe("5 Jan");
  });
});

describe("formatHeaderStamp (D-066/F-05, S27 item 6: dashboard topbar-right stamp)", () => {
  it("renders 'Weekday D Mon YYYY · IST' (IST calendar date, not UTC's)", () => {
    // 2026-01-01T00:00:00Z is 05:30 IST the same day — a fixed, independently
    // verifiable instant (a real Thursday), not the reconciliation clock's
    // frozen fixture: this stamp is a decorative "what day is it" readout.
    expect(formatHeaderStamp(new Date("2026-01-01T00:00:00Z"))).toBe("Thu 1 Jan 2026 · IST");
  });

  it("IST is ahead of UTC, so a late-UTC instant can already be the next IST day", () => {
    // 2026-01-01T20:00:00Z = 2026-01-02T01:30 IST.
    expect(formatHeaderStamp(new Date("2026-01-01T20:00:00Z"))).toBe("Fri 2 Jan 2026 · IST");
  });
});
