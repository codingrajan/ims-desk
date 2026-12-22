// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const KEYS = ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_PLAN_ID"];

beforeEach(() => {
  for (const k of KEYS) vi.stubEnv(k, "");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/billing/config", () => {
  it("with no keys: not configured, all three named missing", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ configured: false, missing: KEYS });
  });

  it("with two of three keys: not configured, the one left out is named", async () => {
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_x");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "s3cr3t");
    const res = await GET();
    expect(await res.json()).toEqual({ configured: false, missing: ["RAZORPAY_PLAN_ID"] });
  });

  it("with all three keys: configured", async () => {
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_x");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "s3cr3t");
    vi.stubEnv("RAZORPAY_PLAN_ID", "plan_x");
    const res = await GET();
    expect(await res.json()).toEqual({ configured: true, missing: [] });
  });
});
