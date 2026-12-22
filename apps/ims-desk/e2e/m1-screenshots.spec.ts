// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import path from "node:path";
import { expect, test } from "@playwright/test";
import { CORE_LOOP_REJECT_INVOICE } from "../src/engine/serialize.golden";
import { importShakti } from "./import-helper";

/**
 * S11 point 6: the M1 evidence screenshots — 02-ux S1 dashboard, S2 import,
 * S4 worklist, S5 chase, S6 export — at 1366 wide, into
 * docs/ims-desk/evidence/m1/. Opt-in (`IMS_M1_SCREENSHOTS=1`) so an ordinary
 * e2e run never rewrites checked-in evidence. Synthetic data (D-050).
 */
const OUT = path.join(__dirname, "..", "..", "..", "docs", "ims-desk", "evidence", "m1");

test.skip(process.env.IMS_M1_SCREENSHOTS !== "1", "set IMS_M1_SCREENSHOTS=1 to write evidence");
test.use({ viewport: { width: 1366, height: 900 } });

test("M1 screens at 1366: S1 dashboard, S2 import, S4 worklist, S5 chase, S6 export", async ({
  page,
}) => {
  await importShakti(page);
  await page.screenshot({ path: path.join(OUT, "s2-import-1366.png"), fullPage: true });

  await page.goto("/clients/shakti/worklist");
  await expect(page.getByTestId("worklist-record").first()).toBeVisible();
  await page.getByTestId("select-all").check();
  await page.getByTestId("bulk-accept").click();
  await page.getByTestId("tab-mismatched").click();
  const target = page.getByTestId("worklist-record").filter({ hasText: CORE_LOOP_REJECT_INVOICE });
  await target.getByTestId("ra-reject").click();
  const popover = page.getByTestId("reason-popover-reject");
  await popover.getByTestId("reason-textarea").fill("Value differs from our books.");
  await popover.getByTestId("reason-confirm").click();
  await expect(target.getByTestId("state-chip")).toContainText("Rejected");
  const docId = (await target.getAttribute("data-doc-id")) as string;
  await expect
    .poll(() =>
      page.evaluate(
        ([t, d]) =>
          (
            window as unknown as {
              __IMS_TEST_HOOKS__?: { auditEventCount(t: string, d: string): Promise<number> };
            }
          ).__IMS_TEST_HOOKS__?.auditEventCount(t, d) ?? Promise.resolve(-1),
        ["shakti", docId],
      ),
    )
    .toBe(1);
  await page.getByTestId("tab-matched").click();
  await page.screenshot({ path: path.join(OUT, "s4-worklist-1366.png"), fullPage: true });

  await page.goto("/clients/shakti/chase");
  await expect(page.locator("body")).toContainText(/chase/i);
  await page.screenshot({ path: path.join(OUT, "s5-chase-1366.png"), fullPage: true });

  await page.goto("/clients/shakti/export");
  await expect(page.getByTestId("tieout")).toBeVisible();
  await page.screenshot({ path: path.join(OUT, "s6-export-1366.png"), fullPage: true });

  await page.goto("/dashboard");
  await expect(page.locator("body")).toContainText("Shakti");
  await page.screenshot({ path: path.join(OUT, "s1-dashboard-1366.png"), fullPage: true });
});
