// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { memoryKV } from "@/store/kv";
import type { Client, Member } from "@/store/types";
import { FIXTURE_CLIENTS } from "@/ui/data/clients";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { actualCronRunsForDay } from "./cronRuns";
import { runBuilderDigestCron, runT3DigestCron } from "./digestRunners";

// S19b (D-059): `clients` is now an explicit dependency (same seam as
// `listMembers`), not a compile-time `FIXTURE_CLIENTS` import inside
// `digestRunners.ts`. Most tests below still want the fixture data's clock
// math (see the comment above), so they inject it explicitly.
const withFixtureClients = async () => FIXTURE_CLIENTS;

// Both "shakti" and "ganpati" (monthly, Aug 2026 period) hit T-3 (2026-09-14
// minus 3 days) on 2026-09-11 — the fixture's own DASHBOARD_NOW day
// (src/ui/dashboard/clientRhythm.ts). "vasant" is QRMP, a different quarter's
// clock, and is not at T-3 that day. Neither shakti ("in_progress") nor
// ganpati ("not_started") is "exported"/"done" (reconciliation.test.ts), so
// both stay in scope under the caution-or-danger-and-not-exported rule.
const T3_DAY = new Date("2026-09-11T04:00:00Z");
const NEXT_DAY = new Date("2026-09-12T04:00:00Z");

const throwingFetchMock = vi.fn(() => {
  throw new Error("network call attempted in a test — never allowed (D-052)");
});
const throwingFetch = throwingFetchMock as unknown as typeof fetch;

const ADMIN: Member = { userId: "u1", email: "admin@firm.invalid", name: "Admin", role: "admin" };
const STAFF: Member = { userId: "u2", email: "staff@firm.invalid", name: "Staff", role: "staff" };

const withMembers = (members: Member[]) => async () => ({ ok: true as const, value: members });
const refusedMembers = async () => ({
  ok: false as const,
  code: "forbidden" as const,
  message: "Sign in to a firm first.",
});

let kv: ReturnType<typeof memoryKV>;

beforeEach(() => {
  kv = memoryKV();
  throwingFetchMock.mockClear();
});

