// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S18b item 2: the retention cron through a fake store (the database half —
 * the window, the cascade, the auth.users cleanup — is proven in
 * supabase/tests/retention.test.sql), the store against a structural fake of
 * the service-role client, and the route's gates. No network: fetch throws.
 */
import { type RetentionSupabaseLike, SupabaseRetentionStore } from "@/store/supabase-service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetRateLimits } from "../../_lib/rateLimit";
import { GET } from "./route";
import { type PurgeStore, runPurgeCron } from "./run";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("network call in a test");
    }),
  );
  for (const k of ["CRON_SECRET", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) {
    vi.stubEnv(k, "");
  }
});
afterEach(() => {
  resetRateLimits();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function fakeStore(due: string[], outcomes: Record<string, "ok" | "55000" | "XX000">) {
  const purged: string[] = [];
  const store: PurgeStore = {
    listDueFirms: async () => ({ ok: true, value: due }),
    purgeFirm: async (id) => {
      purged.push(id);
      const o = outcomes[id] ?? "ok";
      return o === "ok"
        ? { ok: true, deletionLogId: `log-${id}` }
        : { ok: false, code: o, message: o };
    },
  };
  return { store, purged };
}

describe("runPurgeCron", () => {
  it("not configured: 503, nothing attempted", async () => {
    expect(await runPurgeCron(null)).toEqual({
      status: 503,
      body: { ok: false, error: "not_configured", due: 0, purged: 0, refused: 0, failed: 0 },
    });
  });

  it("purges every due firm, once each, in the listed order", async () => {
    const { store, purged } = fakeStore(["f1", "f2"], {});
    const r = await runPurgeCron(store);
    expect(purged).toEqual(["f1", "f2"]);
    expect(r).toEqual({
      status: 200,
      body: { ok: true, due: 2, purged: 2, refused: 0, failed: 0 },
    });
  });

  it("a firm the database refuses (window not elapsed, 55000) is counted refused, not failed", async () => {
    const { store } = fakeStore(["f1", "f2"], { f2: "55000" });
    const r = await runPurgeCron(store);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, due: 2, purged: 1, refused: 1, failed: 0 });
  });

  it("any other error fails the run (500) after trying the rest", async () => {
    const { store, purged } = fakeStore(["f1", "f2", "f3"], { f2: "XX000" });
    const r = await runPurgeCron(store);
    expect(purged).toEqual(["f1", "f2", "f3"]);
    expect(r).toEqual({
      status: 500,
      body: { ok: false, due: 3, purged: 2, refused: 0, failed: 1 },
    });
  });

  it("a list error purges nothing", async () => {
    const purgeFirm = vi.fn();
    const r = await runPurgeCron({
      listDueFirms: async () => ({ ok: false, code: "refused", message: "boom" }),
      purgeFirm,
    });
    expect(r.status).toBe(500);
    expect(r.body.error).toBe("list_failed");
    expect(purgeFirm).not.toHaveBeenCalled();
  });

  it("the response body names no firm", async () => {
    const { store } = fakeStore(["11111111-1111-4111-8111-111111111111"], {});
    const r = await runPurgeCron(store);
    expect(JSON.stringify(r.body)).not.toContain("11111111");
  });
});

describe("SupabaseRetentionStore (structural fake of the service-role client)", () => {
  function fakeClient(due: string[], errorFor?: string) {
    const calls: Array<[string, unknown]> = [];
    const client = {
      rpc: async (fn: string, args?: { target_firm_id: string }) => {
        calls.push([fn, args]);
        if (fn === "purge_due_firms") return { data: due, error: null };
        if (args?.target_firm_id === errorFor) {
          return { data: null, error: { code: "55000", message: "window not elapsed" } };
        }
        return { data: `log-${args?.target_firm_id}`, error: null };
      },
    } as unknown as RetentionSupabaseLike;
    return { client, calls };
  }

  it("lists through purge_due_firms and purges through purge_expired_firm", async () => {
    const { client, calls } = fakeClient(["f1", "f2"], "f2");
    const r = await runPurgeCron(new SupabaseRetentionStore(client));
    expect(calls).toEqual([
      ["purge_due_firms", undefined],
      ["purge_expired_firm", { target_firm_id: "f1" }],
      ["purge_expired_firm", { target_firm_id: "f2" }],
    ]);
    expect(r.body).toEqual({ ok: true, due: 2, purged: 1, refused: 1, failed: 0 });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("GET /api/cron/purge", () => {
  const req = (auth?: string) =>
    new Request("http://localhost/api/cron/purge", {
      headers: auth ? { authorization: auth } : {},
    });

  it("no CRON_SECRET: 401, fail closed", async () => {
    expect((await GET(req("Bearer anything"))).status).toBe(401);
  });

  it("wrong secret: 401", async () => {
    vi.stubEnv("CRON_SECRET", "SYNTHETIC-cron");
    expect((await GET(req("Bearer nope"))).status).toBe(401);
  });

  it("right secret, no service role: 503 not_configured, nothing fetched", async () => {
    vi.stubEnv("CRON_SECRET", "SYNTHETIC-cron");
    const res = await GET(req("Bearer SYNTHETIC-cron"));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("not_configured");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
