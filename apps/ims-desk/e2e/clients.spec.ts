// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { expect, test } from "@playwright/test";

// S14 packet point 4: /clients add form for a monthly and a QRMP client,
// each showing the clock's own 2B-generation and 3B-due windows for the
// fixture month (2026-08) under a fixed clock (F3, D-021 "QRMP is a client
// attribute") — and an invalid GSTIN refused with the check-digit message.

async function signUpFirm(page: import("@playwright/test").Page) {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Asha Mehra");
  await page.getByLabel("Your email").fill("asha@mehra.invalid");
  await page.getByLabel("Firm name").fill("Mehra & Associates");
  await page.getByLabel("Firm GSTIN (optional)").fill("");
  await page.getByRole("button", { name: "Create firm" }).click();
  await expect(page).toHaveURL(/\/settings\/members$/);
}

test.describe("clients + periods + QRMP cycles", () => {
  test.beforeEach(async ({ page }) => {
    // Fixed viewing instant, same as the dashboard's own fixture clock
    // (11 Sep 2026 — T-3 on the monthly window; `clientRhythm.ts`).
    await page.clock.install({ time: new Date("2026-09-11T00:00:00Z") });
    await signUpFirm(page);
  });

  test("a monthly client shows the monthly 2B/3B window", async ({ page }) => {
    await page.goto("/clients");
    await expect(page.getByRole("heading", { name: "Clients" })).toBeVisible();

    await page.getByLabel("Client name").fill("Shakti Polymers Pvt Ltd");
    await page.getByLabel("GSTIN (optional)").fill("07AABCS1234F1ZT");
    await page.getByLabel("Filing rhythm").selectOption("monthly");
    await page.getByRole("button", { name: "Add client" }).click();

    const row = page.locator('[data-testid^="client-row-"]', {
      hasText: "Shakti Polymers Pvt Ltd",
    });
    await expect(row).toBeVisible();
    await expect(row).toContainText("Monthly");
    await expect(row.locator('[data-testid^="gen2b-"]')).toHaveText("2026-09-14");
    await expect(row.locator('[data-testid^="due-"]')).toHaveText("2026-09-20");
    await expect(row.locator('[data-testid^="stage-"]')).toHaveText("caution");
    await expect(row.locator('[data-testid^="days-"]')).toHaveText("3");
  });

  test("a QRMP client shows the quarter's own 2B/3B window, not the monthly one", async ({
    page,
  }) => {
    await page.goto("/clients");

    await page.getByLabel("Client name").fill("Vasant Traders");
    await page.getByLabel("GSTIN (optional)").fill("27AAVPT4521Q1ZO");
    await page.getByLabel("Filing rhythm").selectOption("qrmp");
    await page.getByRole("button", { name: "Add client" }).click();

    const row = page.locator('[data-testid^="client-row-"]', { hasText: "Vasant Traders" });
    await expect(row).toBeVisible();
    await expect(row).toContainText("QRMP");
    await expect(row).toContainText("27"); // state code, defaulted from the GSTIN prefix
    await expect(row).toContainText("Jul-Sep 2026");
    await expect(row.locator('[data-testid^="gen2b-"]')).toHaveText("2026-10-14");
    await expect(row.locator('[data-testid^="due-"]')).toHaveText("2026-10-22"); // Maharashtra: Category-X, 22nd
  });

  test("an invalid GSTIN is refused with the check-digit message, nothing added", async ({
    page,
  }) => {
    await page.goto("/clients");
    await expect(page.getByTestId("clients-roster").locator("tbody tr")).toHaveCount(0);

    await page.getByLabel("Client name").fill("Bad GSTIN Co");
    await page.getByLabel("GSTIN (optional)").fill("07AABCS1234F1ZA"); // structurally valid, wrong check digit
    await page.getByRole("button", { name: "Add client" }).click();

    await expect(page.getByTestId("clients-error")).toContainText("fails the GSTIN check digit");
    await expect(page.getByTestId("clients-roster").locator("tbody tr")).toHaveCount(0);
  });
});
