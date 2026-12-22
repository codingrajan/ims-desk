// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Tie-out: every table the migration directory defines must have a
 * `Database["public"]["Tables"][name]` entry in the generated types.ts
 * (S2, D-051). This reads both sides independently — `create table` names
 * from the migration SQL, key names from the generated source text — rather
 * than importing types.ts (a type-only file has nothing to assert against
 * at runtime), so a stale generator run is caught without needing to run
 * the generator itself in CI.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "../../../..");
const MIGRATIONS_DIR = join(REPO_ROOT, "apps/ims-desk/supabase/migrations");
const TYPES_FILE = join(__dirname, "types.ts");

function migrationTableNames(): string[] {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const sql = files.map((f) => readFileSync(join(MIGRATIONS_DIR, f), "utf8")).join("\n");
  const names = new Set<string>();
  for (const m of sql.matchAll(/^create table (?:if not exists )?([a-zA-Z_]+)\s*\(/gim)) {
    names.add(m[1]);
  }
  return [...names].sort();
}

function generatedTableKeys(): string[] {
  const src = readFileSync(TYPES_FILE, "utf8");
  const tablesBlockMatch = src.match(/Tables:\s*{([\s\S]*?)\n\s*};\s*\n\s*Functions:/);
  if (!tablesBlockMatch) {
    return [];
  }
  // Top-level table keys only — six-space indent, one level under `Tables:`.
  // `Row`/`Insert` nest one level deeper (eight spaces) and are excluded.
  const keys = new Set<string>();
  for (const m of tablesBlockMatch[1].matchAll(/^ {6}([a-zA-Z_]+): \{$/gm)) {
    keys.add(m[1]);
  }
  return [...keys].sort();
}

describe("apps/ims-desk/src/db/types.ts — generated DB types tie out to the migration", () => {
  it("every table the migration directory creates has a Tables entry", () => {
    const expected = migrationTableNames();
    const actual = generatedTableKeys();
    const missing = expected.filter((t) => !actual.includes(t));
    expect(
      missing,
      `tables in the migration but missing from types.ts: ${missing.join(", ")}`,
    ).toEqual([]);
  });

  it("types.ts carries no stray table not in the migration (stale generator run)", () => {
    const expected = migrationTableNames();
    const actual = generatedTableKeys();
    const stray = actual.filter((t) => !expected.includes(t));
    expect(stray, `tables in types.ts but not in the migration: ${stray.join(", ")}`).toEqual([]);
  });
});
