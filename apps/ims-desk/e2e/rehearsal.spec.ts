// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";
import { importShakti } from "./import-helper";

/**
 * S24s: a cold walk of `06-ops-runbook.md` §1's monthly rhythm ("11th–14th
 * … all firm activity concentrates here — imports, matching, worklist
 * actions, exports") on a fresh local-mode firm, through the running app —
 * signup → dashboard (the three seeded fixture clients, `ui/data/
 * clients.ts` FIXTURE_CLIENTS) → import → decide → chase copy → export →
 * history → CSV. Evidence for `docs/ims-desk/evidence/m3/
 * rehearsal-synthetic.md`; every step below is named in that file by its
 * `test.step` title.
 *
 * Synthetic data, UNVERIFIED export schema (D-050) — this rehearsal does
 * not lift either label. Steps that need a live service (T-3 digest/Resend,
 * deemed-clock cron/Supabase, Sentry, Vercel, Razorpay) are not exercised
 * here — local mode has no server-side Store (D-059) and no keys (D-052) —
 * and are recorded PARKED in the evidence file instead.
 */

type Hooks = { __IMS_TEST_HOOKS__?: { auditEventCount(t: string, d: string): Promise<number> } };

async function waitForSealed(page: Page, clientId: string, docId: string, events: number) {
  await expect
    .poll(() =>
      page.evaluate(
        ([t, d]) =>
          (window as unknown as Hooks).__IMS_TEST_HOOKS__?.auditEventCount(t, d) ??
          Promise.resolve(-1),
        [clientId, docId],
      ),
    )
    .toBe(events);
}

