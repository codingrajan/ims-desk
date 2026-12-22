// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The gate: with `NEXT_PUBLIC_IMS_TEST_HOOKS` unset (every build but the
 * Playwright one, `playwright.config.ts`), both functions must be inert
 * even when `window` exists and even when `window.__IMS_TEST_NOW__` is
 * already set — nobody in a real build can reach
 * `window.__imsBillingTestHooks`, and the trial clock cannot be forced.
 *
 * `HOOKS_ENABLED` is read once at module load (mirrors Next.js inlining a
 * `process.env.NEXT_PUBLIC_*` literal at build time), so this file never
 * stubs the env var — it asserts the module's real, already-built-in
 * default: unset in this test run, exactly as in a normal build.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BillingOutcome, BillingStore } from "./billing";
import { getTestNow, installBillingTestHooks } from "./local-billing-test-hooks";

const fakeStore: BillingStore = {
  applySubscriptionEvent: vi.fn(async () => "applied" as BillingOutcome),
  getSubscription: vi.fn(async () => null),
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("local-billing-test-hooks with NEXT_PUBLIC_IMS_TEST_HOOKS unset", () => {
  it("installBillingTestHooks leaves window.__imsBillingTestHooks undefined", () => {
    const win: { __imsBillingTestHooks?: unknown; __IMS_TEST_NOW__?: string } = {};
    vi.stubGlobal("window", win);
    installBillingTestHooks(fakeStore);
    expect(win.__imsBillingTestHooks).toBeUndefined();
  });

  it("getTestNow() returns null even when __IMS_TEST_NOW__ is set", () => {
    vi.stubGlobal("window", { __IMS_TEST_NOW__: "2026-11-01T00:00:00.000Z" });
    expect(getTestNow()).toBeNull();
  });
});
