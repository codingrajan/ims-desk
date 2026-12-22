// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { verifyCronSecret } from "./cronAuth";

describe("verifyCronSecret", () => {
  it("refuses when CRON_SECRET is not configured, even with a matching-looking header", () => {
    expect(verifyCronSecret("Bearer anything", {})).toEqual({
      ok: false,
      reason: "CRON_SECRET not configured",
    });
  });

  it("refuses a missing Authorization header", () => {
    expect(verifyCronSecret(null, { CRON_SECRET: "s3cr3t" })).toMatchObject({ ok: false });
  });

  it("refuses a wrong bearer token", () => {
    expect(verifyCronSecret("Bearer wrong", { CRON_SECRET: "s3cr3t" })).toMatchObject({
      ok: false,
    });
  });

  it("accepts the exact configured bearer token", () => {
    expect(verifyCronSecret("Bearer s3cr3t", { CRON_SECRET: "s3cr3t" })).toEqual({ ok: true });
  });
});
