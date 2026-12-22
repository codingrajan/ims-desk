// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import path from "node:path";
import { type Page, expect } from "@playwright/test";

/**
 * S8b (D-055): the worklist, dashboard and chase screens read the browser's
 * `Store`, so a test that needs rows imports them through the real import
 * screen first — the same path a CA takes. Each Playwright test has a fresh
 * browser context, hence a fresh IndexedDB.
 */
export const FIXTURES = path.join(__dirname, "..", "..", "..", "fixtures", "ims-desk");
export const TALLY_CSV = path.join(
  FIXTURES,
  "registers",
  "shakti-purchase-register-aug2026-tally.csv",
);
export const GSTR2B_JSON = path.join(FIXTURES, "portal", "gstr2b-07AABCS1234F1ZT-082026.json");
export const IMS_DASHBOARD_JSON = path.join(
  FIXTURES,
  "portal",
  "ims-dashboard-07AABCS1234F1ZT-082026.json",
);

export async function importShakti(page: Page, portalJson: string = GSTR2B_JSON): Promise<void> {
  await page.goto("/clients/shakti/import");
  await expect(page.getByRole("heading", { name: /Import/ })).toBeVisible();
  await page.getByTestId("slot-register-input").setInputFiles(TALLY_CSV);
  await expect(page.getByTestId("mapping-wizard")).toBeVisible();
  await page.getByTestId("confirm-mapping").click();
  await expect(page.getByTestId("slot-register")).toContainText("Parsed", { timeout: 15000 });
  await page.getByTestId("slot-portal-input").setInputFiles(portalJson);
  await expect(page.getByTestId("slot-portal")).toContainText("Parsed", { timeout: 15000 });
}