test("monthly rhythm cold: signup, dashboard, import, decide, chase copy, export, history, CSV", async ({
  page,
}) => {
  await test.step("signup — a fresh local-mode firm", async () => {
    await page.goto("/signup");
    await page.getByLabel("Your name").fill("Devika Rao");
    await page.getByLabel("Your email").fill("devika@raoassociates.invalid");
    await page.getByLabel("Firm name").fill("Rao & Co");
    await page.getByRole("button", { name: "Create firm" }).click();
    await expect(page).toHaveURL(/\/settings\/members$/);
  });

  await test.step("dashboard — the three fixture clients seed and render their real states", async () => {
    await page.goto("/dashboard");
    await expect(page.getByTestId("client-row-shakti")).toBeVisible();
    await expect(page.getByTestId("client-row-shakti").locator(".chip")).toContainText(
      "Not started",
    );
    await expect(page.getByTestId("client-row-vasant")).toContainText("QRMP");
    await expect(page.getByTestId("client-row-ganpati").locator(".chip")).toContainText(
      "Not started",
    );
  });

  await test.step("import — register + GSTR-2B portal JSON through the real import screen", async () => {
    await importShakti(page);
  });

  await test.step("decide — worklist buckets render; accept, reject-with-reason, pend-with-reason", async () => {
    await page.goto("/clients/shakti/worklist");
    const matchedCount = Number(await page.getByTestId("tab-matched-count").textContent());
    expect(matchedCount).toBeGreaterThan(0);
    expect(Number(await page.getByTestId("tab-mismatched-count").textContent())).toBeGreaterThan(0);
    expect(Number(await page.getByTestId("tab-not_filed-count").textContent())).toBeGreaterThan(0);

    const matchedRow = page.getByTestId("worklist-record").first();
    await expect(matchedRow).toBeVisible();
    await matchedRow.getByTestId("ra-accept").click();
    await expect(matchedRow.getByTestId("state-chip")).toContainText("Accepted");
    await waitForSealed(
      page,
      "shakti",
      (await matchedRow.getAttribute("data-doc-id")) as string,
      1,
    );

    await page.getByTestId("tab-mismatched").click();
    const mismatchedRows = page.getByTestId("worklist-record");
    await expect(mismatchedRows.first()).toBeVisible();

    const rejectRow = mismatchedRows.first();
    await rejectRow.getByTestId("ra-reject").click();
    const rejectPopover = page.getByTestId("reason-popover-reject");
    await rejectPopover
      .getByTestId("reason-textarea")
      .fill("Value differs from our books; supplier to issue a revised note.");
    await rejectPopover.getByTestId("reason-confirm").click();
    await expect(rejectRow.getByTestId("state-chip")).toContainText("Rejected");
    await waitForSealed(page, "shakti", (await rejectRow.getAttribute("data-doc-id")) as string, 1);

    // A second, distinct row — never the CN past its one-tax-period pend
    // limit (D-052/actions.spec.ts), so this pend is expected to succeed.
    const pendRow = mismatchedRows.filter({ hasNotText: "CN/0142/26-27" }).nth(1);
    await expect(pendRow).toBeVisible();
    await pendRow.getByTestId("ra-pend").click();
    const pendPopover = page.getByTestId("reason-popover-pend");
    await pendPopover.getByTestId("reason-textarea").fill("Awaiting supplier confirmation.");
    await pendPopover.getByTestId("reason-confirm").click();
    await expect(pendRow.getByTestId("state-chip")).toContainText("Pending");
    await waitForSealed(page, "shakti", (await pendRow.getAttribute("data-doc-id")) as string, 1);
  });

  await test.step("chase copy — a not-in-IMS supplier card, template switch, copy to clipboard", async () => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/clients/shakti/chase");
    const card = page.locator('[data-testid^="chase-card-"]').first();
    await expect(card).toBeVisible();

    const messageBox = card.locator('[data-testid^="chase-message-"]');
    const formalText = await messageBox.innerText();
    await card.locator('[data-testid^="template-select-"]').selectOption("hinglish");
    const hinglishText = await messageBox.innerText();
    expect(hinglishText).toContain("Namaste");
    expect(hinglishText).not.toBe(formalText);

    await card.getByRole("button", { name: "Copy email text" }).click();
    await expect(card.getByRole("button", { name: "Copied" })).toBeVisible();
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toBe(hinglishText);
  });

  await test.step("export — counts, the UNVERIFIED schema label, the download", async () => {
    await page.goto("/clients/shakti/export");
    await expect(page.getByTestId("count-accept")).toHaveText("1");
    await expect(page.getByTestId("count-reject")).toHaveText("1");
    await expect(page.getByTestId("count-pend")).toHaveText("1");
    await expect(page.getByTestId("schema-status")).toContainText(
      "UNVERIFIED — not yet round-tripped through the GSTN IMS Offline Tool",
    );
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("download-json").click(),
    ]);
    expect(download.suggestedFilename()).toBe("ims-actions-07AABCS1234F1ZT-082026.json");
    const bytes = readFileSync(await download.path());
    expect(JSON.parse(bytes.toString("utf8"))._schema_status).toBe(
      "UNVERIFIED — not yet round-tripped through the GSTN IMS Offline Tool",
    );
    await expect(page.getByTestId("export-history-row")).toHaveCount(1);
  });

  await test.step("history — the full trail (2 imports + accept + reject + pend + export)", async () => {
    await page.goto("/clients/shakti/history");
    await expect(page.locator('[data-testid="history-row"][data-filter="import"]')).toHaveCount(2);
    await expect(page.locator('[data-testid="history-row"][data-filter="accept"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="history-row"][data-filter="reject"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="history-row"][data-filter="pend"]')).toHaveCount(1);
    // S24b: the export audit event is recorded against the period-level
    // subject id (`local.ts` recordExport, `periodSubjectIdFor`), not one of
    // the document ids the period index walks — `listPeriodHistoryLocal`
    // now also reads `listExportEvents()` for this period's subject, so it
    // surfaces here too, beside the Export screen's own history panel
    // (`export-history-row`, asserted above).
    await expect(page.locator('[data-testid="history-row"][data-filter="export"]')).toHaveCount(1);
    await expect(page.getByTestId("history-row")).toHaveCount(6);
  });

  await test.step("CSV — the audit trail downloads", async () => {
    const [dl] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("history-csv").click(),
    ]);
    expect(dl.suggestedFilename()).toBe("audit-shakti-2026-08.csv");
    const csv = readFileSync(await dl.path(), "utf8");
    const lines = csv.split("\r\n").filter(Boolean);
    expect(lines).toHaveLength(7); // header + the 6 history rows above
  });
});
