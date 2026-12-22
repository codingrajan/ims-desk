// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { type HealthDeps, checkHealth } from "./check";

function deps(overrides: Partial<Omit<HealthDeps, "now">> & { now: Date }): HealthDeps {
  return {
    now: () => overrides.now,
    supabaseConfigured: overrides.supabaseConfigured ?? (() => false),
    pingDb: overrides.pingDb ?? (async () => true),
    lastCronAt: overrides.lastCronAt ?? (async () => null),
  };
}

const NOW = new Date("2026-09-22T10:00:00Z");

describe("checkHealth", () => {
  it("local mode: Supabase not configured reads db not-configured and 200", async () => {
    const result = await checkHealth(deps({ now: NOW, supabaseConfigured: () => false }));
    expect(result.status).toBe(200);
    expect(result.body.db).toBe("not-configured");
    expect(result.body.cron).toEqual({ lastAt: null, ageHours: null, stale: false });
  });

  it("configured + db ok + no heartbeat yet: 200, not stale", async () => {
    const result = await checkHealth(
      deps({
        now: NOW,
        supabaseConfigured: () => true,
        pingDb: async () => true,
        lastCronAt: async () => null,
      }),
    );
    expect(result.status).toBe(200);
    expect(result.body.db).toBe("ok");
    expect(result.body.cron.stale).toBe(false);
  });

  it("configured + db ok + heartbeat 25h old: 200, not stale", async () => {
    const lastAt = new Date(NOW.getTime() - 25 * 3_600_000);
    const result = await checkHealth(
      deps({
        now: NOW,
        supabaseConfigured: () => true,
        pingDb: async () => true,
        lastCronAt: async () => lastAt,
      }),
    );
    expect(result.status).toBe(200);
    expect(result.body.cron.ageHours).toBeCloseTo(25, 6);
    expect(result.body.cron.stale).toBe(false);
  });

  it("configured + db ok + heartbeat exactly 26h old: not stale (boundary is exclusive)", async () => {
    const lastAt = new Date(NOW.getTime() - 26 * 3_600_000);
    const result = await checkHealth(
      deps({
        now: NOW,
        supabaseConfigured: () => true,
        pingDb: async () => true,
        lastCronAt: async () => lastAt,
      }),
    );
    expect(result.status).toBe(200);
    expect(result.body.cron.stale).toBe(false);
  });

  it("configured + db ok + heartbeat 27h old: 503, stale", async () => {
    const lastAt = new Date(NOW.getTime() - 27 * 3_600_000);
    const result = await checkHealth(
      deps({
        now: NOW,
        supabaseConfigured: () => true,
        pingDb: async () => true,
        lastCronAt: async () => lastAt,
      }),
    );
    expect(result.status).toBe(503);
    expect(result.body.cron.stale).toBe(true);
    expect(result.body.cron.ageHours).toBeCloseTo(27, 6);
  });

  it("configured + db ping fails: 503 even with a fresh heartbeat", async () => {
    const lastAt = new Date(NOW.getTime() - 1 * 3_600_000);
    const result = await checkHealth(
      deps({
        now: NOW,
        supabaseConfigured: () => true,
        pingDb: async () => false,
        lastCronAt: async () => lastAt,
      }),
    );
    expect(result.status).toBe(503);
    expect(result.body.db).toBe("error");
    expect(result.body.cron.stale).toBe(false);
  });
});
