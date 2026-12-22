// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Dashboard view-model assembly (F6): all clients x current period, clock
 * per client rhythm, risk sort ("not-started outranks" — 01-prd.md §2 F6).
 * Pure composition over `clock.ts` + `reconciliation.ts` + the caller's own
 * `clients` list (S19b, D-059: the Store's `ClientStore`, read by
 * `StoreDashboard.tsx` via `useClients`, never a compile-time fixture array)
 * and each client's stored worklist (S8b: loaded from the `Store` by
 * `StoreDashboard.tsx`) — no React here, so it is unit-testable without a DOM.
 */
import { computeClock } from "@/engine/clock";
import type { ClockResult } from "@/engine/clock";
import type { Worklist } from "@/store/documents";
import { DEFAULT_PERIOD_ID, DEFAULT_PERIOD_LABEL } from "@/ui/data/clients";
import type { Client } from "@/ui/data/clients";
import { DASHBOARD_NOW, rhythmFor } from "./clientRhythm";
import { type ClientDashboardState, getClientDashboardState } from "./reconciliation";

export interface DashboardClientRow {
  client: Client;
  qrmp: boolean;
  clock: ClockResult;
  state: ClientDashboardState;
}

export interface DashboardViewModel {
  periodLabel: string;
  now: Date;
  /** Non-QRMP clients, inside the current monthly window, risk-sorted. */
  monthly: DashboardClientRow[];
  /** QRMP clients — their own rhythm, shown in a separate section (D-021). */
  qrmp: DashboardClientRow[];
  totals: {
    clientCount: number;
    needAttention: number;
    itcUnactionedActual: number;
  };
}

const STATUS_RANK: Record<ClientDashboardState["status"], number> = {
  not_started: 0,
  in_progress: 1,
  exported: 2,
  done: 3,
};

/**
 * `worklists`: each client's `Store.getWorklist` output; a missing client
 * reads as not started. `clients`: the firm's own client roster
 * (`ClientStore.listClients`), not a fixture default.
 */
export function buildDashboard(
  now: Date = DASHBOARD_NOW,
  worklists: Readonly<Record<string, Worklist | null>> = {},
  clients: ReadonlyArray<Client> = [],
): DashboardViewModel {
  const rows: DashboardClientRow[] = clients.map((client) => {
    const rhythm = rhythmFor(client);
    const clock = computeClock(
      { taxPeriod: DEFAULT_PERIOD_ID, qrmp: rhythm.qrmp, stateCode: rhythm.stateCode },
      now,
    );
    const state = getClientDashboardState(client.id, worklists[client.id] ?? null);
    return { client, qrmp: rhythm.qrmp, clock, state };
  });

  const monthly = rows
    .filter((r) => !r.qrmp)
    .sort((a, b) => STATUS_RANK[a.state.status] - STATUS_RANK[b.state.status]);
  const qrmp = rows.filter((r) => r.qrmp);

  const needAttention = rows.filter(
    (r) => r.state.status === "not_started" || r.state.status === "in_progress",
  ).length;
  const itcUnactionedActual = rows.reduce((s, r) => s + (r.state.itcUnactioned ?? 0), 0);

  return {
    periodLabel: DEFAULT_PERIOD_LABEL,
    now,
    monthly,
    qrmp,
    totals: {
      clientCount: rows.length,
      needAttention,
      itcUnactionedActual,
    },
  };
}
