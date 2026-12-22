// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S18b item 5/6: SupabaseStore's calls into 0006 — `ingest_batch`,
 * `record_export` and the audited `tieout_inputs` write — against a fake
 * client at the module seam (no network: fetch throws). Proves only the
 * adapter's own logic: the RPC names and argument shapes it sends and how the
 * SQLSTATEs map to refusals. The database behaviour (tenancy, audit chaining)
 * is proven in supabase/tests/rpcs.test.sql. UNTESTED LIVE (keys row 1).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type SupabaseLike, SupabaseStore } from "./supabase";
import type { SupabaseDocumentsLike } from "./supabase-documents";

type Call = { op: string; args: unknown };

const PERIOD = "00000000-0000-4000-a000-00000600000a";
const HASH = "b".repeat(64);

function fakeClient(opts: {
  rpc?: Record<string, { data?: unknown; error?: { code: string } }>;
  tieoutRows?: Array<{ rule37a_amount: number | null }>;
  upsertError?: { code: string };
}) {
  const calls: Call[] = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: null } }) },
    rpc: async (fn: string, args: unknown) => {
      calls.push({ op: `rpc:${fn}`, args });
      const r = opts.rpc?.[fn] ?? {};
      return {
        data: r.data ?? null,
        error: r.error ? { code: r.error.code, message: `${fn} ${r.error.code}` } : null,
      };
    },
    from: (table: string) => ({
      select: (columns: string) => ({
        eq: (col: string, val: string) => {
          calls.push({ op: `select:${table}`, args: { columns, [col]: val } });
          return Promise.resolve({ data: opts.tieoutRows ?? [], error: null });
        },
      }),
      upsert: (values: unknown) => {
        calls.push({ op: `upsert:${table}`, args: values });
        return Promise.resolve({
          data: null,
          error: opts.upsertError ? { ...opts.upsertError, message: "upsert" } : null,
        });
      },
    }),
  };
  return { client: client as unknown as SupabaseLike & SupabaseDocumentsLike, calls };
}

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("no network in tests");
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("recordExport → record_export (0006)", () => {
  const input = {
    clientId: "c1",
    periodId: PERIOD,
    kind: "csv" as const,
    actionCounts: { accept: 2, reject: 1, pend: 0, total: 3 },
    contentHash: HASH,
  };

  it("sends the period, kind, counts and hash; maps the returned row", async () => {
    const { client, calls } = fakeClient({
      rpc: {
        record_export: {
          data: {
            id: "e1",
            created_at: "2026-09-22T06:00:00Z",
            actor_name: "a1@x.invalid",
            actor_email: "a1@x.invalid",
          },
        },
      },
    });
    const r = await new SupabaseStore(client).recordExport(input);
    expect(calls).toEqual([
      {
        op: "rpc:record_export",
        args: {
          period_id: PERIOD,
          kind: "csv",
          action_counts: { accept: 2, reject: 1, pend: 0, total: 3 },
          content_hash: HASH,
        },
      },
    ]);
    expect(r).toEqual({
      ok: true,
      value: {
        id: "e1",
        clientId: "c1",
        periodId: PERIOD,
        kind: "csv",
        actionCounts: { accept: 2, reject: 1, pend: 0, total: 3 },
        contentHash: HASH,
        createdAt: "2026-09-22T06:00:00Z",
        actorName: "a1@x.invalid",
        actorEmail: "a1@x.invalid",
      },
    });
  });

  it("another firm's period (P0002) is not_found; bad input (22023) is refused", async () => {
    const other = fakeClient({ rpc: { record_export: { error: { code: "P0002" } } } });
    expect((await new SupabaseStore(other.client).recordExport(input)).ok).toBe(false);
    expect(await new SupabaseStore(other.client).recordExport(input)).toMatchObject({
      code: "not_found",
    });
    const bad = fakeClient({ rpc: { record_export: { error: { code: "22023" } } } });
    expect(await new SupabaseStore(bad.client).recordExport(input)).toMatchObject({
      code: "refused",
    });
  });
});

