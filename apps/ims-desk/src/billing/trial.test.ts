// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { describe, expect, it } from "vitest";
import { TRIAL_DAYS, firstExportAt, trialEnabled, trialState } from "./trial";

// Fake clock: every `now` is an explicit Date; nothing reads the wall clock.
const DAY = 86_400_000;
const created = new Date("2026-10-01T06:30:00Z");
const at = (ms: number) => new Date(created.getTime() + ms);

describe("trialState — D-037: free through the first completed export or 45 days, whichever first", () => {
  it("TRIAL_DAYS is 45", () => {
    expect(TRIAL_DAYS).toBe(45);
  });

  it("on sign-up day: trialing, 45 days left, ends at created + 45 days", () => {
    expect(
      trialState({ firmCreatedAt: created, firstExportAt: null, subscription: null, now: created }),
    ).toEqual({
      kind: "trial",
      endsAt: at(45 * DAY),
      daysLeft: 45,
    });
  });

  it("45-day anchor, boundary: one ms before day 45 is still trial with 1 day left", () => {
    const s = trialState({
      firmCreatedAt: created,
      firstExportAt: null,
      subscription: null,
      now: at(45 * DAY - 1),
    });
    expect(s).toEqual({ kind: "trial", endsAt: at(45 * DAY), daysLeft: 1 });
  });

  it("45-day anchor, boundary: exactly created + 45 days has ended", () => {
    expect(
      trialState({
        firmCreatedAt: created,
        firstExportAt: null,
        subscription: null,
        now: at(45 * DAY),
      }),
    ).toEqual({
      kind: "trial_ended",
      endedAt: at(45 * DAY),
      reason: "45_days",
    });
  });

  it("day 44 has 1 day and a bit — rounds up to 2", () => {
    const s = trialState({
      firmCreatedAt: created,
      firstExportAt: null,
      subscription: null,
      now: at(43 * DAY + 1),
    });
    expect(s).toMatchObject({ kind: "trial", daysLeft: 2 });
  });

  it("export anchor: the first completed export on day 11 ends the trial at that instant", () => {
    const exp = at(11 * DAY + 3_600_000);
    expect(
      trialState({ firmCreatedAt: created, firstExportAt: exp, subscription: null, now: exp }),
    ).toEqual({
      kind: "trial_ended",
      endedAt: exp,
      reason: "first_export",
    });
  });

  it("export anchor, boundary: one ms before the export is still trial (the export itself is free)", () => {
    const exp = at(11 * DAY);
    const s = trialState({
      firmCreatedAt: created,
      firstExportAt: exp,
      subscription: null,
      now: at(11 * DAY - 1),
    });
    expect(s).toMatchObject({ kind: "trial" });
  });

  it("whichever first: an export after day 45 does not extend or re-date the end", () => {
    const exp = at(50 * DAY);
    expect(
      trialState({
        firmCreatedAt: created,
        firstExportAt: exp,
        subscription: null,
        now: at(60 * DAY),
      }),
    ).toEqual({
      kind: "trial_ended",
      endedAt: at(45 * DAY),
      reason: "45_days",
    });
  });

  it("whichever first: an export on day 44 ends it on day 44", () => {
    const exp = at(44 * DAY);
    expect(
      trialState({
        firmCreatedAt: created,
        firstExportAt: exp,
        subscription: null,
        now: at(46 * DAY),
      }),
    ).toEqual({
      kind: "trial_ended",
      endedAt: exp,
      reason: "first_export",
    });
  });

  it("an export and day 45 at the same instant: ended, reason first_export", () => {
    const exp = at(45 * DAY);
    expect(
      trialState({ firmCreatedAt: created, firstExportAt: exp, subscription: null, now: exp }),
    ).toMatchObject({
      kind: "trial_ended",
      reason: "first_export",
    });
  });

  it("an active or authenticated subscription is subscribed, whatever the trial clock says", () => {
    for (const status of ["active", "authenticated"] as const) {
      for (const now of [created, at(100 * DAY)]) {
        expect(
          trialState({
            firmCreatedAt: created,
            firstExportAt: at(DAY),
            subscription: { status },
            now,
          }),
        ).toEqual({
          kind: "subscribed",
          status,
        });
      }
    }
  });

  it("pending and halted are a payment issue", () => {
    for (const status of ["pending", "halted"] as const) {
      expect(
        trialState({
          firmCreatedAt: created,
          firstExportAt: null,
          subscription: { status },
          now: at(50 * DAY),
        }),
      ).toEqual({
        kind: "payment_issue",
        status,
      });
    }
  });

  it("created / cancelled / completed fall back to the trial clock (no card up front)", () => {
    for (const status of ["created", "cancelled", "completed"] as const) {
      expect(
        trialState({
          firmCreatedAt: created,
          firstExportAt: null,
          subscription: { status },
          now: at(DAY),
        }),
      ).toMatchObject({ kind: "trial" });
      expect(
        trialState({
          firmCreatedAt: created,
          firstExportAt: null,
          subscription: { status },
          now: at(46 * DAY),
        }),
      ).toMatchObject({ kind: "trial_ended", reason: "45_days" });
    }
  });
});

describe("firstExportAt — the first `export` audit event (written by record_export)", () => {
  it("is the earliest export event, ignoring other actions", () => {
    expect(
      firstExportAt([
        { action: "accept", created_at: "2026-10-02T00:00:00Z" },
        { action: "export", created_at: "2026-10-12T09:00:00Z" },
        { action: "export", created_at: "2026-10-11T09:00:00Z" },
      ]),
    ).toEqual(new Date("2026-10-11T09:00:00Z"));
  });

  it("is null with no export", () => {
    expect(firstExportAt([{ action: "accept", created_at: "2026-10-02T00:00:00Z" }])).toBeNull();
    expect(firstExportAt([])).toBeNull();
  });
});

describe("trialEnabled", () => {
  it("is off unless the deployment asks for it", () => {
    expect([undefined, "", "0", "true"].map(trialEnabled)).toEqual([false, false, false, false]);
    expect(trialEnabled("1")).toBe(true);
  });
});
