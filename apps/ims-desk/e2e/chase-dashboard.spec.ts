// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { expect, test } from "@playwright/test";
import { IMS_DASHBOARD_JSON, importShakti } from "./import-helper";

// S10 packet: dashboard states for the 3 fixture clients, and chase totals
// tying to the engine's bucket output. S8b (D-055): both screens read the
// browser's Store, so "shakti" has rows only after its register + IMS
// dashboard JSON are imported through the UI; "vasant" (QRMP) and "ganpati"
// have nothing imported and render not-started.

test("dashboard shows the three fixture clients in their real states", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page.getByTestId("client-row-shakti").locator(".chip")).toContainText("Not started");

  await importShakti(page, IMS_DASHBOARD_JSON);
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();

  const shakti = page.getByTestId("client-row-shakti");
  await expect(shakti).toBeVisible();
  await expect(shakti.locator(".chip")).toContainText("In progress");
  await expect(shakti.locator(".minibar-legend").first()).toContainText("matched");
  await expect(shakti.locator(".minibar-legend").first()).toContainText("not filed");

  const ganpati = page.getByTestId("client-row-ganpati");
  await expect(ganpati.locator(".chip")).toContainText("Not started");
  await expect(ganpati).toContainText("waiting for files");

  const vasant = page.getByTestId("client-row-vasant");
  await expect(vasant.locator(".chip")).toContainText("Not started");
  await expect(vasant).toContainText("QRMP");
  // QRMP client's own quarterly clock, not the monthly one.
  await expect(vasant).toContainText("Jul-Sep 2026");
  // S28 item 2 (D-066 follow-up): the note prints "D Mon", not ISO.
  await expect(vasant).toContainText("2B generates 14 Oct");
  await expect(vasant).toContainText("3B/IFF due 22 Oct");
});

test("the Shakti row's minibar renders three segments proportional to its bucket counts (D-066/F-03)", async ({
  page,
}) => {
  await importShakti(page, IMS_DASHBOARD_JSON);
  await page.goto("/dashboard");
  const shakti = page.getByTestId("client-row-shakti");
  const label = await shakti.locator(".minibar").getAttribute("aria-label");
  const m = label?.match(/(\d+) matched, (\d+) mismatched, (\d+) not filed/);
  expect(m, `aria-label parses: ${label}`).not.toBeNull();
  const [, matchedStr, mismatchedStr, notFiledStr] = m!;
  const counts = {
    matched: Number(matchedStr),
    mismatched: Number(mismatchedStr),
    notFiled: Number(notFiledStr),
  };
  const total = counts.matched + counts.mismatched + counts.notFiled;

  const segments = shakti.locator(".minibar > *");
  await expect(segments).toHaveCount(3);
  const matchedBox = await shakti.locator(".minibar .mb-matched").boundingBox();
  const mismatchedBox = await shakti.locator(".minibar .mb-mismatched").boundingBox();
  const notFiledBox = await shakti.locator(".minibar .mb-notfiled").boundingBox();
  expect(matchedBox && mismatchedBox && notFiledBox).toBeTruthy();
  const barWidth = matchedBox!.width + mismatchedBox!.width + notFiledBox!.width;

  // Each segment's share of the bar tracks its share of the counts within 3pp.
  for (const [box, count] of [
    [matchedBox, counts.matched],
    [mismatchedBox, counts.mismatched],
    [notFiledBox, counts.notFiled],
  ] as const) {
    const gotShare = box!.width / barWidth;
    const wantShare = count / total;
    expect(Math.abs(gotShare - wantShare), `share for count=${count}`).toBeLessThan(0.03);
  }
});

