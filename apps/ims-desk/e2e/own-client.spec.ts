// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { expect, test } from "@playwright/test";
import { GSTR2B_JSON, TALLY_CSV } from "./import-helper";

/**
 * S19b (D-059): every client screen resolves its client through the Store's
 * `ClientStore`, never the compile-time `FIXTURE_CLIENTS` array. This is the
 * one end-to-end check that a CA's *own* client — created in `/clients`,
 * never one of "shakti"/"vasant"/"ganpati" — works the whole way through:
 * sign up, create the client, import, worklist, accept, export, history.
 *
 * Before S19b, the worklist/export/chase/history routes looked the client
 * id up in `FIXTURE_CLIENTS.find` and rendered "No such client." for any id
 * that wasn't one of the three fixtures — this spec is red on that code
 * (see the S19b commit message for the run).
 *
 * The client's GSTIN matches the M1 fixture files (`import-helper.ts`) so
 * the same register + GSTR-2B pair reconciles as it does for "shakti" —
 * only the client *id* is new, minted by `ClientStore.createClient`, never
 * a fixture id.
 */

type Hooks = { __IMS_TEST_HOOKS__?: { auditEventCount(t: string, d: string): Promise<number> } };

async function waitForSealed(
  page: import("@playwright/test").Page,
  docId: string,
  clientId: string,
) {
  await expect
    .poll(() =>
      page.evaluate(
        ([t, d]) =>
          (window as unknown as Hooks).__IMS_TEST_HOOKS__?.auditEventCount(t, d) ??
          Promise.resolve(-1),
        [clientId, docId],
      ),
    )
    .toBe(1);
}

test("a CA's own client (not a fixture id) works end to end: import, worklist, accept, export, history", async ({
  page,
}) => {
  await page.goto("/signup");
  await page.getByLabel("Your name").fill("Asha Mehra");
  await page.getByLabel("Your email").fill("asha@mehra.invalid");
  await page.getByLabel("Firm name").fill("Mehra & Associates");
  await page.getByLabel("Firm GSTIN (optional)").fill("");
  await page.getByRole("button", { name: "Create firm" }).click();
  await expect(page).toHaveURL(/\/settings\/members$/);

  // Create the client in /clients — never a fixture id.
  await page.goto("/clients");
  await page.getByLabel("Client name").fill("Kaveri Fabrics Pvt Ltd");
  await page.getByLabel("GSTIN (optional)").fill("07AABCS1234F1ZT");
  await page.getByLabel("Filing rhythm").selectOption("monthly");
  await page.getByRole("button", { name: "Add client" }).click();
  const row = page.locator('[data-testid^="client-row-"]', { hasText: "Kaveri Fabrics Pvt Ltd" });
  await expect(row).toBeVisible();

  // The dashboard resolves the same client through the Store — not started
  // (nothing imported yet) links to its import page, whatever id it minted.
  await page.goto("/dashboard");
  const dashRow = page.locator('[data-testid^="client-row-"]', {
    hasText: "Kaveri Fabrics Pvt Ltd",
  });
  await expect(dashRow).toBeVisible();
  await dashRow.click();
  await expect(page).toHaveURL(/\/clients\/[^/]+\/import$/);
  const clientId = new URL(page.url()).pathname.split("/")[2];
  expect(["shakti", "vasant", "ganpati"]).not.toContain(clientId);

  // Import the M1 fixture pair through the real import screen.
  await expect(page.getByRole("heading", { name: /Import/ })).toBeVisible();
  await page.getByTestId("slot-register-input").setInputFiles(TALLY_CSV);
  await expect(page.getByTestId("mapping-wizard")).toBeVisible();
  await page.getByTestId("confirm-mapping").click();
  await expect(page.getByTestId("slot-register")).toContainText("Parsed", { timeout: 15000 });
  await page.getByTestId("slot-portal-input").setInputFiles(GSTR2B_JSON);
  await expect(page.getByTestId("slot-portal")).toContainText("Parsed", { timeout: 15000 });

  // Worklist shows rows for this client (not a fixture-array 404).
  await page.goto(`/clients/${clientId}/worklist`);
  const matchedCount = Number(await page.getByTestId("tab-matched-count").textContent());
  expect(matchedCount).toBeGreaterThan(0);

  // Accept one row.
  const first = page.getByTestId("worklist-record").first();
  await expect(first).toBeVisible();
  await first.getByTestId("ra-accept").click();
  await expect(first.getByTestId("state-chip")).toContainText("Accepted");
  const docId = (await first.getAttribute("data-doc-id")) as string;
  await waitForSealed(page, docId, clientId);

  // Export downloads.
  await page.goto(`/clients/${clientId}/export`);
  await expect(page.getByTestId("count-accept")).toHaveText("1");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("download-json").click(),
  ]);
  // Filename is GSTIN + period (engine/serialize.ts), not the client id.
  expect(download.suggestedFilename()).toBe("ims-actions-07AABCS1234F1ZT-082026.json");
  await expect(page.getByTestId("export-history-row")).toHaveCount(1);

  // History shows the accept.
  await page.goto(`/clients/${clientId}/history`);
  const acceptRow = page.locator('[data-testid="history-row"][data-filter="accept"]');
  await expect(acceptRow).toHaveCount(1);
});
