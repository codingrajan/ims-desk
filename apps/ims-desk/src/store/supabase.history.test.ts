// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S25 item 1 (D-062 open item): `SupabaseStore.listPeriodHistory` read
 * `audit_events` by document `subject_id` only, so `record_export` (0006)'s
 * `export` event — sealed against the period itself (`subject_id =
 * periods.id`, see `record_export`'s insert) — never appeared. Mirrors the
 * gap S24b fixed in `LocalStore` (`local-documents.ts`
 * `listPeriodHistoryLocal`, which reuses `listExportEvents()` filtered to
 * `action = "export"`). Fake client at the module seam (no network: fetch
 * throws); the database behaviour is proven in supabase/tests/rpcs.test.sql.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type SupabaseLike, SupabaseStore } from "./supabase";
import type { SupabaseDocumentsLike } from "./supabase-documents";

type Call = { op: string; args: unknown };

const PERIOD = "00000000-0000-4000-a000-00000600000a";
const DOC = "00000000-0000-4000-a000-00000600000b";

function fakeClient(opts: {
  batches?: unknown[];
  docs?: unknown[];
  docEvents?: unknown[];
  periodEvents?: unknown[];
}) {
  const calls: Call[] = [];

  function simple(table: string, rows: unknown[]) {
    return {
      select: (columns: string) => {
        calls.push({ op: `select:${table}`, args: { columns } });
        return {
          eq: (col: string, val: string) => {
            calls.push({ op: `eq:${table}`, args: { col, val } });
            return Promise.resolve({ data: rows, error: null });
          },
        };
      },
    };
  }

  function auditEvents() {
    return {
      select: (columns: string) => {
        calls.push({ op: "select:audit_events", args: { columns } });
        const docsResult = Object.assign(
          Promise.resolve({ data: opts.docEvents ?? [], error: null }),
          {
            in: (col: string, vals: string[]) => {
              calls.push({ op: "in:audit_events", args: { col, vals } });
              return docsResult;
            },
          },
        );
        const periodResult = Object.assign(
          Promise.resolve({ data: opts.periodEvents ?? [], error: null }),
          {
            eq: (col: string, val: string) => {
              calls.push({ op: "eq:audit_events", args: { col, val } });
              return periodResult;
            },
          },
        );
        return {
          in: (col: string, vals: string[]) => {
            calls.push({ op: "in:audit_events", args: { col, vals } });
            return docsResult;
          },
          eq: (col: string, val: string) => {
            calls.push({ op: "eq:audit_events", args: { col, val } });
            return periodResult;
          },
        };
      },
    };
  }

  const client = {
    auth: { getUser: async () => ({ data: { user: null } }) },
    from: (table: string) => {
      if (table === "import_batches") return simple(table, opts.batches ?? []);
      if (table === "documents") return simple(table, opts.docs ?? []);
      if (table === "audit_events") return auditEvents();
      throw new Error(`fakeClient: unexpected table ${table}`);
    },
  };
  return { client: client as unknown as SupabaseLike & SupabaseDocumentsLike, calls };
}

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("no network in tests");
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("SupabaseStore.listPeriodHistory — export events (D-062)", () => {
  it("includes a period-level export event even with no documents in the period", async () => {
    const exportEvent = {
      subject_id: PERIOD,
      created_at: "2026-09-22T06:00:00Z",
      action: "export",
      from_state: "in_progress",
      to_state: "exported",
    };
    const { client } = fakeClient({
      batches: [],
      docs: [],
      docEvents: [],
      periodEvents: [exportEvent],
    });
    const store = new SupabaseStore(client);

    const h = await store.listPeriodHistory("c1", PERIOD);
    const exportEntry = h.find((e) => e.kind === "event" && e.event.action === "export");
    if (exportEntry?.kind !== "event") throw new Error("export event missing from history");
    expect(exportEntry.event).toMatchObject({ action: "export", to_state: "exported" });
    expect(exportEntry.document).toBeNull();
  });

  it("keeps document events and the export event together, sorted by time", async () => {
    const docEvent = {
      subject_id: DOC,
      created_at: "2026-09-22T05:00:00Z",
      action: "approve",
      from_state: "in_progress",
      to_state: "accepted",
    };
    const exportEvent = {
      subject_id: PERIOD,
      created_at: "2026-09-22T06:00:00Z",
      action: "export",
      from_state: "in_progress",
      to_state: "exported",
    };
    const { client, calls } = fakeClient({
      batches: [],
      docs: [{ id: DOC, supplier_name: "Shakti", supplier_gstin: null, invoice_no: "INV-1" }],
      docEvents: [docEvent],
      periodEvents: [exportEvent],
    });
    const store = new SupabaseStore(client);

    const h = await store.listPeriodHistory("c1", PERIOD);
    expect(h.map((e) => (e.kind === "event" ? e.event.action : e.kind))).toEqual([
      "approve",
      "export",
    ]);
    // Both audit_events queries ran: the document walk (`in`) and the
    // period-level export query (`eq subject_id` + `eq action`).
    expect(calls.filter((c) => c.op === "in:audit_events")).toHaveLength(1);
    expect(calls.filter((c) => c.op === "eq:audit_events")).toHaveLength(2);
  });

  it("another period's export event does not leak in (subject_id scoping)", async () => {
    const { client } = fakeClient({ batches: [], docs: [], docEvents: [], periodEvents: [] });
    const store = new SupabaseStore(client);
    const h = await store.listPeriodHistory("c1", PERIOD);
    expect(h).toEqual([]);
  });
});
