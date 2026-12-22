// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Clock — the two-date truth (01-prd.md §2 F3, 02-ux.md §5, D-021 QRMP).
 * Pure module, no DOM/IO: `computeClock` takes the client's own rhythm and a
 * `now` (the caller's clock, fake in tests) and returns the two dates the
 * banner always shows together — GSTR-2B generation (or its QRMP quarterly
 * generation) and the hard wall (that client's own GSTR-3B/IFF due date) —
 * plus the stage the banner is drawn in.
 *
 * Binding rules:
 * - "Both dates on the banner; stages info/caution/danger keyed to the
 *   client's own filing rhythm" (01-prd.md F3).
 * - QRMP is a client attribute; the 2B-generation date for a QRMP client is
 *   the QUARTER's 14th-of-next-month, never the monthly date — it is that
 *   client's own IMS clock (design/ims-desk/mockups/01-dashboard.html).
 * - QRMP due-date state grouping (Rule 61A categories): Chhattisgarh, MP,
 *   Gujarat, Maharashtra, Karnataka, Goa, Kerala, Lakshadweep, TN,
 *   Puducherry, A&N Islands, Telangana, AP and D&NH/D&D file by the 22nd;
 *   every other state/UT (incl. Delhi, per the mockup's own note) files by
 *   the 24th.
 * - Stage boundaries (design/ims-desk/mockups/01-dashboard.html ClockBanner
 *   variant strip, verbatim: 7 days -> info, 3 days -> caution (live),
 *   2 days -> danger, 0 -> locked) plus 02-ux.md §5 ("T-3 days: banner +
 *   digest… No panic-red until T-2"): >3 days remaining is info, exactly 3
 *   is caution, 1-2 is danger, 0 or generation date passed is locked.
 */

export type ClockStage = "info" | "caution" | "danger" | "locked";

export interface ClientClockInput {
  /** The tax period under reconciliation, "YYYY-MM". */
  taxPeriod: string;
  /** QRMP (quarterly) vs monthly cadence. */
  qrmp: boolean;
  /** Two-digit GST state code (the client's registration state) — QRMP due-date group only. */
  stateCode: string;
}

export interface ClockResult {
  /** ISO yyyy-mm-dd. GSTR-2B generation date — monthly, or this client's QRMP quarter's. */
  gen2bDate: string;
  /** ISO yyyy-mm-dd. The hard wall: this client's own GSTR-3B (or QRMP IFF) due date. */
  dueDate: string;
  /** Days remaining to `gen2bDate`, floored at 0 once it has passed. */
  daysToGen2b: number;
  stage: ClockStage;
  /** QRMP only: "Jul-Sep 2026"-style label for the quarter `taxPeriod` falls in. */
  quarterLabel?: string;
}

/** Rule 61A "Category X" state/UT codes — 22nd-of-month QRMP due date. Everyone else is the 24th. */
const CATEGORY_X_STATE_CODES: ReadonlySet<string> = new Set([
  "22", // Chhattisgarh
  "23", // Madhya Pradesh
  "24", // Gujarat
  "25", // Daman & Diu / Dadra & Nagar Haveli (merged UT)
  "26", // Dadra & Nagar Haveli and Daman & Diu
  "27", // Maharashtra
  "29", // Karnataka
  "30", // Goa
  "31", // Lakshadweep
  "32", // Kerala
  "33", // Tamil Nadu
  "34", // Puducherry
  "35", // Andaman & Nicobar Islands
  "36", // Telangana
  "37", // Andhra Pradesh
]);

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

/**
 * "14 Sep" — the voice rule's day+short-month pair (03-design-system.md §6;
 * D-066/F-04/S27 item 3), for `ClockResult.gen2bDate`/`dueDate` wherever
 * they render in prose. ISO stays everywhere a figure is tabular.
 */
export function formatDayMonth(iso: string): string {
  const [, m, d] = iso.split("-");
  return `${Number(d)} ${MONTH_NAMES[Number(m) - 1]}`;
}

/**
 * "Thu 11 Sep 2026 · IST" — the dashboard topbar's date/time stamp
 * (01-dashboard.html `.topbar-right`; D-066/F-05/S27 item 6). This product
 * has one registration timezone (India); `Asia/Kolkata` never observes DST,
 * so the "IST" suffix is always correct.
 */
export function formatHeaderStamp(date: Date): string {
  // month: "numeric" (mapped through MONTH_NAMES below), not "short" — ICU's
  // en-GB short month for September is "Sept" (4 letters), which would
  // disagree with formatDayMonth's "Sep" (the mockup/voice rule's form).
  const parts = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "numeric",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const month = MONTH_NAMES[Number(get("month")) - 1];
  return `${get("weekday")} ${Number(get("day"))} ${month} ${get("year")} · IST`;
}

function parsePeriod(taxPeriod: string): { year: number; month: number } {
  const [y, m] = taxPeriod.split("-").map(Number);
  return { year: y, month: m }; // month: 1-12
}

/** yyyy-mm-dd for `day` in the month AFTER (year, month) (1-12), i.e. the following month. */
function nextMonthDate(year: number, month: number, day: number): { iso: string; date: Date } {
  const y = month === 12 ? year + 1 : year;
  const m = month === 12 ? 1 : month + 1;
  const date = new Date(Date.UTC(y, m - 1, day));
  const iso = `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { iso, date };
}

/** The quarter (start month 1/4/7/10) `month` (1-12) falls in, same year. */
function quarterStartMonth(month: number): number {
  return Math.floor((month - 1) / 3) * 3 + 1;
}

function dueDateDay(stateCode: string): number {
  return CATEGORY_X_STATE_CODES.has(stateCode) ? 22 : 24;
}

function daysBetween(from: Date, to: Date): number {
  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const a = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  const b = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
  return Math.round((b - a) / MS_PER_DAY);
}

function stageFor(daysToGen2b: number): ClockStage {
  if (daysToGen2b <= 0) return "locked";
  if (daysToGen2b <= 2) return "danger";
  if (daysToGen2b === 3) return "caution";
  return "info";
}

export function computeClock(input: ClientClockInput, now: Date): ClockResult {
  const { year, month } = parsePeriod(input.taxPeriod);

  if (!input.qrmp) {
    const gen2b = nextMonthDate(year, month, 14);
    const due = nextMonthDate(year, month, 20);
    const daysToGen2b = Math.max(0, daysBetween(now, gen2b.date));
    return {
      gen2bDate: gen2b.iso,
      dueDate: due.iso,
      daysToGen2b,
      stage: stageFor(daysToGen2b),
    };
  }

  const qStartMonth = quarterStartMonth(month);
  const qEndMonth = qStartMonth + 2;
  const gen2b = nextMonthDate(year, qEndMonth, 14);
  const due = nextMonthDate(year, qEndMonth, dueDateDay(input.stateCode));
  const daysToGen2b = Math.max(0, daysBetween(now, gen2b.date));
  const quarterLabel = `${MONTH_NAMES[qStartMonth - 1]}-${MONTH_NAMES[qEndMonth - 1]} ${year}`;
  return {
    gen2bDate: gen2b.iso,
    dueDate: due.iso,
    daysToGen2b,
    stage: stageFor(daysToGen2b),
    quarterLabel,
  };
}
