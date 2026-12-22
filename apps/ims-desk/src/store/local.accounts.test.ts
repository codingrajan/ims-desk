// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * LocalStore's account half (S12): firm, members, invites, the local
 * profile session. The database twin of every refusal here is proven in
 * supabase/tests/members.test.sql; these hold the local adapter to the same
 * rules. No network: fetch throws for the whole file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryKV } from "./kv";
import type { KV } from "./kv";
import { LocalStore } from "./local";

const ctx = {
  tenantId: "local",
  actor: { kind: "authenticated" as const, id: null, name: "local profile" },
};
const ASHA = { name: "Asha Mehra", email: "asha@mehra.invalid" };
const RAVI = { name: "Ravi Kumar", email: "ravi@mehra.invalid" };
const NEHA = { name: "Neha Shah", email: "neha@mehra.invalid" };

let kv: KV;
let store: LocalStore;

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("no network in tests");
  });
  kv = memoryKV();
  store = new LocalStore(kv, ctx);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function firmWithAsha() {
  const r = await store.createFirm({ firmName: "Mehra & Associates", gstin: null, you: ASHA });
  if (!r.ok) throw new Error(r.message);
  return r.value;
}

async function invite(email: string, role: "admin" | "staff" = "staff") {
  const r = await store.inviteMember(email, role);
  if (!r.ok) throw new Error(r.message);
  return r.value.token;
}

describe("createFirm", () => {
  it("makes the caller the firm's admin and signs them in", async () => {
    const firm = await firmWithAsha();
    const s = await store.currentSession();
    expect(s?.firm).toEqual(firm);
    expect(s?.member).toMatchObject({ name: ASHA.name, email: ASHA.email, role: "admin" });
  });

  it("stores a valid GSTIN normalised and refuses one that fails the check digit", async () => {
    const bad = await store.createFirm({ firmName: "F", gstin: "27AAFFM4821K1Z4", you: ASHA });
    expect(bad).toMatchObject({ ok: false, code: "refused" });
    const good = await store.createFirm({ firmName: "F", gstin: " 27aaffm4821k1z5 ", you: ASHA });
    expect(good).toMatchObject({ ok: true, value: { gstin: "27AAFFM4821K1Z5" } });
  });

  it("refuses a blank firm name and a second firm on the same device", async () => {
    expect(await store.createFirm({ firmName: "  ", gstin: null, you: ASHA })).toMatchObject({
      ok: false,
      code: "refused",
    });
    await firmWithAsha();
    expect(await store.createFirm({ firmName: "Other", gstin: null, you: NEHA })).toMatchObject({
      ok: false,
      code: "conflict",
    });
  });
});

describe("invites", () => {
  it("an admin's invite stores only the token's hash", async () => {
    await firmWithAsha();
    const token = await invite(RAVI.email);
    expect(token).toMatch(/^[0-9a-f]{48}$/);
    const raw = JSON.stringify(await kv.get("acct:invites"));
    expect(raw).not.toContain(token);
    const pending = await store.listInvites();
    expect(pending).toMatchObject({ ok: true, value: [{ email: RAVI.email, role: "staff" }] });
  });

  it("the named invitee joins with the invited role and becomes the session", async () => {
    await firmWithAsha();
    const token = await invite(RAVI.email);
    const r = await store.acceptInvite(token, RAVI);
    expect(r.ok).toBe(true);
    expect((await store.currentSession())?.member).toMatchObject({
      email: RAVI.email,
      role: "staff",
    });
    const members = await store.listMembers();
    expect(members.ok && members.value.map((m) => `${m.email}=${m.role}`).sort()).toEqual([
      "asha@mehra.invalid=admin",
      "ravi@mehra.invalid=staff",
    ]);
  });

  it("staff cannot invite", async () => {
    await firmWithAsha();
    await store.acceptInvite(await invite(RAVI.email), RAVI);
    expect(await store.inviteMember(NEHA.email, "staff")).toMatchObject({
      ok: false,
      code: "forbidden",
    });
    expect(await store.listInvites()).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("refuses a wrong email, a reused token, an unknown token and an expired one", async () => {
    await firmWithAsha();
    const token = await invite(RAVI.email);
    expect(await store.acceptInvite(token, NEHA)).toMatchObject({ ok: false, code: "forbidden" });
    expect(await store.acceptInvite("00", RAVI)).toMatchObject({ ok: false, code: "not_found" });
    expect((await store.acceptInvite(token, RAVI)).ok).toBe(true);
    expect(await store.acceptInvite(token, RAVI)).toMatchObject({
      ok: false,
      code: "invite_invalid",
    });

    await store.switchProfile((await store.listProfiles())[0].userId);
    const late = await invite(NEHA.email);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 8 * 24 * 3600 * 1000);
    expect(await store.acceptInvite(late, NEHA)).toMatchObject({
      ok: false,
      code: "invite_invalid",
    });
  });

  it("refuses to invite someone already in the firm, and a re-invite replaces the pending one", async () => {
    await firmWithAsha();
    expect(await store.inviteMember("ASHA@mehra.invalid", "staff")).toMatchObject({
      ok: false,
      code: "conflict",
    });
    const first = await invite(RAVI.email);
    await invite(RAVI.email, "admin");
    const pending = await store.listInvites();
    expect(pending.ok && pending.value).toHaveLength(1);
    expect(await store.acceptInvite(first, RAVI)).toMatchObject({ ok: false, code: "not_found" });
  });
});

describe("roles and removal", () => {
  it("the last admin can be neither removed nor demoted", async () => {
    await firmWithAsha();
    const asha = (await store.currentSession())!.member.userId;
    expect(await store.removeMember(asha)).toMatchObject({ ok: false, code: "last_admin" });
    expect(await store.setMemberRole(asha, "staff")).toMatchObject({
      ok: false,
      code: "last_admin",
    });
  });

  it("an admin removes staff; staff cannot remove or change roles", async () => {
    await firmWithAsha();
    const asha = (await store.currentSession())!.member.userId;
    await store.acceptInvite(await invite(RAVI.email), RAVI);
    const ravi = (await store.currentSession())!.member.userId;

    expect(await store.removeMember(asha)).toMatchObject({ ok: false, code: "forbidden" });
    expect(await store.setMemberRole(ravi, "admin")).toMatchObject({
      ok: false,
      code: "forbidden",
    });

    await store.switchProfile(asha);
    expect(await store.removeMember("no-such-user")).toMatchObject({
      ok: false,
      code: "not_found",
    });
    expect((await store.removeMember(ravi)).ok).toBe(true);
    const left = await store.listMembers();
    expect(left.ok && left.value.map((m) => m.email)).toEqual([ASHA.email]);
  });

  it("with a second admin, the first may step down", async () => {
    await firmWithAsha();
    const asha = (await store.currentSession())!.member.userId;
    await store.acceptInvite(await invite(RAVI.email, "admin"), RAVI);
    expect((await store.setMemberRole(asha, "staff")).ok).toBe(true);
    await store.switchProfile(asha);
    expect((await store.currentSession())?.member.role).toBe("staff");
  });

  it("signOut clears the session; switchProfile refuses an unknown profile", async () => {
    await firmWithAsha();
    await store.signOut();
    expect(await store.currentSession()).toBeNull();
    expect(await store.switchProfile("nobody")).toMatchObject({ ok: false, code: "not_found" });
  });
});
