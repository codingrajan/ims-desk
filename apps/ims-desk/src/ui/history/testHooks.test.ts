// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The gate (D-056): with `NEXT_PUBLIC_IMS_TEST_HOOKS` unset — every build but
 * Playwright's — `installHistoryTestHooks` must leave `window` untouched.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { installHistoryTestHooks } from "./testHooks";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("history test hooks with NEXT_PUBLIC_IMS_TEST_HOOKS unset", () => {
  it("installHistoryTestHooks leaves window.__imsHistoryTestHooks undefined", () => {
    const win: { __imsHistoryTestHooks?: unknown } = {};
    vi.stubGlobal("window", win);
    installHistoryTestHooks();
    expect(win.__imsHistoryTestHooks).toBeUndefined();
  });
});
