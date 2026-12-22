// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { expect, test } from "@playwright/test";

// S12 packet point 4 (local mode — no Supabase keys in this build): sign up,
// create the firm, invite a staff member, and the staff member is refused at
// /settings/members and /billing. The admin, switching back, is not.

test("signup → firm → invite staff → staff refused at members and billing", async ({ page }) => {
  // Nothing in local mode may reach the network beyond this app's own origin.
  const origin = new URL(test.info().project.use.baseURL ?? "http://127.0.0.1").origin;
  const foreign: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith("http") && u.origin !== origin) foreign.push(r.url());
  });

  await page.goto("/signup");
  await expect(page.getByTestId("local-mode-label")).toHaveText(
    "Local mode — nothing leaves this browser",
  );
  await page.getByLabel("Your name").fill("Asha Mehra");
  await page.getByLabel("Your email").fill("asha@mehra.invalid");
  await page.getByLabel("Firm name").fill("Mehra & Associates");
  await page.getByLabel("Firm GSTIN (optional)").fill("27AAFFM4821K1Z5");
  await page.getByRole("button", { name: "Create firm" }).click();

  await expect(page).toHaveURL(/\/settings\/members$/);
  await expect(page.getByRole("heading", { name: "Members" })).toBeVisible();
  await expect(page.getByTestId("signed-in-as")).toHaveText("Asha Mehra · admin");
  await expect(page.getByTestId("member-asha@mehra.invalid")).toContainText("admin");
  await expect(page.locator(".nav .brand")).toContainText("27AAFFM4821K1Z5");

  await page.getByLabel("Email", { exact: true }).fill("ravi@mehra.invalid");
  await page.getByLabel("Role", { exact: true }).selectOption("staff");
  await page.getByRole("button", { name: "Create invite" }).click();
  const link = await page.getByTestId("invite-link").inputValue();
  expect(link).toMatch(/\/signup\?invite=[0-9a-f]{48}$/);
  await expect(page.getByTestId("pending-invites")).toContainText("ravi@mehra.invalid");

  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Accept invite" })).toBeVisible();
  await expect(page.getByLabel("Email")).toHaveValue("ravi@mehra.invalid");
  await page.getByLabel("Your name").fill("Ravi Kumar");
  await page.getByRole("button", { name: "Join firm" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  await page.goto("/settings/members");
  await expect(page.getByTestId("role-refused")).toContainText("Admins only");
  await expect(page.getByTestId("signed-in-as")).toHaveText("Ravi Kumar · staff");
  await expect(page.getByTestId("invite-form")).toHaveCount(0);
  await expect(page.getByTestId("roster")).toHaveCount(0);

  await page.goto("/billing");
  await expect(page.getByTestId("role-refused")).toContainText("Admins only");
  await expect(page.getByTestId("billing-not-configured")).toHaveCount(0);

  // Back to the admin profile: the same pages open.
  await page.goto("/login");
  await page
    .getByTestId("profile-list")
    .getByRole("button", { name: /Asha Mehra/ })
    .click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto("/settings/members");
  await expect(page.getByTestId("member-ravi@mehra.invalid")).toContainText("staff");
  await page.goto("/billing");
  await expect(page.getByTestId("billing-not-configured")).toBeVisible();

  expect(foreign).toEqual([]);
});

test("a visitor with no profile is asked to sign in, not shown members", async ({ page }) => {
  await page.goto("/settings/members");
  await expect(page.getByTestId("role-signed-out")).toBeVisible();
  await expect(page.getByTestId("roster")).toHaveCount(0);
});