describe("tie-out figure → tieout_inputs (audited by 0006's triggers)", () => {
  it("setTieoutInput upserts the period's rounded figure", async () => {
    const { client, calls } = fakeClient({});
    expect(await new SupabaseStore(client).setTieoutInput("c1", PERIOD, 1234.567)).toEqual({
      ok: true,
      value: null,
    });
    expect(calls).toEqual([
      { op: "upsert:tieout_inputs", args: { period_id: PERIOD, rule37a_amount: 1234.57 } },
    ]);
  });

  it("null clears the figure (an audited update to 'unentered', not a delete)", async () => {
    const { client, calls } = fakeClient({});
    await new SupabaseStore(client).setTieoutInput("c1", PERIOD, null);
    expect(calls).toEqual([
      { op: "upsert:tieout_inputs", args: { period_id: PERIOD, rule37a_amount: null } },
    ]);
  });

  it("a negative or non-finite figure is refused before any call", async () => {
    const { client, calls } = fakeClient({});
    const store = new SupabaseStore(client);
    expect((await store.setTieoutInput("c1", PERIOD, -1)).ok).toBe(false);
    expect((await store.setTieoutInput("c1", PERIOD, Number.NaN)).ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("an RLS refusal (42501) is forbidden", async () => {
    const { client } = fakeClient({ upsertError: { code: "42501" } });
    expect(await new SupabaseStore(client).setTieoutInput("c1", PERIOD, 1)).toMatchObject({
      ok: false,
      code: "forbidden",
    });
  });

  it("getTieoutInput reads the period's row; none is null", async () => {
    const some = fakeClient({ tieoutRows: [{ rule37a_amount: 1500 }] });
    expect(await new SupabaseStore(some.client).getTieoutInput("c1", PERIOD)).toBe(1500);
    expect(some.calls).toEqual([
      { op: "select:tieout_inputs", args: { columns: "rule37a_amount", period_id: PERIOD } },
    ]);
    const none = fakeClient({ tieoutRows: [] });
    expect(await new SupabaseStore(none.client).getTieoutInput("c1", PERIOD)).toBeNull();
  });
});

describe("ingestBatch → ingest_batch (0006)", () => {
  it("sends the period id, kind, fingerprint and one record per document", async () => {
    const { client, calls } = fakeClient({
      rpc: {
        ingest_batch: {
          data: { duplicate: false, batch_id: "b1", new: 1, changed: 0, unchanged: 0 },
        },
      },
    });
    const r = await new SupabaseStore(client).ingestBatch({
      clientId: "c1",
      periodId: PERIOD,
      sourceFingerprint: "f".repeat(64),
      kind: "register",
      documents: [
        {
          supplierGstin: "27AAAPA1234A1Z5",
          supplierName: "Supplier",
          invoiceNo: "INV-1",
          invoiceNoNorm: "INV1",
          docDate: "2026-08-05",
          docType: "b2b_invoice",
          books: [
            {
              rate: 18,
              taxableValue: 1000,
              igst: 180,
              cgst: 0,
              sgst: 0,
              cess: 0,
              placeOfSupply: "27",
            },
          ],
        },
      ],
    });
    expect(r).toMatchObject({ duplicate: false, batchId: "b1", documentsNew: 1 });
    expect(calls).toHaveLength(1);
    const sent = calls[0] as { op: string; args: Record<string, unknown> };
    expect(sent.op).toBe("rpc:ingest_batch");
    expect(sent.args).toMatchObject({
      period_id: PERIOD,
      kind: "register",
      source_fingerprint: "f".repeat(64),
    });
    const [rec] = sent.args.records as Array<Record<string, unknown>>;
    expect(rec).toMatchObject({ classification: "matchable", content: { side: "books" } });
    expect(rec.document_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rec.content_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
