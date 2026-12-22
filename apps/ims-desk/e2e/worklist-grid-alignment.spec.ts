// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { type Page, expect, test } from "@playwright/test";
import { importShakti } from "./import-helper";

/**
 * S26: `table.grid`'s `<colgroup>` (`WorklistScreen.tsx`) declares each
 * column's width, but in this app's real render tree (a `display:grid`
 * shell ancestor, two-axis sticky/scroll `.grid-scroll`) that declaration
 * alone was not reliably honoured by the `th`/`td` boxes -- confirmed by
 * direct `getBoundingClientRect()`/`getComputedStyle()` measurement, not a
 * `fullPage`-screenshot artifact (this test never takes one). Every column's
 * width is now also pinned on the cell itself by position (`worklist.css`,
 * the block above `th.froz, td.froz`); this test is the red-then-green
 * assertion for that fix (S26 packet point 2) at both evidence widths.
 */
async function assertGridAlignment(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await importShakti(page);
  await page.goto("/clients/shakti/worklist");
  await expect(page.getByTestId("worklist-record").first()).toBeVisible();

  const { froz3XValues, mismatches } = await page.evaluate(() => {
    const table = document.querySelector("table.grid") as HTMLTableElement;
    const colWidths = Array.from(table.querySelectorAll("colgroup col")).map(
      (c) => (c as HTMLTableColElement).style.width,
    );
    const ths = Array.from(table.querySelectorAll("thead tr.colrow > th"));
    const mismatches = ths
      .map((th, i) => ({
        i,
        thWidth: Math.round(th.getBoundingClientRect().width),
        colWidth: Number.parseFloat(colWidths[i] ?? "NaN"),
      }))
      .filter((row) => row.thWidth !== row.colWidth);

    const froz3XValues = Array.from(
      new Set(
        Array.from(document.querySelectorAll("tbody.rec td.froz-3")).map((td) =>
          Math.round(td.getBoundingClientRect().x),
        ),
      ),
    );
    return { froz3XValues, mismatches };
  });

  expect(
    mismatches,
    `th widths differing from their <col> width: ${JSON.stringify(mismatches)}`,
  ).toEqual([]);
  expect(
    froz3XValues,
    `td.froz-3 should share one x, saw: ${JSON.stringify(froz3XValues)}`,
  ).toHaveLength(1);
}

test("worklist grid: every th matches its <col> width and every td.froz-3 shares one x, at 1366", async ({
  page,
}) => {
  await assertGridAlignment(page, 1366);
});

test("worklist grid: every th matches its <col> width and every td.froz-3 shares one x, at 1280", async ({
  page,
}) => {
  await assertGridAlignment(page, 1280);
});
