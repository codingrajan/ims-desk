// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
"use client";

import { ImportScreen } from "@/ui/ImportScreen";
import { TrialBanner } from "@/ui/billing/TrialBanner";
import type { Client } from "@/ui/data/clients";
import { getClient } from "@/ui/data/clients";
import { appKv } from "@/ui/data/kv-instance";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";

export default function ClientImportPage() {
  const params = useParams<{ clientId: string }>();
  const [client, setClient] = useState<Client | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    getClient(appKv(), params.clientId).then((c) => {
      if (!cancelled) setClient(c);
    });
    return () => {
      cancelled = true;
    };
  }, [params.clientId]);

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
      </main>
    );
  }

  return (
    <>
      <TrialBanner />
      <ImportScreen client={client} />
    </>
  );
}
