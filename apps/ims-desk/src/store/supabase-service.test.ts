// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S18 packet 4b: the cron data path. `SupabaseServiceStore.listFirmAdminEmails`
 * against a structural fake of the service-role client (UNTESTED LIVE until
 * keys row 1), and `LocalStore` still refusing a session-less caller.
 * No network: fetch throws for the whole file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryKV } from "./kv";
import { LocalStore } from "./local";
import { type ServiceSupabaseLike, SupabaseServiceStore } from "./supabase-service";
import type { Role } from "./types";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("network call in a test");
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

interface Row {
  user_id: string;
  firm_id: string;
  role: Role;
}

function fake(
  rows: Row[],
  users: Record<string, string | null>,
  opts: { membersError?: string; authErrorFor?: string } = {},
) {
  const filters: Array<[string, string]> = [];
  const lookedUp: string[] = [];
  const client: ServiceSupabaseLike = {
    from: () => ({
      select: () => {
        const q = {
          eq(col: "firm_id" | "role", val: string) {
            filters.push([col, val]);
            return q;
          },
          // biome-ignore lint/suspicious/noThenProperty: PromiseLike fake of a PostgREST builder
          then(resolve: (r: unknown) => unknown) {
            if (opts.membersError) {
              return Promise.resolve(
                resolve({ data: null, error: { code: "XX000", message: opts.membersError } }),
              );
            }
            const data = rows.filter((r) =>
              filters.every(([c, v]) => (c === "firm_id" ? r.firm_id === v : r.role === v)),
            );
            return Promise.resolve(resolve({ data, error: null }));
          },
        };
        return q as never;
      },
    }),
    auth: {
      admin: {
        getUserById: async (id: string) => {
          lookedUp.push(id);
          if (id === opts.authErrorFor)
            return { data: { user: null }, error: { message: "auth down" } };
          return { data: { user: id in users ? { id, email: users[id] } : null }, error: null };
        },
      },
    },
  };
  return { client, filters, lookedUp };
}

const ROWS: Row[] = [
  { user_id: "u-a1", firm_id: "F-A", role: "admin" },
  { user_id: "u-a2", firm_id: "F-A", role: "staff" },
  { user_id: "u-a3", firm_id: "F-A", role: "admin" },
  { user_id: "u-b1", firm_id: "F-B", role: "admin" },
];
const USERS = {
  "u-a1": "asha@mehra.invalid",
  "u-a2": "ravi@mehra.invalid",
  "u-a3": null,
  "u-b1": "bina@other.invalid",
};

describe("SupabaseServiceStore.listFirmAdminEmails", () => {
  it("returns only firm A's admins with an address; staff, other firms and blank emails are out", async () => {
    const f = fake(ROWS, USERS);
    const r = await new SupabaseServiceStore(f.client).listFirmAdminEmails("F-A");
    expect(r).toEqual({ ok: true, value: ["asha@mehra.invalid"] });
    expect(f.filters).toEqual([
      ["firm_id", "F-A"],
      ["role", "admin"],
    ]);
    expect(f.lookedUp).toEqual(["u-a1", "u-a3"]);
  });

  it("no admin with an address: an empty list, not an error", async () => {
    const f = fake(ROWS, { ...USERS, "u-a1": null });
    expect(await new SupabaseServiceStore(f.client).listFirmAdminEmails("F-A")).toEqual({
      ok: true,
      value: [],
    });
  });

  it("a members read error or an auth lookup error refuses the whole call", async () => {
    const m = fake(ROWS, USERS, { membersError: "boom" });
    expect(await new SupabaseServiceStore(m.client).listFirmAdminEmails("F-A")).toEqual({
      ok: false,
      code: "refused",
      message: "boom",
    });
    const a = fake(ROWS, USERS, { authErrorFor: "u-a3" });
    expect(await new SupabaseServiceStore(a.client).listFirmAdminEmails("F-A")).toEqual({
      ok: false,
      code: "refused",
      message: "auth down",
    });
  });

  it("an empty firm id is refused before any read", async () => {
    const f = fake(ROWS, USERS);
    expect((await new SupabaseServiceStore(f.client).listFirmAdminEmails("")).ok).toBe(false);
    expect(f.filters).toEqual([]);
  });

  it("no network", () => {
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("LocalStore keeps refusing session-less callers", () => {
  it("listMembers() with no signed-in profile: forbidden", async () => {
    const store = new LocalStore(memoryKV(), {
      tenantId: "local",
      actor: { kind: "authenticated", id: null, name: "local profile" },
    });
    const r = await store.listMembers();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("forbidden");
  });
});
