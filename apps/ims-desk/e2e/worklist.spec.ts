// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import {
  GSTR2B_JSON as PORTAL_JSON,
  TALLY_CSV as REGISTER_CSV,
  importShakti,
} from "./import-helper";

// S8 packet point 3; S8b (D-055): the worklist reads the browser's Store, so
// each test imports the fixture pair through the real import screen first.

/**
 * Independently re-derive the engine's bucket counts for the exact fixture
 * pair the test imports through the UI (`import-helper.ts`) —
 * "compute in the test from the engine" (packet point 3), not by trusting
 * whatever the UI prints. Requires the workspace's own `node_modules`, so it
 * imports the built TS sources the same way the app's Vitest suite does.
 */
async function engineTruth() {
  const { applyMapping } = await import("../src/engine/normalize");
  const { parsePortalJson } = await import("../src/engine/portal");
  const { reconcile } = await import("../src/engine/match");
  const { summarizeWorklist } = await import("../src/engine/buckets");
  const { DEFAULT_MAPPINGS } = await import("../src/ui/data/mapping-presets");
  const { parseCsvText } = await import("../src/worker/parse-core");

  const registerText = readFileSync(REGISTER_CSV, "utf8");
  const rows = parseCsvText(registerText);
  const books = applyMapping(rows, DEFAULT_MAPPINGS.tally);
  const portalJson = JSON.parse(readFileSync(PORTAL_JSON, "utf8"));
  const { documents: ims } = parsePortalJson(portalJson);
  const rec = reconcile(books, ims, { amountToleranceRupees: 1, taxPeriod: "2026-08" });
  return summarizeWorklist(rec);
}

test("bucket tab counts on the Shakti fixture match the engine's own truth", async ({ page }) => {
  const truth = await engineTruth();

  // Nothing imported yet: the store holds no rows, so the worklist has none.
  await page.goto("/clients/shakti/worklist");
  await expect(page.getByTestId("tab-matched-count")).toHaveText("0");
  await expect(page.getByTestId("tab-not_filed-count")).toHaveText("0");

  await importShakti(page);
  await page.goto("/clients/shakti/worklist");
  await expect(page.getByTestId("tab-matched-count")).toHaveText(String(truth.tabs.matched));
  await expect(page.getByTestId("tab-mismatched-count")).toHaveText(String(truth.tabs.mismatched));
  await expect(page.getByTestId("tab-not_filed-count")).toHaveText(String(truth.tabs.notFiled));

  await page.getByTestId("tab-mismatched").click();
  await expect(page.getByTestId("chip-in_ims_only-count")).toHaveText(
    String(truth.chips.inImsOnly),
  );
  await expect(page.getByTestId("chip-head_mismatch-count")).toHaveText(
    String(truth.chips.headMismatch),
  );
  await expect(page.getByTestId("chip-cross_period-count")).toHaveText(
    String(truth.chips.crossPeriod),
  );
  await expect(page.getByTestId("chip-credit_notes-count")).toHaveText(
    String(truth.chips.creditNotes),
  );
});

test("selection survives a sort", async ({ page }) => {
  await importShakti(page);
  await page.goto("/clients/shakti/worklist");
  await page.getByTestId("tab-mismatched").click();

  const rows = page.getByTestId("worklist-record");
  const first = rows.first();
  const firstId = await first.getAttribute("data-record-id");
  await first.locator("input.cbx").check();
  await expect(page.getByTestId("selection-count")).toContainText("1");

  await page.getByTestId("sort-taxable").click();

  const selectedRow = page.locator(`tbody.rec.selected[data-record-id="${firstId}"]`);
  await expect(selectedRow).toHaveCount(1);
  await expect(selectedRow.locator("input.cbx")).toBeChecked();
  await expect(page.getByTestId("selection-count")).toContainText("1");
});

test("filter/sort change repaints the 500-record grid in under 100ms", async ({ page }) => {
  await page.goto("/clients/shakti/worklist?synthetic=500");
  await expect(page.getByTestId("tab-mismatched")).toBeVisible();
  await page.getByTestId("tab-mismatched").click();
  await expect(page.getByTestId("worklist-grid")).toBeVisible();

  const elapsedMs = await page.evaluate(async () => {
    const btn = document.querySelector<HTMLButtonElement>('[data-testid="sort-taxable"]');
    if (!btn) throw new Error("sort control not found");
    performance.mark("worklist-sort-start");
    btn.click();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    performance.mark("worklist-sort-end");
    performance.measure("worklist-sort", "worklist-sort-start", "worklist-sort-end");
    return performance.getEntriesByName("worklist-sort")[0].duration;
  });

  expect(elapsedMs, `filter/sort repaint took ${elapsedMs}ms`).toBeLessThan(100);
});

test("the page never scrolls sideways at 1280 or 1366", async ({ page }) => {
  await importShakti(page);
  await page.goto("/clients/shakti/worklist");
  await expect(page.getByTestId("tab-mismatched")).toBeVisible();

  for (const width of [1280, 1366]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(overflow, `document.documentElement.scrollWidth <= innerWidth at ${width}px`).toBe(true);
  }
});
