// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { expect, test } from "@playwright/test";

/**
 * S16 packet point 3. No Razorpay in this repo (D-052): the trial clock is
 * driven by the `window.__imsBillingTestHooks` test hook
 * (`src/store/local-billing-test-hooks.ts`) rather than real time passing,
 * and the "active" subscription is a synthetic event applied through the
 * same hook rather than a real webhook delivery.
 *
 * "checkout handoff → active" against real Razorpay (opening `shortUrl`,
 * authorising with a test instrument, the webhook landing `active`) is
 * PARKED on keys row 4 (docs/ims-desk/evidence/m2/billing.md) — nothing
 * below exercises the real provider.
 */

const DAY_MS = 86_400_000;

test("trial firm at day 40 sees the ending banner; /billing is not-configured until an active event lands", async ({
  page,
}) => {
  // `page.goto` is a full navigation (fresh module graph each time), so the
  // fake clock is set via `addInitScript` rather than a one-off
  // `page.evaluate` — it then re-applies before every later navigation too.
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Priya Rao");
  await page.getByLabel("Your email").fill("priya@raoassociates.invalid");
  await page.getByLabel("Firm name").fill("Rao & Associates");
  await page.getByRole("button", { name: "Create firm" }).click();
  await expect(page).toHaveURL(/\/settings\/members$/);

  // First visit to /billing records the trial anchor (ui/billing/trialAnchor.ts).
  await page.goto("/billing");
  await expect(page.getByTestId("billing-not-configured")).toBeVisible();
  const firmId = await page.getByTestId("firm-id").textContent();
  expect(firmId).toBeTruthy();

  // Day 40 of the 45-day trial: 5 days left, inside the <=7 banner window.
  // The anchor was just recorded as "now" at the /billing visit above.
  const fakeNow = new Date(Date.now() + 40 * DAY_MS).toISOString();
  await page.addInitScript((iso) => {
    window.__IMS_TEST_NOW__ = iso as string;
  }, fakeNow);

  await page.goto("/dashboard");
  const banner = page.getByTestId("trial-banner-ending");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("days left in your free trial");

  await page.goto("/billing");
  await expect(page.getByTestId("billing-trial")).toContainText("days left in your free trial");
  await expect(page.getByTestId("billing-not-configured")).toBeVisible();

  // A mocked `active` subscription event, as if the webhook had delivered
  // one (never possible for real in this build — no keys).
  await page.evaluate(async (id) => {
    await window.__imsBillingTestHooks?.applyEvent({
      firmId: id as string,
      razorpaySubId: "sub_TEST00000001",
      status: "active",
    });
  }, firmId);

  await page.reload();
  await expect(page.getByTestId("billing-trial")).toContainText("Subscribed");
  await expect(page.getByTestId("alert-success")).toBeVisible();
  // Still true independently: no Razorpay keys exist to start a *new* one.
  await expect(page.getByTestId("billing-not-configured")).toBeVisible();

  await page.goto("/dashboard");
  await expect(page.getByTestId("trial-banner-ending")).toHaveCount(0);
});

test("a fresh trial firm shows no banner and no subscription", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Kunal Shah");
  await page.getByLabel("Your email").fill("kunal@shahco.invalid");
  await page.getByLabel("Firm name").fill("Shah & Co");
  await page.getByRole("button", { name: "Create firm" }).click();
  await expect(page).toHaveURL(/\/settings\/members$/);

  await page.goto("/dashboard");
  await expect(page.getByTestId("trial-banner-ending")).toHaveCount(0);
  await expect(page.getByTestId("trial-banner-expired")).toHaveCount(0);

  await page.goto("/billing");
  await expect(page.getByTestId("billing-trial")).toContainText("days left in your free trial");
  await expect(page.getByTestId("billing-not-configured")).toBeVisible();
});
