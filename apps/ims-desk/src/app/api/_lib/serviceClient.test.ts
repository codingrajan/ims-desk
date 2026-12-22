// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * 05 §6 / S18 packet 4b, S18b item 4 (role-6 finding 5b): the service-role
 * client is used only by the files named in `ALLOWED` — its constructor, the
 * Razorpay webhook route and the cron routes that need it — never by "any
 * file under app/api/". Two halves: the constructor itself (null without keys,
 * no network), and a walk over `src/` proving no other file names the key or
 * imports the constructor or the service-role store.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createClient = vi.fn((..._args: unknown[]) => ({ fake: true }));
vi.mock("@supabase/supabase-js", () => ({ createClient: (...a: unknown[]) => createClient(...a) }));

const { serviceRoleClient, serviceStore } = await import("./serviceClient");

beforeEach(() => {
  createClient.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("network call in a test");
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("serviceRoleClient", () => {
  it("missing URL or key: null, and no client is constructed", () => {
    expect(serviceRoleClient({})).toBeNull();
    expect(serviceRoleClient({ NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co" })).toBeNull();
    expect(serviceRoleClient({ SUPABASE_SERVICE_ROLE_KEY: "SYNTHETIC" })).toBeNull();
    expect(serviceStore({})).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
  });

  it("both set: one client, no session persistence, no network", () => {
    const env = {
      NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "SYNTHETIC",
    };
    expect(serviceRoleClient(env)).toEqual({ fake: true });
    expect(createClient).toHaveBeenCalledWith("https://x.supabase.co", "SYNTHETIC", {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    expect(serviceStore(env)).not.toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

const SRC = path.resolve(__dirname, "../../..");

/**
 * The only files allowed on the service-role path (05 §6: `/api/cron/*` and the
 * webhook route). Named one by one: a new user-facing route under `app/api/`
 * that reaches for the key fails here until someone adds it on purpose.
 */
const ALLOWED = [
  path.join("app", "api", "_lib", "serviceClient.ts"),
  path.join("app", "api", "webhooks", "razorpay", "route.ts"),
  path.join("app", "api", "cron", "purge", "route.ts"),
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) return walk(p);
    return /\.(ts|tsx|js|jsx|mjs)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

/** What makes a file part of the service-role path. */
const MARKERS: Array<[string, RegExp]> = [
  ["names the key", /SUPABASE_SERVICE_ROLE_KEY/],
  ["imports the constructor", /from\s+["'][^"']*_lib\/serviceClient["']/],
  ["imports the service-role store", /from\s+["'][^"']*store\/supabase-service["']/],
];

describe("service-role boundary (walk of src/)", () => {
  it("every file on the service-role path is on the named allowlist", () => {
    const files = walk(SRC);
    expect(files.length).toBeGreaterThan(50); // the walk actually found the tree
    const onPath = files.flatMap((f) => {
      const text = readFileSync(f, "utf8");
      return MARKERS.filter(([, re]) => re.test(text)).map(([why]) => ({
        file: path.relative(SRC, f),
        why,
      }));
    });
    // Enumerated, not counted: the list is printed on failure.
    expect(onPath.filter((x) => !ALLOWED.includes(x.file))).toEqual([]);
    expect(onPath.map((x) => x.file)).toContain(
      path.join("app", "api", "_lib", "serviceClient.ts"),
    );
  });

  it("every allowlisted file exists (a rename cannot silently widen the list)", () => {
    for (const f of ALLOWED) expect(statSync(path.join(SRC, f)).isFile(), f).toBe(true);
  });

  it("/api/health is not on the path (finding 5a: public route, anon key only)", () => {
    const text = readFileSync(path.join(SRC, "app", "api", "health", "deps.ts"), "utf8");
    expect(text).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY|serviceClient|supabase-service/);
    expect(text).toMatch(/NEXT_PUBLIC_SUPABASE_ANON_KEY/);
  });

  it("the service-role store neither reads env nor builds a client", () => {
    const text = readFileSync(path.join(SRC, "store", "supabase-service.ts"), "utf8");
    expect(text).not.toMatch(/process\.env/);
    expect(text).not.toMatch(/createClient\(|from\s+["']@supabase\/supabase-js["']/);
  });
});
