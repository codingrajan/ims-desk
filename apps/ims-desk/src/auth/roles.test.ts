// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { Role, Session } from "@/store/types";
import { describe, expect, it } from "vitest";
import { readAuthConfig } from "./config";
import { requireRole } from "./roles";

const session = (role: Role): Session => ({
  member: { userId: "u", email: "u@firm.invalid", name: "U", role },
  firm: { id: "f", name: "Firm", gstin: null },
});

describe("requireRole", () => {
  it("admin passes an admin gate", () => {
    expect(requireRole("admin", session("admin"))).toEqual({ ok: true, session: session("admin") });
  });

  it("staff is refused at an admin gate (settings, billing — 05 §1)", () => {
    expect(requireRole("admin", session("staff"))).toEqual({ ok: false, reason: "forbidden" });
  });

  it("a signed-out visitor is sent to sign in, not told they lack a role", () => {
    expect(requireRole("admin", null)).toEqual({ ok: false, reason: "signed_out" });
    expect(requireRole("staff", null)).toEqual({ ok: false, reason: "signed_out" });
  });

  it("a staff gate admits both roles (reconciliation work is unrestricted — 05 §1)", () => {
    expect(requireRole("staff", session("staff")).ok).toBe(true);
    expect(requireRole("staff", session("admin")).ok).toBe(true);
  });
});

describe("readAuthConfig", () => {
  it("is local when either key is absent or blank", () => {
    expect(readAuthConfig({ url: undefined, anonKey: undefined })).toEqual({ mode: "local" });
    expect(readAuthConfig({ url: "https://x.supabase.co", anonKey: "" })).toEqual({
      mode: "local",
    });
    expect(readAuthConfig({ url: " ", anonKey: "k" })).toEqual({ mode: "local" });
  });

  it("is supabase only when both are set", () => {
    expect(readAuthConfig({ url: "https://x.supabase.co", anonKey: "k" })).toEqual({
      mode: "supabase",
      url: "https://x.supabase.co",
      anonKey: "k",
    });
  });
});
