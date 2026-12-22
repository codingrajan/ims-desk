// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { AuditEventRow } from "@/kernel/audit";
import type { PeriodHistoryEntry } from "@/store/types";
import { describe, expect, it } from "vitest";
import { filterCounts, filterRows, formatIst, timelineRows } from "./model";

function event(over: Partial<AuditEventRow>): AuditEventRow {
  return {
    id: "e1",
    tenant_id: "t",
    subject_id: "d1",
    version_id: "v1",
    seq: 1,
    action: "approve",
    from_state: "open",
    to_state: "accepted",
    actor_kind: "authenticated",
    actor_id: "u1",
    actor_name: "Asha Mehra",
    actor_email: null,
    actor_ip: null,
    actor_ua: null,
    reason: null,
    content_hash: null,
    meta: {},
    prev_hash: "genesis",
    this_hash: "ab".repeat(32),
    created_at: "2026-09-11T08:35:00.000Z",
    ...over,
  };
}

const DOC = {
  supplierName: "Kaveri Chemicals",
  supplierGstin: "07AAACK1234A1Z5",
  invoiceNo: "KC/88",
};

const ENTRIES: PeriodHistoryEntry[] = [
  {
    kind: "import",
    at: "2026-09-11T08:30:00.000Z",
    batch: { id: "b1", kind: "register", documents: 42, sourceFingerprint: "f1" },
  },
  { kind: "event", at: "2026-09-11T08:35:00.000Z", event: event({}), document: DOC },
  {
    kind: "event",
    at: "2026-09-11T18:40:00.000Z",
    event: event({
      id: "e2",
      subject_id: "d2",
      action: "reject",
      to_state: "rejected",
      reason: "duplicate bill",
      created_at: "2026-09-11T18:40:00.000Z",
    }),
    document: { ...DOC, invoiceNo: "KC/89" },
  },
  {
    kind: "event",
    at: "2026-09-14T18:30:00.000Z",
    event: event({
      id: "e3",
      subject_id: "d3",
      action: "deem",
      to_state: "deemed",
      actor_kind: "system",
      actor_name: "system:deemed",
      created_at: "2026-09-14T18:30:00.000Z",
    }),
    document: null,
  },
];

describe("formatIst", () => {
  it("renders UTC as IST wall-clock (+5:30), crossing midnight", () => {
    expect(formatIst("2026-09-11T08:35:00.000Z")).toBe("11 Sep 2026, 14:05 IST");
    expect(formatIst("2026-09-11T18:40:00.000Z")).toBe("12 Sep 2026, 00:10 IST");
  });
});

describe("timelineRows", () => {
  it("names who, action, doc, reason and IST time for every entry, oldest first", () => {
    const rows = timelineRows(ENTRIES);
    expect(rows.map((r) => [r.filter, r.action, r.who, r.doc, r.reason, r.timeIst])).toEqual([
      ["import", "Imported register · 42 documents", "—", "", "", "11 Sep 2026, 14:00 IST"],
      [
        "accept",
        "Accepted",
        "Asha Mehra",
        "Kaveri Chemicals · KC/88",
        "",
        "11 Sep 2026, 14:05 IST",
      ],
      [
        "reject",
        "Rejected",
        "Asha Mehra",
        "Kaveri Chemicals · KC/89",
        "duplicate bill",
        "12 Sep 2026, 00:10 IST",
      ],
      ["deem", "Deemed accepted", "system:deemed", "d3", "", "15 Sep 2026, 00:00 IST"],
    ]);
  });
});

describe("filters", () => {
  it("filters by action and counts each", () => {
    const rows = timelineRows(ENTRIES);
    expect(filterRows(rows, "all")).toHaveLength(4);
    expect(filterRows(rows, "reject").map((r) => r.reason)).toEqual(["duplicate bill"]);
    expect(filterRows(rows, "pend")).toEqual([]);
    expect(filterCounts(rows)).toMatchObject({
      all: 4,
      import: 1,
      accept: 1,
      reject: 1,
      deem: 1,
      pend: 0,
    });
  });
});
