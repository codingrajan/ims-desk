// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { AUDIT_CSV_HEADER, auditCsv, auditCsvFilename } from "./auditCsv";

const row = {
  timeIst: "11 Sep 2026, 14:05 IST",
  who: "Asha Mehra",
  action: "Rejected",
  supplierName: "=cmd|' /C calc'!A0",
  supplierGstin: "07AAACK1234A1Z5",
  invoiceNo: "-2+3",
  fromState: "open",
  toState: "rejected",
  reason: "@SUM(1,2)",
  hash: "ab",
};

describe("auditCsv", () => {
  it("writes the header then one line per row, every cell through the shared sanitizer", () => {
    const csv = auditCsv([row]);
    const [head, line, tail] = csv.split("\r\n");
    expect(head).toBe(AUDIT_CSV_HEADER.join(","));
    expect(line).toBe(
      [
        '"11 Sep 2026, 14:05 IST"',
        "Asha Mehra",
        "Rejected",
        "'=cmd|' /C calc'!A0",
        "07AAACK1234A1Z5",
        "'-2+3",
        "open",
        "rejected",
        '"\'@SUM(1,2)"',
        "ab",
      ].join(","),
    );
    expect(tail).toBe("");
  });

  it("names the file by client and period", () => {
    expect(auditCsvFilename("shakti", "2026-08")).toBe("audit-shakti-2026-08.csv");
  });
});
