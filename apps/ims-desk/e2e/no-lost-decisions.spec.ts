// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { expect, test } from "@playwright/test";
import { importShakti } from "./import-helper";

/**
 * S11b item 1 (D-057): a CA's decisions are never lost to a navigation.
 * Three accepts are taken with each write held back (the write-queue test
 * hook models a slow store), then the Export step tab is clicked at once —
 * no wait on any write. The navigation must hold until the queue is empty,
 * so Export reads all three, and the worklist shows them with their audit
 * events on return.
 *
 * `__IMS_TEST_HOOKS__` (src/store/local.ts) and `__imsWriteQueueTestHooks`
 * (src/ui/worklist/pending-writes.ts) exist only in the e2e build (D-056).
 */

declare global {
  interface Window {
    __imsWriteQueueTestHooks?: { setDelayMs(ms: number): void };
  }
}

const WRITE_DELAY_MS = 700;

test("three decisions survive an immediate navigation to Export", async ({ page }) => {
  await importShakti(page);
  await page.goto("/clients/shakti/worklist");
  await expect(page.getByTestId("tab-matched")).toBeVisible();
  await page.evaluate((ms) => window.__imsWriteQueueTestHooks?.setDelayMs(ms), WRITE_DELAY_MS);

  const rows = page.getByTestId("worklist-record");
  const ids = (
    await rows.evaluateAll((els) => els.slice(0, 3).map((el) => el.getAttribute("data-doc-id")))
  ).filter((id): id is string => !!id);
  expect(ids).toHaveLength(3);

  for (const id of ids) {
    await page.locator(`[data-doc-id="${id}"]`).getByTestId("ra-accept").click();
  }
  await expect(page.getByTestId("saving-indicator")).toContainText("Saving");

  // Straight to Export — no wait on the writes.
  await page
    .getByRole("navigation", { name: "Client period steps" })
    .getByRole("link", { name: "Export" })
    .click();
  await expect(page).toHaveURL(/\/clients\/shakti\/export$/);
  await expect(page.getByTestId("count-accept")).toHaveText("3");
  // S11b item 2: the Tally preset maps "ITC Eligibility", so 4B(1) says so.
  await expect(page.getByTestId("tieout-4b1-source")).toContainText("from your register");

  await page
    .getByRole("navigation", { name: "Client period steps" })
    .getByRole("link", { name: "Worklist" })
    .click();
  await expect(page).toHaveURL(/\/clients\/shakti\/worklist$/);
  for (const id of ids) {
    await expect(page.locator(`[data-doc-id="${id}"]`)).toHaveAttribute("data-state", "accepted");
    const events = await page.evaluate(
      (docId) => window.__IMS_TEST_HOOKS__?.auditEventCount("shakti", docId),
      id,
    );
    expect(events).toBeGreaterThanOrEqual(1);
  }
  await expect(page.getByTestId("saving-indicator")).toHaveCount(0);
});

test("the footer says Saving N… while writes are in flight, and clears after", async ({ page }) => {
  await importShakti(page);
  await page.goto("/clients/shakti/worklist");
  await expect(page.getByTestId("tab-matched")).toBeVisible();
  await page.evaluate((ms) => window.__imsWriteQueueTestHooks?.setDelayMs(ms), 1500);

  const rows = page.getByTestId("worklist-record");
  await rows.nth(0).getByTestId("ra-accept").click();
  await rows.nth(1).getByTestId("ra-accept").click();
  await expect(page.getByTestId("saving-indicator")).toHaveText(/Saving 2…/);
  await expect(page.getByTestId("saving-indicator")).toHaveCount(0, { timeout: 10_000 });
});

test("leaving the page while writes are pending asks first (beforeunload)", async ({ page }) => {
  await importShakti(page);
  await page.goto("/clients/shakti/worklist");
  await expect(page.getByTestId("tab-matched")).toBeVisible();
  await page.evaluate((ms) => window.__imsWriteQueueTestHooks?.setDelayMs(ms), 3000);

  await page.getByTestId("worklist-record").nth(0).getByTestId("ra-accept").click();
  await expect(page.getByTestId("saving-indicator")).toBeVisible();

  const dialog = page.waitForEvent("dialog");
  void page.close({ runBeforeUnload: true });
  const d = await dialog;
  expect(d.type()).toBe("beforeunload");
  await d.dismiss();
});
