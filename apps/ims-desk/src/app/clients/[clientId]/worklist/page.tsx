// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Worklist route (S8 packet). The rows are read from the browser's `Store`
 * by `StoreWorklist` (S8b, D-055) — whatever the import screen persisted for
 * this client-period. S19b (D-059): the client itself resolves through
 * `useClient` — the Store's `ClientStore`, never the fixture array — so a
 * client a CA created in `/clients` works here too.
 */
"use client";

import { TrialBanner } from "@/ui/billing/TrialBanner";
import { DEFAULT_PERIOD_LABEL } from "@/ui/data/clients";
import { useClient } from "@/ui/data/use-client";
import { StoreWorklist } from "@/ui/worklist/StoreWorklist";
import type { TabKey } from "@/ui/worklist/model";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";

const TAB_KEYS: readonly TabKey[] = ["matched", "mismatched", "not_filed"];

function parseTab(value: string | null): TabKey | undefined {
  return TAB_KEYS.find((k) => k === value);
}

export default function ClientWorklistPage() {
  const params = useParams<{ clientId: string }>();
  const searchParams = useSearchParams();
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

  const synthetic = searchParams.get("synthetic");
  const syntheticCount = synthetic ? Number.parseInt(synthetic, 10) : undefined;
  const initialTab = parseTab(searchParams.get("tab"));

  return (
    <>
      <TrialBanner />
      <StoreWorklist
        client={client}
        periodLabel={DEFAULT_PERIOD_LABEL}
        syntheticCount={syntheticCount}
        initialTab={initialTab}
      />
    </>
  );
}
