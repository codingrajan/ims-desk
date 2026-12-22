// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The dashboard's data wiring (S8b, D-055; S19b, D-059): the firm's own
 * clients (`useClients`, the Store's `ClientStore`) and each one's worklist
 * are read from the browser's `Store`, then `buildDashboard` composes the
 * view model. Rendered only once both have answered, so no tile ever shows
 * a state the store does not hold.
 */
"use client";

import { useClients } from "@/ui/data/use-client";
import { useWorklists } from "@/ui/data/use-worklist";
import { DashboardView } from "./DashboardView";
import { buildDashboard } from "./buildDashboard";
import { DASHBOARD_NOW } from "./clientRhythm";

export function StoreDashboard() {
  const clients = useClients();
  const worklists = useWorklists(clients?.map((c) => c.id) ?? []);
  if (!clients || !worklists) {
    return (
      <main style={{ padding: "24px" }}>
        <p>Loading&hellip;</p>
      </main>
    );
  }
  return <DashboardView vm={buildDashboard(DASHBOARD_NOW, worklists, clients)} />;
}
