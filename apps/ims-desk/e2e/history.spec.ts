// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Page, expect, test } from "@playwright/test";
import { GSTR2B_JSON, TALLY_CSV } from "./import-helper";

// S17 packet step 5: an accept then a reject appear in the timeline; the CSV
// downloads and a malicious supplier name is prefix-quoted in it (05 §8).

const PAYLOAD = "=cmd|' /C calc'!A0";

/** The Shakti register with its first supplier renamed to a DDE payload. */
function maliciousRegister(): string {
  const text = readFileSync(TALLY_CSV, "utf8");
  const replaced = text.replace(",Varnika Cotton Mills,", `,${PAYLOAD},`);
  if (replaced === text) throw new Error("fixture changed: Varnika Cotton Mills not found");
  const dir = mkdtempSync(path.join(tmpdir(), "ims-history-"));
  const file = path.join(dir, "shakti-malicious-tally.csv");
  writeFileSync(file, replaced);
  return file;
}

async function importPair(page: Page, registerCsv: string) {
  await page.goto("/clients/shakti/import");
  await expect(page.getByRole("heading", { name: /Import/ })).toBeVisible();
  await page.getByTestId("slot-register-input").setInputFiles(registerCsv);
  await expect(page.getByTestId("mapping-wizard")).toBeVisible();
  await page.getByTestId("confirm-mapping").click();
  await expect(page.getByTestId("slot-register")).toContainText("Parsed", { timeout: 15000 });
  await page.getByTestId("slot-portal-input").setInputFiles(GSTR2B_JSON);
  await expect(page.getByTestId("slot-portal")).toContainText("Parsed", { timeout: 15000 });
}

test("empty period says where history starts", async ({ page }) => {
  await page.goto("/clients/shakti/history");
  await expect(page.getByTestId("history-empty")).toHaveText(
    "History starts with your first import.",
  );
});

test("an accept then a reject appear in the timeline; the CSV quotes a malicious supplier", async ({
  page,
}) => {
  await importPair(page, maliciousRegister());
  await page.goto("/clients/shakti/history");
  await expect(page.getByTestId("history-row")).toHaveCount(2); // two imports
  await expect(page.getByTestId("history-filter-import")).toContainText("2");

  await page.waitForFunction(() => !!window.__imsHistoryTestHooks);
  const acted = await page.evaluate(async (payload) => {
    const h = window.__imsHistoryTestHooks;
    if (!h) throw new Error("no history test hooks");
    const docs = await h.periodDocs("shakti", "2026-08");
    const bad = docs.find((d) => d.supplierName === payload);
    if (!bad) throw new Error(`no document named ${payload}`);
    let accepted: string | null = null;
    for (const d of docs) {
      if (d.id === bad.id) continue;
      const r = await h.applyAction("shakti", d.id, "accept", null, "Asha Mehra");
      if (r.ok) {
        accepted = d.invoiceNo;
        break;
      }
    }
    // Events are ordered by created_at (ms in the local store); two actions
    // inside one millisecond have no order of their own (first run of this
    // spec was flaky on exactly that), and no person acts that fast.
    await new Promise((r) => setTimeout(r, 20));
    const rej = await h.applyAction("shakti", bad.id, "reject", "duplicate bill", "Ravi Kumar");
    return { accepted, rejected: rej.ok ? bad.invoiceNo : null };
  }, PAYLOAD);
  expect(acted.accepted).not.toBeNull();
  expect(acted.rejected).not.toBeNull();

  await page.reload();
  const rows = page.getByTestId("history-row");
  await expect(rows).toHaveCount(4);
  // Oldest first: the two imports, then the accept, then the reject.
  await expect(rows.nth(2)).toHaveAttribute("data-filter", "accept");
  await expect(rows.nth(2)).toContainText("Asha Mehra");
  await expect(rows.nth(3)).toHaveAttribute("data-filter", "reject");
  await expect(rows.nth(3)).toContainText("Ravi Kumar");
  await expect(rows.nth(3)).toContainText("duplicate bill");
  await expect(rows.nth(3)).toContainText(String(acted.rejected));
  await expect(rows.nth(3)).toContainText(/\d{1,2} \w{3} \d{4}, \d{2}:\d{2} IST/);

  await page.getByTestId("history-filter-reject").click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("duplicate bill");

  const [dl] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("history-csv").click(),
  ]);
  expect(dl.suggestedFilename()).toBe("audit-shakti-2026-08.csv");
  const file = await dl.path();
  const csv = readFileSync(file, "utf8");
  const lines = csv.split("\r\n").filter(Boolean);
  expect(lines).toHaveLength(5); // header + the whole trail, whatever the filter shows
  const rejectLine = lines.find((l) => l.includes("duplicate bill"));
  expect(rejectLine).toBeDefined();
  expect(rejectLine).toContain(`,'${PAYLOAD},`);
  // No cell anywhere begins with a bare formula trigger.
  for (const line of lines) {
    expect(line).not.toMatch(/(^|,)[=+\-@]/);
  }
});
