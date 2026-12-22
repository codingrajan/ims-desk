// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Export route (S11; step 04 of the client-period workflow,
 * design/ims-desk/mockups/05-export.html). The screen reads the browser's
 * `Store` (`ExportScreen`): the rows the import screen persisted and the
 * decisions the worklist made. Export is never trial-gated. S19b (D-059):
 * the client itself resolves through `useClient` — the Store's
 * `ClientStore`, never the fixture array.
 */
"use client";

import { TrialBanner } from "@/ui/billing/TrialBanner";
import { DEFAULT_PERIOD_ID, DEFAULT_PERIOD_LABEL } from "@/ui/data/clients";
import { useClient } from "@/ui/data/use-client";
import { ExportScreen } from "@/ui/export/ExportScreen";
import Link from "next/link";
import { useParams } from "next/navigation";

export default function ClientExportPage() {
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
    <>
      <TrialBanner />
      <ExportScreen
        client={client}
        periodId={DEFAULT_PERIOD_ID}
        periodLabel={DEFAULT_PERIOD_LABEL}
      />
    </>
  );
}
