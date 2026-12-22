// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";
import { CORE_LOOP_REJECT_INVOICE, GOLDEN_EXPORT_SHA256 } from "../src/engine/serialize.golden";
import { importShakti } from "./import-helper";

/** `src/store/local.ts`'s test hook, compiled in only for the e2e build (D-056). */
type Hooks = { __IMS_TEST_HOOKS__?: { auditEventCount(t: string, d: string): Promise<number> } };

/**
 * The worklist's chips are optimistic; the Store serialises writes, so once
 * `docId`'s own event is sealed every earlier queued action is too. Waits
 * for that before navigating away (a navigation drops unwritten actions).
 */
async function waitForSealed(page: Page, docId: string, events: number) {
  await expect
    .poll(() =>
      page.evaluate(
        ([t, d]) =>
          (window as unknown as Hooks).__IMS_TEST_HOOKS__?.auditEventCount(t, d) ??
          Promise.resolve(-1),
        ["shakti", docId],
      ),
    )
    .toBe(events);
}

/**
 * S11 — the M1 exit path (08-build-plan.md "M1 exit"): import both fixture
 * files → the worklist renders buckets → bulk accept + reject-with-reason →
 * the export downloads and its sha256 equals the golden
 * (`src/engine/serialize.golden.ts`, pinned by the Store-path unit test).
 * Synthetic data and an UNVERIFIED schema (D-050) — the screen and the file
 * both say so, and this test checks that they do.
 */
test("M1 core loop: import → buckets → bulk accept + reject → export matches the golden", async ({
  page,
}) => {
  // Both fixture files: the Tally register and the GSTR-2B portal JSON.
  await importShakti(page);

  // Worklist renders its buckets from the store.
  await page.goto("/clients/shakti/worklist");
  const matchedCount = Number(await page.getByTestId("tab-matched-count").textContent());
  expect(matchedCount).toBeGreaterThan(0);
  expect(Number(await page.getByTestId("tab-mismatched-count").textContent())).toBeGreaterThan(0);
  expect(Number(await page.getByTestId("tab-not_filed-count").textContent())).toBeGreaterThan(0);

  // Bulk-accept the whole Matched tab.
  const rows = page.getByTestId("worklist-record");
  await expect(rows.first()).toBeVisible();
  await page.getByTestId("select-all").check();
  await expect(page.getByTestId("selection-count")).toContainText(String(matchedCount));
  await page.getByTestId("bulk-accept").click();
  await expect(page.locator('[data-testid="worklist-record"][data-state="accepted"]')).toHaveCount(
    matchedCount,
  );

  // Reject one mismatched document, with the required reason.
  await page.getByTestId("tab-mismatched").click();
  const target = rows.filter({ hasText: CORE_LOOP_REJECT_INVOICE });
  await expect(target).toHaveCount(1);
  await target.getByTestId("ra-reject").click();
  const popover = page.getByTestId("reason-popover-reject");
  await popover
    .getByTestId("reason-textarea")
    .fill("Value differs from our books; supplier to issue a revised note.");
  await popover.getByTestId("reason-confirm").click();
  await expect(target.getByTestId("state-chip")).toContainText("Rejected");
  await waitForSealed(page, (await target.getAttribute("data-doc-id")) as string, 1);

  // Export: counts, the UNVERIFIED label, then the download.
  await page.goto("/clients/shakti/export");
  await expect(page.getByTestId("count-reject")).toHaveText("1");
  await expect(page.getByTestId("schema-status")).toContainText(
    "UNVERIFIED — not yet round-tripped through the GSTN IMS Offline Tool",
  );
  await expect(page.getByTestId("export-hash")).toHaveText(`sha256:${GOLDEN_EXPORT_SHA256}`);

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("download-json").click(),
  ]);
  expect(download.suggestedFilename()).toBe("ims-actions-07AABCS1234F1ZT-082026.json");
  const bytes = readFileSync(await download.path());
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(GOLDEN_EXPORT_SHA256);
  expect(JSON.parse(bytes.toString("utf8"))._schema_status).toBe(
    "UNVERIFIED — not yet round-tripped through the GSTN IMS Offline Tool",
  );

  // Recorded: one history row, and a re-open reads "unchanged".
  await expect(page.getByTestId("export-history-row")).toHaveCount(1);
  await page.reload();
  await expect(page.getByTestId("unchanged-note")).toBeVisible();
});

test("an expired trial makes the worklist read-only; import, history and export stay available", async ({
  page,
}) => {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Priya Rao");
  await page.getByLabel("Your email").fill("priya@raoassociates.invalid");
  await page.getByLabel("Firm name").fill("Rao & Associates");
  await page.getByRole("button", { name: "Create firm" }).click();
  await expect(page).toHaveURL(/\/settings\/members$/);

  await importShakti(page);
  await page.goto("/clients/shakti/worklist");
  const first = page.getByTestId("worklist-record").first();
  await first.getByTestId("ra-accept").click();
  await expect(first.getByTestId("state-chip")).toContainText("Accepted");
  await waitForSealed(page, (await first.getAttribute("data-doc-id")) as string, 1);

  // The first recorded export ends the trial (D-037).
  await page.goto("/clients/shakti/export");
  await Promise.all([page.waitForEvent("download"), page.getByTestId("download-json").click()]);
  await expect(page.getByTestId("export-history-row")).toHaveCount(1);

  await page.goto("/clients/shakti/worklist");
  const banner = page.getByTestId("worklist-readonly");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("first export was recorded");
  const row = page.getByTestId("worklist-record").nth(1);
  await expect(row.getByTestId("ra-accept")).toBeDisabled();
  await expect(row.getByTestId("ra-accept")).toHaveAttribute("title", /free trial ended/);

  // Never locked out of their own data.
  await page.goto("/clients/shakti/export");
  await expect(page.getByTestId("download-json")).toBeEnabled();
  await page.goto("/clients/shakti/import");
  await expect(page.getByTestId("slot-register")).toBeVisible();
  await page.goto("/clients/shakti/history");
  await expect(page.getByRole("heading").first()).toBeVisible();
});
