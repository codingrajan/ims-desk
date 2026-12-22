// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { type Page, expect, test } from "@playwright/test";

/**
 * S19 packet point 2: the sample-file demo is `07-gtm.md` §4's activation
 * metric ("<5 min sample files") end to end — signup, "Try with sample
 * files" (no manual upload), the worklist rendering, and a first export
 * downloaded. A fresh browser context per test gives a fresh IndexedDB, so
 * this always starts from a firm with zero clients (`SampleFilesPrompt`
 * only offers the demo then).
 *
 * Timing: `performance.timeOrigin + performance.now()` rather than a bare
 * `performance.now()` delta, because "Create firm" → `/settings/members`
 * are same-document Next.js client navigations (the clock keeps running),
 * but the export step below is a `page.goto` (a real navigation resets
 * `performance.now()` to 0 on the new document) — `timeOrigin` anchors both
 * readings to the same Unix epoch so the delta still holds across it.
 */
async function epochNow(page: Page): Promise<number> {
  return page.evaluate(() => performance.timeOrigin + performance.now());
}

test("sample-file demo: signup to first export under 5 minutes, no upload", async ({ page }) => {
  await page.goto("/signup");
  const start = await epochNow(page);

  await page.getByLabel("Your name").fill("Asha Verma");
  await page.getByLabel("Your email").fill("asha@vermaassociates.invalid");
  await page.getByLabel("Firm name").fill("Verma & Associates");
  await page.getByRole("button", { name: "Create firm" }).click();
  await expect(page).toHaveURL(/\/settings\/members$/);

  // The post-signup nudge only shows while the firm has no client yet.
  const prompt = page.getByTestId("sample-files-prompt");
  await expect(prompt).toBeVisible();
  await prompt.getByRole("link", { name: /try with sample files/i }).click();
  await expect(page).toHaveURL(/\/onboarding\/sample$/);

  await page.getByTestId("try-sample-files").click();
  await expect(page).toHaveURL(/\/clients\/shakti\/worklist$/, { timeout: 30_000 });

  // Worklist renders its buckets from the sample import — no manual drop.
  const matchedCount = Number(await page.getByTestId("tab-matched-count").textContent());
  expect(matchedCount).toBeGreaterThan(0);
  const rows = page.getByTestId("worklist-record");
  await expect(rows.first()).toBeVisible();
  await page.getByTestId("select-all").check();
  await expect(page.getByTestId("selection-count")).toContainText(String(matchedCount));
  await page.getByTestId("bulk-accept").click();
  await expect(page.locator('[data-testid="worklist-record"][data-state="accepted"]')).toHaveCount(
    matchedCount,
  );

  // First export.
  await page.goto("/clients/shakti/export");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("download-json").click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^ims-actions-.*\.json$/);

  const elapsedMs = (await epochNow(page)) - start;
  console.log(`[onboarding e2e] sample-path wall time: ${(elapsedMs / 1000).toFixed(1)}s`);
  expect(elapsedMs).toBeLessThan(300_000);
});

/**
 * The DEMO badge (packet point 1) is carried in the client's own `name`
 * (`loadSampleDemo.ts`'s docstring explains why: every screen renders
 * `client.name` as data). It shows wherever a screen reads the client
 * record live — the roster (`/clients`, `ClientsScreen`) and the import
 * screen (both `accountStore`/`getClient` reads). The worklist/export/
 * chase/history routes pin their client to a compile-time array
 * (`FIXTURE_CLIENTS.find`, `src/app/clients/[clientId]/*)/page.tsx`,
 * outside this session's touch list) and so do not pick it up — a known,
 * stated gap, not this test's concern.
 */
test("the sample client is marked DEMO in the roster and the import screen", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Priya Rao");
  await page.getByLabel("Your email").fill("priya@raoassociates.invalid");
  await page.getByLabel("Firm name").fill("Rao & Associates");
  await page.getByRole("button", { name: "Create firm" }).click();
  await expect(page).toHaveURL(/\/settings\/members$/);

  await page.getByTestId("sample-files-prompt").getByRole("link").click();
  await page.getByTestId("try-sample-files").click();
  await expect(page).toHaveURL(/\/clients\/shakti\/worklist$/, { timeout: 30_000 });

  await page.goto("/clients");
  await expect(page.getByTestId("client-row-shakti")).toContainText("DEMO");

  await page.goto("/clients/shakti/import");
  await expect(page.getByText(/DEMO/)).toBeVisible();
});
