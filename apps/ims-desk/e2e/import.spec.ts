// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import path from "node:path";
import { expect, test } from "@playwright/test";

// S7 packet point 3: import both fixture files through the real UI, plus
// the §S2 rejection (a GSTR-2A file into the portal slot).
// Playwright transforms this file to CommonJS, so `__dirname` (not
// `import.meta.url`) is the portable way to locate the fixtures.
const FIXTURES = path.join(__dirname, "..", "..", "..", "fixtures", "ims-desk");
const TALLY_CSV = path.join(FIXTURES, "registers", "shakti-purchase-register-aug2026-tally.csv");
const GSTR2B_JSON = path.join(FIXTURES, "portal", "gstr2b-07AABCS1234F1ZT-082026.json");
const GSTR2A_JSON = path.join(FIXTURES, "portal", "gstr2a-07AABCS1234F1ZT-082026.json");

test("imports the Tally register and the GSTR-2B JSON through the real UI", async ({ page }) => {
  await page.goto("/clients/shakti/import");
  await expect(page.getByRole("heading", { name: /Import/ })).toBeVisible();

  await page.getByTestId("slot-register-input").setInputFiles(TALLY_CSV);
  await expect(page.getByTestId("mapping-wizard")).toBeVisible();
  await page.getByTestId("confirm-mapping").click();
  await expect(page.getByTestId("slot-register")).toContainText("Parsed", { timeout: 15000 });
  await expect(page.getByTestId("slot-register")).toContainText("document");

  await page.getByTestId("slot-portal-input").setInputFiles(GSTR2B_JSON);
  await expect(page.getByTestId("slot-portal")).toContainText("Parsed", { timeout: 15000 });
  await expect(page.getByTestId("slot-portal")).toContainText("GSTR-2B");

  const runMatching = page.getByTestId("run-matching");
  await expect(runMatching).toBeEnabled();
  await runMatching.click();
  await expect(page.getByTestId("alert-success")).toBeVisible();
});

test("rejects a GSTR-2A file dropped into the portal slot", async ({ page }) => {
  await page.goto("/clients/shakti/import");
  await expect(page.getByRole("heading", { name: /Import/ })).toBeVisible();

  await page.getByTestId("slot-portal-input").setInputFiles(GSTR2A_JSON);
  const alert = page.getByTestId("alert-danger");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("GSTR-2A");
  await expect(alert).toContainText("IMS dashboard JSON");

  // Nothing imported: the portal slot never reaches Parsed, and matching
  // stays gated.
  await expect(page.getByTestId("slot-portal")).not.toContainText("Parsed");
  await expect(page.getByTestId("run-matching")).toBeDisabled();
});

test("the page never scrolls sideways at 1280 or 1366", async ({ page }) => {
  await page.goto("/clients/shakti/import");
  await expect(page.getByRole("heading", { name: /Import/ })).toBeVisible();

  for (const width of [1280, 1366]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(overflow, `document.documentElement.scrollWidth <= innerWidth at ${width}px`).toBe(true);
  }
});
