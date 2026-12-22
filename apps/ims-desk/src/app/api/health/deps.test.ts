// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { healthDeps } from "./deps";

/**
 * D-052: no network in any test. `global.fetch` is stubbed on every call — to throw, or
 * (last block) to answer from memory — so a passing suite proves `deps.ts` never lets a
 * real request reach the network. S18b (finding 5a): configuration is the URL plus the
 * ANON key; the service-role key neither configures the route nor is ever sent.
 */
const KEYS = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;

const saved: Record<string, string | undefined> = {};
const originalFetch = global.fetch;

beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    Reflect.deleteProperty(process.env, k);
  }
  global.fetch = vi.fn(() => {
    throw new Error("no network in tests — D-052");
  }) as unknown as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
  for (const k of KEYS) {
    if (saved[k] === undefined) Reflect.deleteProperty(process.env, k);
    else process.env[k] = saved[k];
  }
});

describe("healthDeps (unconfigured — no Supabase env)", () => {
  it("supabaseConfigured is false with no env", () => {
    expect(healthDeps.supabaseConfigured()).toBe(false);
  });

  it("the service-role key alone does not configure it (the route never uses it)", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "SYNTHETIC-service-role";
    expect(healthDeps.supabaseConfigured()).toBe(false);
  });

  it("pingDb short-circuits to false without calling fetch", async () => {
    await expect(healthDeps.pingDb()).resolves.toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("lastCronAt short-circuits to null without calling fetch", async () => {
    await expect(healthDeps.lastCronAt()).resolves.toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe("healthDeps (configured — fetch throws)", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "SYNTHETIC-anon";
  });

  it("supabaseConfigured is true once the URL and anon key are set", () => {
    expect(healthDeps.supabaseConfigured()).toBe(true);
  });

  it("pingDb catches the thrown fetch and resolves false", async () => {
    await expect(healthDeps.pingDb()).resolves.toBe(false);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("lastCronAt catches the thrown fetch and resolves null", async () => {
    await expect(healthDeps.lastCronAt()).resolves.toBeNull();
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("healthDeps (configured — fetch answers from memory)", () => {
  it("calls health_heartbeat with the anon key, never the service-role key", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "SYNTHETIC-anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "SYNTHETIC-service-role";
    const calls: Array<{ url: string; init: RequestInit }> = [];
    global.fetch = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify("2026-09-22T09:00:00+00:00"), { status: 200 });
    }) as unknown as typeof fetch;

    await expect(healthDeps.pingDb()).resolves.toBe(true);
    await expect(healthDeps.lastCronAt()).resolves.toEqual(new Date("2026-09-22T09:00:00Z"));
    expect(calls.map((c) => c.url)).toEqual([
      "https://example.supabase.co/rest/v1/rpc/health_heartbeat",
      "https://example.supabase.co/rest/v1/rpc/health_heartbeat",
    ]);
    const sent = JSON.stringify(calls.map((c) => c.init.headers));
    expect(sent).toContain("SYNTHETIC-anon");
    expect(sent).not.toContain("SYNTHETIC-service-role");
  });
});
