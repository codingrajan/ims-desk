// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { expect, test } from "@playwright/test";
import { TEMPLATE_NOTICE } from "../src/app/(marketing)/legal";
import { LANDING_HERO } from "../src/ui/marketing/copy";

test("landing page shows the caution and links to the demo", async ({ page }) => {
  const res = await page.goto("/");
  expect(res?.status()).toBe(200);
  const hero = page.locator(".mk-hero");
  for (const text of [LANDING_HERO.headline, LANDING_HERO.sub, LANDING_HERO.caution]) {
    await expect(hero).toContainText(text);
  }
  await expect(hero.getByRole("link", { name: LANDING_HERO.primaryCta })).toHaveAttribute(
    "href",
    "/dashboard",
  );
});

test("privacy and terms say they are templates", async ({ page }) => {
  for (const path of ["/privacy", "/terms"]) {
    await page.goto(path);
    await expect(page.getByTestId("template-notice"), path).toHaveText(TEMPLATE_NOTICE);
  }
});

test("public pages have no horizontal scroll at 375 or 1366", async ({ page }) => {
  for (const path of ["/", "/privacy", "/terms"]) {
    for (const width of [375, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      const fits = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
      expect(fits, `${path} at ${width}px`).toBe(true);
    }
  }
});

test("the demo dashboard's menu and a client's History link open real pages", async ({ page }) => {
  await page.goto("/dashboard");
  for (const name of ["Clients", "Settings", "Billing"]) {
    const href = await page.locator(".nav").getByRole("link", { name }).getAttribute("href");
    expect((await page.request.get(href ?? "")).status(), `${name} → ${href}`).toBe(200);
  }
  await page.goto("/clients/shakti/worklist");
  await page.getByRole("link", { name: "History" }).click();
  await expect(page).toHaveURL(/\/clients\/shakti\/history$/);
});