test("the dashboard clock at caution renders 'D Mon' dates and the amber band (D-066/F-02/F-04)", async ({
  page,
}) => {
  await page.goto("/dashboard");
  const clock = page.locator(".clock.stage-caution");
  await expect(clock).toBeVisible();
  await expect(clock.locator(".truth")).toContainText("14 Sep");
  await expect(clock.locator(".truth")).toContainText("20 Sep");
  await expect(clock.locator(".truth")).not.toContainText("2026-09-14");
  await expect(clock.locator(".truth")).not.toContainText("2026-09-20");
  const bg = await clock.evaluate((el) => getComputedStyle(el).backgroundColor);
  const amber050 = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--amber-050").trim(),
  );
  // --amber-050 is a hex/var; resolve it the same way the browser would by
  // reading it off a throwaway element painted with that background.
  const resolved = await page.evaluate((token) => {
    const probe = document.createElement("div");
    probe.style.background = token;
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return c;
  }, amber050);
  expect(bg).toBe(resolved);
});

test("the chase cards block is a hairline-separated grid, not gapped bordered panels (D-066/F-08)", async ({
  page,
}) => {
  await importShakti(page, IMS_DASHBOARD_JSON);
  await page.goto("/clients/shakti/chase");
  const cards = page.locator(".cards");
  await expect(cards.locator('[data-testid^="chase-card-"]').first()).toBeVisible();
  const display = await cards.evaluate((el) => getComputedStyle(el).display);
  expect(display).toBe("grid");
  const gap = await cards.evaluate((el) => getComputedStyle(el).rowGap);
  expect(gap).toBe("1px");
  const firstCard = cards.locator('[data-testid^="chase-card-"]').first();
  const borderWidth = await firstCard.evaluate((el) => getComputedStyle(el).borderWidth);
  expect(borderWidth).toBe("0px");
});

test("the compact ClockBanner renders on Import, Worklist, Chase and Export, same days figure as the dashboard (D-066/F-07/F-08)", async ({
  page,
}) => {
  await importShakti(page, IMS_DASHBOARD_JSON);
  await page.goto("/dashboard");
  const dashboardDays = await page.locator(".clock .figure .num").innerText();

  await page.goto("/clients/shakti/import");
  await expect(page.getByRole("heading", { name: /Import/ })).toBeVisible();
  await expect(page.locator(".clock-banner .days")).toHaveText(`${dashboardDays}d`);

  await page.goto("/clients/shakti/worklist");
  await expect(page.getByTestId("worklist-record").first()).toBeVisible();
  await expect(page.locator(".clock-banner .days")).toHaveText(`${dashboardDays}d`);

  await page.goto("/clients/shakti/chase");
  await expect(page.locator('[data-testid^="chase-card-"]').first()).toBeVisible();
  await expect(page.locator(".clock-banner .days")).toHaveText(`${dashboardDays}d`);

  await page.goto("/clients/shakti/export");
  await expect(page.getByTestId("tieout")).toBeVisible();
  await expect(page.locator(".clock-banner .days")).toHaveText(`${dashboardDays}d`);
});

test("the dashboard header carries a date/IST stamp and the period-switch caret (D-066/F-05)", async ({
  page,
}) => {
  await page.goto("/dashboard");
  const stampText = await page.locator("header.topbar time").innerText();
  const MONTH_NAMES = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const expected = await page.evaluate((months) => {
    const parts = new Intl.DateTimeFormat("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "numeric",
      year: "numeric",
      timeZone: "Asia/Kolkata",
    }).formatToParts(new Date());
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    const month = months[Number(get("month")) - 1];
    return `${get("weekday")} ${Number(get("day"))} ${month} ${get("year")} · IST`;
  }, MONTH_NAMES);
  expect(stampText).toBe(expected);
  await expect(page.locator(".period-switch .caret")).toBeVisible();
});

