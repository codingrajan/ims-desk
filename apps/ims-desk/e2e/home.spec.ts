// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { expect, test } from "@playwright/test";

// S10: "/dashboard" is the real Dashboard (design/ims-desk/mockups/01-dashboard.html),
// replacing S2's scaffold placeholder heading ("IMS Desk"). Moved from "/" in
// S21 (D-054): "/" now belongs to the marketing landing page.
test("dashboard page renders the Dashboard", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
});
