// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S11: the trial reads the recorded export (D-037), and only an expired,
 * unsubscribed trial makes the worklist read-only.
 */
import { trialState } from "@/billing/trial";
import { memoryKV } from "@/store/kv";
import { LocalStore } from "@/store/local";
import { describe, expect, it } from "vitest";
import { firmFirstExportAt, worklistReadOnlyReason } from "./gating";

const actor = { kind: "authenticated" as const, id: "u", name: "u" };
const counts = { accept: 1, reject: 0, pend: 0, total: 1 };

describe("firmFirstExportAt", () => {
  it("is null before any export, then the earliest export across the firm's clients", async () => {
    const kv = memoryKV();
    const stores = {
      shakti: new LocalStore(kv, { tenantId: "shakti", actor }),
      vasant: new LocalStore(kv, { tenantId: "vasant", actor }),
    };
    const read = (id: string) => stores[id as keyof typeof stores].listExportEvents();
    expect(await firmFirstExportAt(["shakti", "vasant"], read)).toBeNull();

    const first = await stores.vasant.recordExport({
      clientId: "vasant",
      periodId: "2026-08",
      kind: "offline_json",
      actionCounts: counts,
      contentHash: "b".repeat(64),
    });
    await stores.shakti.recordExport({
      clientId: "shakti",
      periodId: "2026-08",
      kind: "offline_json",
      actionCounts: counts,
      contentHash: "c".repeat(64),
    });
    const at = await firmFirstExportAt(["shakti", "vasant"], read);
    expect(first.ok && at?.toISOString()).toBe(first.ok && first.value.createdAt);
  });
});

describe("worklistReadOnlyReason", () => {
  const created = new Date("2026-08-01T00:00:00Z");
  it("gates only an ended trial, and says why", () => {
    const live = trialState({
      firmCreatedAt: created,
      firstExportAt: null,
      subscription: null,
      now: new Date("2026-08-10T00:00:00Z"),
    });
    const byExport = trialState({
      firmCreatedAt: created,
      firstExportAt: new Date("2026-08-12T06:00:00Z"),
      subscription: null,
      now: new Date("2026-08-13T00:00:00Z"),
    });
    const byDays = trialState({
      firmCreatedAt: created,
      firstExportAt: null,
      subscription: null,
      now: new Date("2026-09-20T00:00:00Z"),
    });
    const paid = trialState({
      firmCreatedAt: created,
      firstExportAt: new Date("2026-08-12T06:00:00Z"),
      subscription: { status: "active" },
      now: new Date("2026-09-20T00:00:00Z"),
    });
    expect(worklistReadOnlyReason(null)).toBeNull();
    expect(worklistReadOnlyReason(live)).toBeNull();
    expect(worklistReadOnlyReason(paid)).toBeNull();
    expect(worklistReadOnlyReason(byExport)).toMatch(/first export was recorded on 12 Aug 2026/);
    expect(worklistReadOnlyReason(byDays)).toMatch(/45-day free trial ended on 15 Sept? 2026/);
  });
});