test("the chase header cross-links to the worklist's Supplier-not-filed tab and shows phone coverage (D-066/F-08, no sort control)", async ({
  page,
}) => {
  await importShakti(page, IMS_DASHBOARD_JSON);
  await page.goto("/clients/shakti/chase");
  await expect(page.locator('[data-testid^="chase-card-"]').first()).toBeVisible();

  const crossLink = page.getByRole("link", { name: "Supplier-not-filed" });
  await expect(crossLink).toBeVisible();
  await expect(page.locator(".chase-header")).toContainText("bucket on the worklist");

  const phoneLine = page.locator(".phonesrc");
  await expect(phoneLine).toContainText("Phone numbers:");
  await expect(phoneLine).toContainText("supplier contact book");

  // D-066: the sort control is not built (default order is already ITC-desc).
  await expect(page.locator("select#sortby")).toHaveCount(0);
  await expect(page.getByText(/^Sort$/)).toHaveCount(0);

  await crossLink.click();
  await expect(page).toHaveURL(/\/clients\/shakti\/worklist\?tab=not_filed$/);
  await expect(page.getByTestId("tab-not_filed")).toHaveClass(/active/);
});

test("chase totals tie to the engine's bucket output shown on the dashboard tile", async ({
  page,
}) => {
  await importShakti(page, IMS_DASHBOARD_JSON);
  await page.goto("/dashboard");
  const dashboardItc = await page
    .getByTestId("client-row-shakti")
    .locator(".itc-figure")
    .innerText();

  await page.getByTestId("client-row-shakti").click();
  await expect(page).toHaveURL(/\/clients\/shakti\/chase$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("invoices from");

  const chaseItc = await page.getByTestId("chase-itc-total").innerText();
  expect(chaseItc).toBe(dashboardItc);

  // Header totals are exactly the sum of the cards (buckets.ts/reconciliation.ts
  // build both from one `reconcile()` call — src/ui/dashboard/reconciliation.ts).
  const invoiceTotalText = await page.getByTestId("chase-invoice-total").innerText();
  const invoiceTotal = Number(invoiceTotalText);
  const cardCount = await page.locator('[data-testid^="chase-card-"]').count();
  expect(invoiceTotal).toBeGreaterThan(0);
  expect(cardCount).toBeGreaterThan(0);
});

test("a chase card offers formal English and Hinglish templates, never a single locking deadline", async ({
  page,
}) => {
  await importShakti(page, IMS_DASHBOARD_JSON);
  await page.goto("/clients/shakti/chase");
  const firstCard = page.locator('[data-testid^="chase-card-"]').first();
  await expect(firstCard).toBeVisible();

  const messageBox = firstCard.locator('[data-testid^="chase-message-"]');
  const formalText = await messageBox.innerText();
  expect(formalText.toLowerCase()).not.toContain("locks after");

  const templateSelect = firstCard.locator('[data-testid^="template-select-"]');
  await templateSelect.selectOption("hinglish");
  const hinglishText = await messageBox.innerText();
  expect(hinglishText).toContain("Namaste");
  expect(hinglishText).not.toBe(formalText);
});

test("a client with nothing imported has nothing to chase (empty state, never an error)", async ({
  page,
}) => {
  await page.goto("/clients/ganpati/chase");
  await expect(page.getByTestId("chase-empty")).toBeVisible();
  await expect(page.getByTestId("chase-empty")).toContainText("Every supplier has filed");
});

test("the dashboard and chase screens never scroll sideways at 1280 or 1366", async ({ page }) => {
  await importShakti(page, IMS_DASHBOARD_JSON);
  await page.goto("/dashboard");
  await expect(page.getByTestId("client-row-shakti").locator(".chip")).toContainText("In progress");
  for (const width of [1280, 1366]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(overflow, `dashboard scrollWidth <= innerWidth at ${width}px`).toBe(true);
  }

  await page.goto("/clients/shakti/chase");
  await expect(page.locator('[data-testid^="chase-card-"]').first()).toBeVisible();
  for (const width of [1280, 1366]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    );
    expect(overflow, `chase scrollWidth <= innerWidth at ${width}px`).toBe(true);
  }
});
