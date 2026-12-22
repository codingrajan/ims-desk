// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { buildBuilderDigest } from "./builderDigest";

describe("buildBuilderDigest", () => {
  it("prints n/a with a reason for every metric this session doesn't own", () => {
    const email = buildBuilderDigest({
      periodLabel: "week of 2026-09-11",
      emailsSentToday: 4,
      cronRuns: { expected: 2, actual: 1 },
    });
    expect(email.text).toContain("Signups: n/a —");
    expect(email.text).toContain("Active firms: n/a —");
    expect(email.text).toContain("Error count (Sentry): n/a —");
    expect(email.text).toContain("DB size (watermark vs 400MB line): n/a —");
    expect(email.text).toContain("Bandwidth (vs Vercel Hobby 100GB): n/a —");
  });

  it("prints real numbers for cron runs and email count — never invented", () => {
    const email = buildBuilderDigest({
      periodLabel: "week of 2026-09-11",
      emailsSentToday: 4,
      cronRuns: { expected: 2, actual: 1 },
    });
    expect(email.text).toContain("Cron runs (expected vs actual): 1/2");
    expect(email.text).toContain("Email count (vs 100/day, 3,000/mo): 4/100 today");
  });
});
