// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * 05 §8 "GSTIN enumeration": no custom "does this GSTIN exist" endpoint is
 * ever exposed. Walks every `route.ts` under `src/app/api/`, prints the list,
 * and fails if any route takes a GSTIN from its path (`[gstin]` segment) or
 * its query string. Firm-scoped lookups happen through RLS, not a route.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const API = path.resolve(__dirname, "..");

function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) return routes(p);
    return name === "route.ts" ? [p] : [];
  });
}

describe("no GSTIN-probe endpoint (05 §8)", () => {
  it("no route has a gstin path segment or reads a gstin query parameter", () => {
    const found = routes(API).map((f) => path.relative(API, f));
    expect(found).toContain(path.join("webhooks", "razorpay", "route.ts")); // the walk sees the tree
    const offenders = routes(API).filter((f) => {
      const rel = path.relative(API, f);
      const text = readFileSync(f, "utf8");
      return (
        /\[[^\]]*gstin[^\]]*\]/i.test(rel) || /searchParams\.get\(\s*["'`][^"'`]*gstin/i.test(text)
      );
    });
    expect(offenders.map((f) => path.relative(API, f))).toEqual([]);
  });
});
