// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { type Page, expect, test } from "@playwright/test";
import { importShakti } from "./import-helper";

/**
 * S9 packet point 3. Every case imports the Shakti fixture through the real
 * import screen first (S8b, D-055) — the worklist reads the browser's Store,
 * never the fixture files directly.
 *
 * `window.__IMS_TEST_HOOKS__` is the local-store test hook (`src/store/
 * local.ts`), compiled out of production builds and enabled here only by
 * `NEXT_PUBLIC_IMS_TEST_HOOKS=1` on this workspace's `test:e2e` build.
 */

declare global {
  interface Window {
    __IMS_TEST_HOOKS__?: {
      forceApplyActionFailure(v: boolean): void;
      forcePriorPends(docId: string, n: number): void;
      auditEventCount(tenantId: string, docId: string): Promise<number>;
    };
  }
}

async function gotoMatched(page: Page) {
  await importShakti(page);
  await page.goto("/clients/shakti/worklist");
  await expect(page.getByTestId("tab-matched")).toBeVisible();
}

async function gotoMismatched(page: Page) {
  await importShakti(page);
  await page.goto("/clients/shakti/worklist");
  await page.getByTestId("tab-mismatched").click();
  await expect(page.getByTestId("worklist-grid")).toBeVisible();
}

test("bulk-accept 3 rows on the Matched tab", async ({ page }) => {
  await gotoMatched(page);

  const rows = page.getByTestId("worklist-record");
  const three = await rows.evaluateAll((els) =>
    els.slice(0, 3).map((el) => el.getAttribute("data-doc-id")),
  );
  expect(three.every((id) => !!id)).toBe(true);

  for (let i = 0; i < 3; i++) {
    await rows.nth(i).locator("input.cbx").click();
  }
  await expect(page.getByTestId("selection-count")).toContainText("3");

  await page.getByTestId("bulk-accept").click();

  for (let i = 0; i < 3; i++) {
    await expect(rows.nth(i).getByTestId("state-chip")).toContainText("Accepted");
    await expect(rows.nth(i)).toHaveAttribute("data-state", "accepted");
  }
});

test("reject with a required reason", async ({ page }) => {
  await gotoMismatched(page);

  const row = page.getByTestId("worklist-record").first();
  await row.getByTestId("ra-reject").click();

  const popover = page.getByTestId("reason-popover-reject");
  await expect(popover).toBeVisible();
  // Confirm is disabled with no reason yet — the kernel requires one (D-053).
  await expect(popover.getByTestId("reason-confirm")).toBeDisabled();

  await popover.getByTestId("reason-textarea").fill("Goods partly returned, credit note awaited.");
  await popover.getByTestId("reason-confirm").click();

  await expect(row.getByTestId("state-chip")).toContainText("Rejected");
  await expect(popover).toBeHidden();
});

test("pend blocked on a CN past its one-tax-period limit, kernel reason shown", async ({
  page,
}) => {
  await gotoMismatched(page);

  // The Shakti fixture's CN/0142/26-27 (Kwality Packaging Industries).
  const row = page.getByTestId("worklist-record").filter({ hasText: "CN/0142/26-27" });
  await expect(row).toBeVisible();
  const docId = await row.getAttribute("data-doc-id");
  expect(docId).toBeTruthy();

  await page.evaluate((id) => {
    window.__IMS_TEST_HOOKS__?.forcePriorPends(id as string, 1);
  }, docId);

  await row.getByTestId("ra-pend").click();
  const popover = page.getByTestId("reason-popover-pend");
  await popover.getByTestId("reason-textarea").fill("Awaiting supplier confirmation.");
  await popover.getByTestId("reason-confirm").click();

  await expect(popover.getByTestId("reason-gate-message")).toContainText(
    "credit note may be kept pending for 1 tax period only",
  );
  // Refused: the row stayed open, not pending.
  await expect(row.getByTestId("state-chip")).toContainText("No action");
});

test("a forced apply_action failure reverts the optimistic accept and offers retry", async ({
  page,
}) => {
  await gotoMatched(page);

  const row = page.getByTestId("worklist-record").first();
  const docId = await row.getAttribute("data-doc-id");
  expect(docId).toBeTruthy();

  await page.evaluate(() => window.__IMS_TEST_HOOKS__?.forceApplyActionFailure(true));
  await row.getByTestId("ra-accept").click();

  const toast = page.getByTestId("toast-accept");
  await expect(toast).toBeVisible();
  await expect(row.getByTestId("state-chip")).toContainText("No action");
  await expect(row).toContainText("changed back");

  const auditCount = await page.evaluate(
    ([tenantId, id]) => window.__IMS_TEST_HOOKS__?.auditEventCount(tenantId, id as string),
    ["shakti", docId as string],
  );
  expect(auditCount).toBe(0);

  // Retry, this time letting the write through.
  await page.evaluate(() => window.__IMS_TEST_HOOKS__?.forceApplyActionFailure(false));
  await toast.getByTestId("toast-retry-accept").click();
  await expect(row.getByTestId("state-chip")).toContainText("Accepted");
});

test("keyboard path: j focuses the first row, a accepts it", async ({ page }) => {
  await gotoMatched(page);

  const firstRow = page.getByTestId("worklist-record").first();
  await page.keyboard.press("j");
  await page.keyboard.press("a");

  await expect(firstRow.getByTestId("state-chip")).toContainText("Accepted");
});

test("keyboard path: r opens the reason popover on the focused row", async ({ page }) => {
  await gotoMismatched(page);

  const firstRow = page.getByTestId("worklist-record").first();
  await page.keyboard.press("j");
  await page.keyboard.press("r");

  const popover = page.getByTestId("reason-popover-reject");
  await expect(popover).toBeVisible();
  await popover.getByTestId("reason-textarea").fill("Duplicate billing.");
  await popover.getByTestId("reason-confirm").click();
  await expect(firstRow.getByTestId("state-chip")).toContainText("Rejected");
});
