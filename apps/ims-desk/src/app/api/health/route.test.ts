// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

/** No Supabase env in the test run → the real `healthDeps` stay in "not-configured" mode,
 * so this exercises the actual `route.ts` wiring without any network call. */
describe("GET /api/health", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    Reflect.deleteProperty(process.env, "NEXT_PUBLIC_SUPABASE_URL");
    Reflect.deleteProperty(process.env, "NEXT_PUBLIC_SUPABASE_ANON_KEY");
    global.fetch = vi.fn(() => {
      throw new Error("no network in tests — D-052");
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("returns 200 with db not-configured in local mode", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.db).toBe("not-configured");
    expect(body.cron.stale).toBe(false);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
