// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { memoryKV } from "@/store/kv";
import { describe, expect, it } from "vitest";
import { getOrInitTrialAnchor } from "./trialAnchor";

describe("getOrInitTrialAnchor", () => {
  it("records the instant on first read for a firm with none stored", async () => {
    const kv = memoryKV();
    const before = Date.now();
    const anchor = await getOrInitTrialAnchor(kv, "firm_1");
    expect(anchor.getTime()).toBeGreaterThanOrEqual(before);
    expect(anchor.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("returns the same instant on every later read", async () => {
    const kv = memoryKV();
    const first = await getOrInitTrialAnchor(kv, "firm_1");
    await new Promise((r) => setTimeout(r, 5));
    const second = await getOrInitTrialAnchor(kv, "firm_1");
    expect(second.getTime()).toBe(first.getTime());
  });

  it("is independent per firm", async () => {
    const kv = memoryKV();
    const a = await getOrInitTrialAnchor(kv, "firm_a");
    await new Promise((r) => setTimeout(r, 5));
    const b = await getOrInitTrialAnchor(kv, "firm_b");
    expect(b.getTime()).toBeGreaterThan(a.getTime());
  });
});
