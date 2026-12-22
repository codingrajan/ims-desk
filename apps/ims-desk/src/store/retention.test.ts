// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The 90-day post-cancellation window (05 §3; D-033 trial lapse), on a fake
 * clock. Its SQL twin is `retention_purge_due_at` in 0005_retention.sql,
 * proven in supabase/tests/retention.test.sql.
 */
import { describe, expect, it } from "vitest";
import { RETENTION_EXPORT_WINDOW_DAYS, retentionWindow } from "./retention";

const DAY = 86_400_000;
const T0 = new Date("2026-01-01T00:00:00.000Z");
const at = (days: number) => new Date(T0.getTime() + days * DAY);

describe("retentionWindow", () => {
  it("is 90 days (pending legal review)", () => {
    expect(RETENTION_EXPORT_WINDOW_DAYS).toBe(90);
  });

  it("a live subscription is live, however old the firm", () => {
    for (const status of ["active", "authenticated"] as const) {
      expect(
        retentionWindow({
          firmCreatedAt: T0,
          firstExportAt: at(3),
          subscription: { status, lastEventAt: at(10).toISOString() },
          now: at(900),
        }),
      ).toEqual({ kind: "live" });
    }
  });

  it("a payment issue is never a cancellation (conservative)", () => {
    for (const status of ["pending", "halted"] as const) {
      expect(
        retentionWindow({
          firmCreatedAt: T0,
          firstExportAt: null,
          subscription: { status, lastEventAt: at(1).toISOString() },
          now: at(900),
        }).kind,
      ).toBe("live");
    }
  });

  it("cancellation opens a read-only export window; day 90 exactly is due", () => {
    const sub = { status: "cancelled" as const, lastEventAt: at(100).toISOString() };
    const input = { firmCreatedAt: T0, firstExportAt: at(3), subscription: sub };

    expect(retentionWindow({ ...input, now: at(100) })).toEqual({
      kind: "export_window",
      readOnly: true,
      openedAt: at(100),
      purgeDueAt: at(190),
      daysLeft: 90,
    });
    expect(retentionWindow({ ...input, now: new Date(at(190).getTime() - 1) })).toMatchObject({
      kind: "export_window",
      daysLeft: 1,
    });
    expect(retentionWindow({ ...input, now: at(190) })).toEqual({
      kind: "purge_due",
      openedAt: at(100),
      purgeDueAt: at(190),
    });
  });

  it("completed behaves as cancelled", () => {
    expect(
      retentionWindow({
        firmCreatedAt: T0,
        firstExportAt: null,
        subscription: { status: "completed", lastEventAt: at(5).toISOString() },
        now: at(95),
      }).kind,
    ).toBe("purge_due");
  });

  it("a cancellation with no event time never becomes due (window reopens at now)", () => {
    const r = retentionWindow({
      firmCreatedAt: T0,
      firstExportAt: null,
      subscription: { status: "cancelled", lastEventAt: null },
      now: at(900),
    });
    expect(r).toMatchObject({ kind: "export_window", openedAt: at(900), daysLeft: 90 });
  });

  it("trial running is live; a trial lapsed at day 45 is due at day 135 (D-033)", () => {
    const base = { firmCreatedAt: T0, firstExportAt: null, subscription: null };
    expect(retentionWindow({ ...base, now: at(44) }).kind).toBe("live");
    expect(retentionWindow({ ...base, now: at(45) })).toMatchObject({
      kind: "export_window",
      openedAt: at(45),
      purgeDueAt: at(135),
    });
    expect(retentionWindow({ ...base, now: at(135) }).kind).toBe("purge_due");
  });

  it("a trial ended by the first export opens the window at the export (D-037)", () => {
    const r = retentionWindow({
      firmCreatedAt: T0,
      firstExportAt: at(12),
      subscription: { status: "trialing", lastEventAt: null },
      now: at(20),
    });
    expect(r).toMatchObject({ kind: "export_window", openedAt: at(12), purgeDueAt: at(102) });
  });

  it("an abandoned checkout ('created') runs on the trial clock", () => {
    expect(
      retentionWindow({
        firmCreatedAt: T0,
        firstExportAt: null,
        subscription: { status: "created", lastEventAt: at(2).toISOString() },
        now: at(10),
      }).kind,
    ).toBe("live");
  });
});
