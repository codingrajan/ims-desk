// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * SupabaseStore's account half against a fake client at the module seam (no
 * network: fetch throws). Proves only the adapter's own logic — the RPC names
 * and argument shapes it sends, and how 0003's SQLSTATEs map to refusal codes.
 * The database behaviour itself is proven in supabase/tests/members.test.sql.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type SupabaseLike, SupabaseStore } from "./supabase";
import type { SupabaseDocumentsLike } from "./supabase-documents";

type Call = { fn: string; args: unknown };

function fakeClient(replies: Record<string, { data?: unknown; error?: { code: string } }>) {
  const calls: Call[] = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: null } }) },
    rpc: async (fn: string, args: unknown) => {
      calls.push({ fn, args });
      const r = replies[fn] ?? {};
      return {
        data: r.data ?? null,
        error: r.error ? { code: r.error.code, message: `${fn} ${r.error.code}` } : null,
      };
    },
    from: () => {
      throw new Error("not used here");
    },
  };
  return { client: client as unknown as SupabaseLike & SupabaseDocumentsLike, calls };
}

const YOU = { name: "", email: "" };

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("no network in tests");
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("SupabaseStore accounts", () => {
  it("createFirm calls create_firm then set_firm_gstin", async () => {
    const { client, calls } = fakeClient({ create_firm: { data: "f-1" } });
    const r = await new SupabaseStore(client).createFirm({
      firmName: " Mehra ",
      gstin: "27aaffm4821k1z5",
      you: YOU,
    });
    expect(r).toEqual({ ok: true, value: { id: "f-1", name: "Mehra", gstin: "27AAFFM4821K1Z5" } });
    expect(calls).toEqual([
      { fn: "create_firm", args: { firm_name: " Mehra " } },
      { fn: "set_firm_gstin", args: { firm_gstin: "27AAFFM4821K1Z5" } },
    ]);
  });

  it("maps 0003's SQLSTATEs to refusal codes", async () => {
    const { client } = fakeClient({
      invite_member: { error: { code: "42501" } },
      accept_invite: { error: { code: "22023" } },
      remove_member: { error: { code: "23514" } },
    });
    const store = new SupabaseStore(client);
    expect(await store.inviteMember("r@x.invalid", "staff")).toMatchObject({ code: "forbidden" });
    expect(await store.acceptInvite("t", YOU)).toMatchObject({ code: "invite_invalid" });
    expect(await store.removeMember("u")).toMatchObject({ code: "last_admin" });
  });

  it("returns the invite token and sends the argument names 0003 declares", async () => {
    const { client, calls } = fakeClient({ invite_member: { data: "abc" } });
    expect(await new SupabaseStore(client).inviteMember("r@x.invalid", "admin")).toEqual({
      ok: true,
      value: { token: "abc" },
    });
    expect(calls[0]).toEqual({
      fn: "invite_member",
      args: { invite_email: "r@x.invalid", invite_role: "admin" },
    });
  });

  it("a signed-out caller has no session and cannot list invites", async () => {
    const store = new SupabaseStore(fakeClient({}).client);
    expect(await store.currentSession()).toBeNull();
    expect(await store.listInvites()).toMatchObject({ ok: false, code: "forbidden" });
  });
});
