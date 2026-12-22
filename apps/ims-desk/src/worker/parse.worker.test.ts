// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Worker parse seam contract test (S3 packet point 3, D-043 role 4):
 * feed the worker shell (`handleParseMessage`) a file the engine rejects,
 * through a real `MessageChannel` (Node's global, structured-clone
 * semantics — the same wire a `postMessage` to a real Worker would use),
 * and assert the structured error crosses intact: code, row number and
 * message, in the ValidationReport shape (`ValidationIssue[]`) — alongside
 * the row-counter progress sequence.
 */
import { describe, expect, it } from "vitest";
import type { ColumnMapping } from "../engine/normalize";
import { type ParseInMessage, type WorkerOutMessage, handleParseMessage } from "./parse.worker";

const MAPPING: ColumnMapping = {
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
};

/** Drive `handleParseMessage` through a real MessageChannel and collect what arrives. */
function runThroughChannel(request: ParseInMessage): Promise<WorkerOutMessage[]> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const received: WorkerOutMessage[] = [];

    port1.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
      received.push(event.data);
      if (event.data.type === "result") {
        port1.close();
        port2.close();
        resolve(received);
      }
    };
    port1.start();

    // The "worker" side: handleParseMessage posts onto port2, which the
    // channel delivers to port1's onmessage above — a real structured clone
    // in between, not an in-process function call.
    handleParseMessage(request, (msg) => port2.postMessage(msg));
  });
}

// A row the engine rejects on three independent grounds at once: missing
// invoice number, an unparseable date, and a GSTIN that fails the checksum
// (D-028's "fails the check digit" case — 36AAGFN2245M1ZZ, same fixture
// used in fixtures.test.ts and normalize.test.ts; correct check digit "2").
const REJECTED_CSV = [
  "GSTIN,Supplier,Doc No.,Doc Date,Doc Type,Taxable Value,IGST,CGST,SGST,Cess,Tax Rate,Place Of Supply",
  "36AAGFN2245M1ZZ,Nandivara Steel Traders,,31-13-2026,Purchase,218900,39402,,,,18%,07",
].join("\n");

describe("worker parse seam (handleParseMessage over a real MessageChannel)", () => {
  it("posts a progress message per row, in order, before the result", async () => {
    const csv = [
      "GSTIN,Supplier,Doc No.,Doc Date,Doc Type,Taxable Value,IGST,CGST,SGST,Cess,Tax Rate,Place Of Supply",
      "08AAFFV3345K1ZV,Varnika Cotton Mills,INV/1,18/08/2026,Purchase,176000,8800,,,,5%,07",
      "06AAAFK7723N1Z3,Kwality Packaging Industries,CN/1,09/08/2026,Credit Note,46500,8370,,,,18%,07",
    ].join("\n");

    const received = await runThroughChannel({
      type: "parse",
      request: { text: csv, mapping: MAPPING },
    });

    const progress = received.filter((m) => m.type === "progress");
    expect(progress).toEqual([
      { type: "progress", rowsParsed: 1, rowsTotal: 2 },
      { type: "progress", rowsParsed: 2, rowsTotal: 2 },
    ]);

    const result = received.find((m) => m.type === "result");
    expect(result?.type).toBe("result");
    if (result?.type === "result") {
      expect(result.result.rowCount).toBe(2);
      expect(result.result.documents).toHaveLength(2);
      expect(result.result.issues).toEqual([]);
    }
  });

  it("a rejected row's structured error crosses the channel intact: code, row, message", async () => {
    const received = await runThroughChannel({
      type: "parse",
      request: { text: REJECTED_CSV, mapping: MAPPING },
    });

    const result = received.find((m) => m.type === "result");
    expect(result?.type).toBe("result");
    if (result?.type !== "result") throw new Error("unreachable");

    expect(result.result.rowCount).toBe(1);
    expect(result.result.documents).toEqual([]);

    const codes = result.result.issues.map((i) => i.code).sort();
    expect(codes).toEqual(["gstin_checksum_mismatch", "invalid_doc_date", "missing_invoice_no"]);

    for (const issue of result.result.issues) {
      expect(issue.rowIndex).toBe(0);
      expect(typeof issue.message).toBe("string");
      expect(issue.message.length).toBeGreaterThan(0);
    }

    const checksumIssue = result.result.issues.find((i) => i.code === "gstin_checksum_mismatch");
    expect(checksumIssue?.message).toContain("check digit");
  });

  it("ignores a non-'parse' message type without throwing", () => {
    const posted: WorkerOutMessage[] = [];
    // @ts-expect-error deliberately the wrong message shape
    handleParseMessage({ type: "not-parse" }, (msg) => posted.push(msg));
    expect(posted).toEqual([]);
  });
});