describe("runT3DigestCron", () => {
  it("when Store.listMembers() refuses (no signed-in session): not_configured, never touches fetch", async () => {
    const result = await runT3DigestCron({
      now: T3_DAY,
      kv,
      fetchImpl: throwingFetch,
      listMembers: refusedMembers,
      clients: withFixtureClients,
    });
    expect(result.skipped).toBe(false);
    expect(result.sends).toHaveLength(1); // one firm in the fixture data
    expect(result.sends[0].result).toMatchObject({ ok: false, code: "not_configured" });
    expect(throwingFetchMock).not.toHaveBeenCalled();
  });

  it("sends only to admin members' emails, never staff, listing every at-risk client", async () => {
    const sentBodies: string[] = [];
    const okFetch = vi.fn(async (_url, init: RequestInit) => {
      sentBodies.push(String(init.body));
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;

    const result = await runT3DigestCron({
      now: T3_DAY,
      kv,
      fetchImpl: okFetch,
      apiKey: "re_test",
      listMembers: withMembers([ADMIN, STAFF]),
      clients: withFixtureClients,
    });

    expect(result.sends).toHaveLength(1); // one email per firm
    expect(result.sends[0].result).toEqual({ ok: true });
    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]).toContain("admin@firm.invalid");
    expect(sentBodies[0]).not.toContain("staff@firm.invalid");
    expect(sentBodies[0]).toContain("Shakti Polymers");
    expect(sentBodies[0]).toContain("Ganpati Industries");
    expect(sentBodies[0]).not.toContain("Vasant Traders");
  });

  it("a staff-only firm (no admin email) is treated as not_configured, not an error", async () => {
    const result = await runT3DigestCron({
      now: T3_DAY,
      kv,
      fetchImpl: throwingFetch,
      listMembers: withMembers([STAFF]),
      clients: withFixtureClients,
    });
    expect(result.sends[0].result).toMatchObject({ ok: false, code: "not_configured" });
    expect(throwingFetchMock).not.toHaveBeenCalled();
  });

  it("is idempotent per (IST) day: a second run the same day is a no-op", async () => {
    const okFetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    const okFetch = okFetchMock as unknown as typeof fetch;
    const listMembers = withMembers([ADMIN]);

    const first = await runT3DigestCron({
      now: T3_DAY,
      kv,
      fetchImpl: okFetch,
      apiKey: "re_test",
      listMembers,
      clients: withFixtureClients,
    });
    expect(first.skipped).toBe(false);
    expect(okFetchMock).toHaveBeenCalledTimes(1);

    const second = await runT3DigestCron({
      now: new Date(T3_DAY.getTime() + 60_000),
      kv,
      fetchImpl: okFetch,
      apiKey: "re_test",
      listMembers,
      clients: withFixtureClients,
    });
    expect(second).toEqual({ skipped: true, reason: "already ran today (IST)", sends: [] });
    expect(okFetchMock).toHaveBeenCalledTimes(1); // still just once
  });

  it("runs again on the next IST day", async () => {
    const okFetch = vi.fn(
      async () => new Response(null, { status: 200 }),
    ) as unknown as typeof fetch;
    const listMembers = withMembers([ADMIN]);
    await runT3DigestCron({
      now: T3_DAY,
      kv,
      fetchImpl: okFetch,
      apiKey: "re_test",
      listMembers,
      clients: withFixtureClients,
    });
    const second = await runT3DigestCron({
      now: NEXT_DAY,
      kv,
      fetchImpl: okFetch,
      apiKey: "re_test",
      listMembers,
      clients: withFixtureClients,
    });
    expect(second.skipped).toBe(false);
  });

  it("the 60/day send cap refuses the send but does not throw", async () => {
    const okFetch = vi.fn(
      async () => new Response(null, { status: 200 }),
    ) as unknown as typeof fetch;
    // Pre-spend the day's cap (IST key must match T3_DAY's).
    await kv.set("email-send-count:2026-09-11", 60);
    const result = await runT3DigestCron({
      now: T3_DAY,
      kv,
      fetchImpl: okFetch,
      apiKey: "re_test",
      listMembers: withMembers([ADMIN]),
      clients: withFixtureClients,
    });
    expect(result.sends[0].result).toMatchObject({ ok: false, code: "cap_reached" });
  });

  it("records the digest cron run", async () => {
    await runT3DigestCron({
      now: T3_DAY,
      kv,
      fetchImpl: throwingFetch,
      listMembers: refusedMembers,
    });
    expect(await actualCronRunsForDay(kv, T3_DAY)).toBe(1);
  });

  it("with no `clients` dep injected (server local-mode has no store, D-059): nothing at risk, zero sends", async () => {
    const result = await runT3DigestCron({
      now: T3_DAY,
      kv,
      fetchImpl: throwingFetch,
      listMembers: withMembers([ADMIN]),
    });
    expect(result.skipped).toBe(false);
    expect(result.sends).toEqual([]);
    expect(throwingFetchMock).not.toHaveBeenCalled();
  });

  it("reads clients through the injected `clients` seam, not a fixture array", async () => {
    const sentBodies: string[] = [];
    const okFetch = vi.fn(async (_url, init: RequestInit) => {
      sentBodies.push(String(init.body));
      return new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    const acme: Client = {
      id: "acme",
      firmId: "acme-firm",
      name: "Acme Test Co",
      gstin: "07AABCS1234F1ZT",
      qrmp: false,
      stateCode: "07",
    };

    const result = await runT3DigestCron({
      now: T3_DAY,
      kv,
      fetchImpl: okFetch,
      apiKey: "re_test",
      listMembers: withMembers([ADMIN]),
      clients: async () => [acme],
    });

    expect(result.sends).toHaveLength(1);
    expect(result.sends[0].result).toEqual({ ok: true });
    expect(sentBodies[0]).toContain("Acme Test Co");
    expect(sentBodies[0]).not.toContain("Shakti Polymers");
    expect(sentBodies[0]).not.toContain("Ganpati Industries");
  });
});

describe("runBuilderDigestCron", () => {
  it("without DIGEST_RECIPIENTS (the builder's own address): not_configured, never touches fetch", async () => {
    const result = await runBuilderDigestCron({
      now: T3_DAY,
      kv,
      fetchImpl: throwingFetch,
      env: {},
    });
    expect(result.sends[0].result).toMatchObject({ ok: false, code: "not_configured" });
    expect(throwingFetchMock).not.toHaveBeenCalled();
  });

  it("is idempotent per (IST) day", async () => {
    const okFetch = vi.fn(
      async () => new Response(null, { status: 200 }),
    ) as unknown as typeof fetch;
    const env = { DIGEST_RECIPIENTS: "builder@firm.invalid" };
    const first = await runBuilderDigestCron({
      now: T3_DAY,
      kv,
      fetchImpl: okFetch,
      apiKey: "re_test",
      env,
    });
    expect(first.skipped).toBe(false);
    const second = await runBuilderDigestCron({
      now: T3_DAY,
      kv,
      fetchImpl: okFetch,
      apiKey: "re_test",
      env,
    });
    expect(second.skipped).toBe(true);
  });
});
