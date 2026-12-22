// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { CSV_FORMULA_TRIGGERS, sanitizeCell, toCsv } from "./csv";

describe("sanitizeCell (05 §8: one shared formula-injection sanitizer)", () => {
  it("prefix-quotes the classic DDE payload", () => {
    expect(sanitizeCell("=cmd|' /C calc'!A0")).toBe("'=cmd|' /C calc'!A0");
  });

  it.each(["=", "+", "-", "@", "\t", "\r"])("prefix-quotes a cell starting with %j", (ch) => {
    expect(sanitizeCell(`${ch}SUM(A1:A2)`)).toBe(`'${ch}SUM(A1:A2)`);
  });

  it("names exactly the six triggers 05 §8 lists", () => {
    expect([...CSV_FORMULA_TRIGGERS].sort()).toEqual(["\t", "\r", "+", "-", "=", "@"].sort());
  });

  it("leaves ordinary text, empty cells and a mid-string trigger alone", () => {
    expect(sanitizeCell("Shakti Polymers")).toBe("Shakti Polymers");
    expect(sanitizeCell("")).toBe("");
    expect(sanitizeCell("a=b")).toBe("a=b");
    expect(sanitizeCell(" =1")).toBe(" =1");
  });

  it("stringifies numbers and nulls; a plain negative decimal stays a number (D-056)", () => {
    expect(sanitizeCell(1200)).toBe("1200");
    expect(sanitizeCell(-5)).toBe("-5");
    expect(sanitizeCell("-84200.40")).toBe("-84200.40");
    expect(sanitizeCell("-5+1")).toBe("'-5+1");
    expect(sanitizeCell("-1e3")).toBe("'-1e3");
    expect(sanitizeCell("-5,000")).toBe("'-5,000");
    expect(sanitizeCell("-")).toBe("'-");
    expect(sanitizeCell("-2+3+cmd|' /C calc'!A0")).toBe("'-2+3+cmd|' /C calc'!A0");
    expect(sanitizeCell(null)).toBe("");
    expect(sanitizeCell(undefined)).toBe("");
  });
});

describe("toCsv", () => {
  it("sanitizes every cell, header included, then RFC 4180-quotes", () => {
    const csv = toCsv([
      ["name", '=HYPERLINK("http://x")'],
      ["Acme, Inc", 'say "hi"'],
      ["line\nbreak", "@SUM(1)"],
    ]);
    expect(csv).toBe(
      [
        'name,"\'=HYPERLINK(""http://x"")"',
        '"Acme, Inc","say ""hi"""',
        '"line\nbreak",\'@SUM(1)',
        "",
      ].join("\r\n"),
    );
  });

  it("quotes a cell whose sanitized form starts with a quote-worthy CR", () => {
    expect(toCsv([["\rX"]])).toBe('"\'\rX"\r\n');
  });

  it("the DDE payload survives a round trip as inert text", () => {
    expect(toCsv([["=cmd|' /C calc'!A0"]])).toBe("'=cmd|' /C calc'!A0\r\n");
  });
});
