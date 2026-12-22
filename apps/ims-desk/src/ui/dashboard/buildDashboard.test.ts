// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { shaktiWorklist } from "@/store/fixtures.testkit";
import type { Client } from "@/store/types";
import { FIXTURE_CLIENTS } from "@/ui/data/clients";
import { describe, expect, it } from "vitest";
import { buildDashboard as build } from "./buildDashboard";
import { DASHBOARD_NOW } from "./clientRhythm";

// S8b: shakti's worklist is its stored import; vasant and ganpati have none.
const worklists = { shakti: await shaktiWorklist() };
// S19b (D-059): `clients` is now an explicit argument, not a compile-time
// import inside buildDashboard — FIXTURE_CLIENTS here is this test's own
// choice of fixture data, not a hidden default.
const buildDashboard = (clients: readonly Client[] = FIXTURE_CLIENTS) =>
  build(DASHBOARD_NOW, worklists, clients);

describe("buildDashboard", () => {
  it("splits QRMP clients into their own section (D-021: QRMP is a client attribute)", () => {
    const vm = buildDashboard();
    expect(vm.qrmp.map((r) => r.client.id)).toEqual(["vasant"]);
    expect(vm.monthly.map((r) => r.client.id).sort()).toEqual(["ganpati", "shakti"]);
  });

  it("risk-sorts monthly clients: not-started outranks in-progress", () => {
    const vm = buildDashboard();
    const statuses = vm.monthly.map((r) => r.state.status);
    // ganpati has no fixture files (not_started); shakti has real data (in_progress).
    expect(statuses).toEqual(["not_started", "in_progress"]);
    expect(vm.monthly[0].client.id).toBe("ganpati");
  });

  it("the QRMP client's clock uses the quarter's generation date, not the monthly one", () => {
    const vm = buildDashboard();
    const vasant = vm.qrmp[0];
    expect(vasant.clock.gen2bDate).toBe("2026-10-14");
    expect(vasant.clock.quarterLabel).toBe("Jul-Sep 2026");
  });

  it("the fixed demo clock (T-3, 11 Sep 2026) puts the monthly clock in caution", () => {
    const vm = buildDashboard();
    const shakti = vm.monthly.find((r) => r.client.id === "shakti");
    expect(shakti?.clock.daysToGen2b).toBe(3);
    expect(shakti?.clock.stage).toBe("caution");
  });

  it("totals count clients needing attention (not_started + in_progress)", () => {
    const vm = buildDashboard();
    expect(vm.totals.clientCount).toBe(3);
    expect(vm.totals.needAttention).toBe(3); // shakti in_progress, ganpati+vasant not_started
    expect(vm.totals.itcUnactionedActual).toBeGreaterThan(0);
  });

  it("reads clients from the `clients` argument, not a compile-time fixture array (D-059)", () => {
    const own: Client = {
      id: "own-client",
      firmId: "own-firm",
      name: "A CA's Own Client Pvt Ltd",
      gstin: "07AABCS1234F1ZT",
      qrmp: false,
      stateCode: "07",
    };
    const vm = buildDashboard([own]);
    expect(vm.totals.clientCount).toBe(1);
    expect(vm.monthly.map((r) => r.client.id)).toEqual(["own-client"]);
  });
});
