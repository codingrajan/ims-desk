// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { defineConfig, devices } from "@playwright/test";

/**
 * Scaffold-phase smoke test only (home page renders "IMS Desk"). Not run in
 * CI per the Phase A prompt's ci.yml scope — run locally with
 * `pnpm exec playwright test`. See README.md "Testing".
 */
// Common rules: "port 3100 held → use a PORT override, never kill." Default
// stays 3100; `PORT=<n>` retargets both the server and the baseURL together.
const port = process.env.PORT ?? "3100";
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: "list",
  use: {
    baseURL,
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: `NEXT_PUBLIC_IMS_TRIAL=1 pnpm run build && pnpm exec next start -p ${port}`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    // S7: bumped from 120s — a busy build host can
    // run this `next build` alongside another session's ring/smoke, and a
    // contended host has been observed taking minutes rather than seconds.
    timeout: 300_000,
    // S16: the only place this build-time flag is ever set (never in
    // .env.example, never for `ring`'s own build) — it inlines
    // `src/store/local-billing-test-hooks.ts`'s test hooks into this one
    // `next build` so `e2e/billing.spec.ts` can drive them. Every other
    // build in this repo dead-code-eliminates both functions' bodies.
    env: { NEXT_PUBLIC_IMS_TEST_HOOKS: "1" },
  },
});
