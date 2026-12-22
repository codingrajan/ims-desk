// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { ClockResult } from "@/engine/clock";
import { describe, expect, it } from "vitest";
import { buildT3Digest, clientsAtRisk } from "./t3Digest";

function clockAt(daysToGen2b: number, stage: ClockResult["stage"]): ClockResult {
  return { gen2bDate: "2026-09-14", dueDate: "2026-09-20", daysToGen2b, stage };
}

describe("clientsAtRisk / buildT3Digest", () => {
  it("selects caution AND danger, excludes locked and info", () => {
    const clients = [
      { name: "A", gstin: "g1", clock: clockAt(7, "info"), exported: false },
      { name: "B", gstin: "g2", clock: clockAt(3, "caution"), exported: false },
      { name: "C", gstin: "g3", clock: clockAt(2, "danger"), exported: false },
      { name: "D", gstin: "g4", clock: clockAt(0, "locked"), exported: false },
    ];
    expect(clientsAtRisk(clients).map((c) => c.name)).toEqual(["B", "C"]);
  });

  it("excludes a client already exported even if its clock is caution/danger", () => {
    const clients = [
      { name: "A", gstin: "g1", clock: clockAt(3, "caution"), exported: true },
      { name: "B", gstin: "g2", clock: clockAt(1, "danger"), exported: true },
    ];
    expect(clientsAtRisk(clients)).toEqual([]);
  });

  it("returns null (no send) when nobody is at risk", () => {
    const clients = [{ name: "A", gstin: "g1", clock: clockAt(7, "info"), exported: false }];
    expect(buildT3Digest({ firmName: "Firm", periodLabel: "Aug 2026", clients })).toBeNull();
  });

  it("builds one email listing every at-risk client, dates included", () => {
    const clients = [
      {
        name: "Shakti Polymers",
        gstin: "07AABCS1234F1ZT",
        clock: clockAt(3, "caution"),
        exported: false,
      },
      {
        name: "Ganpati Industries",
        gstin: "24AAGPI9087R1Z5",
        clock: clockAt(1, "danger"),
        exported: false,
      },
      {
        name: "Vasant Traders",
        gstin: "27AAVPT4521Q1Z8",
        clock: clockAt(7, "info"),
        exported: false,
      },
      {
        name: "Exported Co",
        gstin: "07EXPRT0001Z1Z1",
        clock: clockAt(2, "danger"),
        exported: true,
      },
    ];
    const email = buildT3Digest({
      firmName: "Mehra & Associates",
      periodLabel: "Aug 2026",
      clients,
    });
    expect(email).not.toBeNull();
    expect(email!.subject).toContain("2 clients");
    expect(email!.text).toContain("Shakti Polymers");
    expect(email!.text).toContain("Ganpati Industries");
    expect(email!.text).not.toContain("Vasant Traders");
    expect(email!.text).not.toContain("Exported Co");
    expect(email!.text).toContain("2026-09-14");
    expect(email!.text).toContain("2026-09-20");
  });
});
