// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Chase route (S10 packet; step 03 of the client-period workflow,
 * design/ims-desk/mockups/04-chase.html's `.steps`). The clock is computed
 * client-side; the supplier cards come from the browser's `Store`
 * (`StoreChase`, S8b/D-055) — the rows the import screen persisted — and
 * render in the client `ChaseScreen`. S19b (D-059): the client itself
 * resolves through `useClient` — the Store's `ClientStore`, never the
 * fixture array.
 */
"use client";

import { computeClock } from "@/engine/clock";
import { AppShell } from "@/ui/AppShell";
import { TrialBanner } from "@/ui/billing/TrialBanner";
import { StoreChase } from "@/ui/chase/StoreChase";
import { DASHBOARD_NOW, rhythmFor } from "@/ui/dashboard/clientRhythm";
import { DEFAULT_PERIOD_ID, DEFAULT_PERIOD_LABEL, DEMO_FIRM_NAME } from "@/ui/data/clients";
import { useClient } from "@/ui/data/use-client";
import Link from "next/link";
import { useParams } from "next/navigation";

const LONG_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function longDateLabel(iso: string): string {
  const [, m, d] = iso.split("-");
  return `${Number(d)} ${LONG_MONTHS[Number(m) - 1]}`;
}

export default function ClientChasePage() {
  const params = useParams<{ clientId: string }>();
  const client = useClient(params.clientId);

  if (client === undefined) {
    return (
      <main style={{ padding: "24px" }}>
        <p>Loading&hellip;</p>
      </main>
    );
  }
  if (client === null) {
    return (
      <main style={{ padding: "24px" }}>
        <p>No such client.</p>
        <p>
          <Link href="/clients">Back to clients</Link>
        </p>
      </main>
    );
  }

  const rhythm = rhythmFor(client);
  const clock = computeClock(
    { taxPeriod: DEFAULT_PERIOD_ID, qrmp: rhythm.qrmp, stateCode: rhythm.stateCode },
    DASHBOARD_NOW,
  );

  return (
    <AppShell
      clientId={client.id}
      clientName={client.name}
      clientGstin={client.gstin ?? ""}
      periodLabel={DEFAULT_PERIOD_LABEL}
      activeStep="chase"
      client={client}
    >
      <TrialBanner />
      <StoreChase
        clientId={client.id}
        clientName={client.name}
        clientGstin={client.gstin ?? ""}
        firmName={DEMO_FIRM_NAME}
        periodLabel={DEFAULT_PERIOD_LABEL}
        gen2bDateLabel={longDateLabel(clock.gen2bDate)}
        dueDateLabel={longDateLabel(clock.dueDate)}
      />
    </AppShell>
  );
}
