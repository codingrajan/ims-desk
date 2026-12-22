// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * History route (S17 packet step 2; 02-ux.md S7): the client-period's
 * timeline and audit CSV, read from the browser's `Store` like the worklist
 * and chase routes (D-055). S19b (D-059): the client itself resolves
 * through `useClient` — the Store's `ClientStore`, never the fixture array.
 */
"use client";

import { AppShell } from "@/ui/AppShell";
import { DEFAULT_PERIOD_ID, DEFAULT_PERIOD_LABEL } from "@/ui/data/clients";
import { useClient } from "@/ui/data/use-client";
import { HistoryScreen } from "@/ui/history/HistoryScreen";
import Link from "next/link";
import { useParams } from "next/navigation";

export default function ClientHistoryPage() {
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

  return (
    <AppShell
      clientId={client.id}
      clientName={client.name}
      clientGstin={client.gstin ?? ""}
      periodLabel={DEFAULT_PERIOD_LABEL}
      // History is not one of the 01–04 steps: no step is marked active.
      activeStep={null}
    >
      <HistoryScreen
        clientId={client.id}
        periodId={DEFAULT_PERIOD_ID}
        periodLabel={DEFAULT_PERIOD_LABEL}
      />
    </AppShell>
  );
}
