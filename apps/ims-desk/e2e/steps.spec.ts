// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { expect, test } from "@playwright/test";
import { importShakti } from "./import-helper";

/**
 * S11b item 4 (D-057): the AppShell's 01–04 step tabs are real links to the
 * client's pages — no `#` — and the active step is marked.
 */

const STEPS = [
  { name: "Import", path: "/clients/shakti/import", marker: "slot-register" },
  { name: "Worklist", path: "/clients/shakti/worklist", marker: "worklist-grid" },
  { name: "Chase", path: "/clients/shakti/chase", marker: "chase-totals" },
  { name: "Export", path: "/clients/shakti/export", marker: "export-screen" },
] as const;

test("each step tab reaches its page and is marked active there", async ({ page }) => {
  await importShakti(page);
  const steps = page.getByRole("navigation", { name: "Client period steps" });

  for (const s of STEPS) {
    const tab = steps.getByRole("link", { name: s.name });
    await expect(tab).toHaveAttribute("href", s.path);
    await tab.click();
    await expect(page).toHaveURL(new RegExp(`${s.path}$`));
    await expect(page.getByTestId(s.marker)).toBeVisible();
    const here = page
      .getByRole("navigation", { name: "Client period steps" })
      .getByRole("link", { name: s.name });
    await expect(here).toHaveAttribute("aria-current", "step");
    for (const other of STEPS.filter((o) => o !== s)) {
      await expect(
        page
          .getByRole("navigation", { name: "Client period steps" })
          .getByRole("link", { name: other.name }),
      ).not.toHaveAttribute("aria-current", "step");
    }
  }
});

test("no step tab is a bare hash link", async ({ page }) => {
  await page.goto("/clients/shakti/import");
  const hrefs = await page
    .getByRole("navigation", { name: "Client period steps" })
    .getByRole("link")
    .evaluateAll((els) => els.map((el) => el.getAttribute("href") ?? ""));
  expect(hrefs).toHaveLength(4);
  for (const h of hrefs) expect(h.startsWith("#") || h === "").toBe(false);
});
