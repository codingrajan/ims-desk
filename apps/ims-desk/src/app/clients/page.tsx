// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
"use client";

import { RoleGate } from "@/ui/account/RoleGate";
import { ClientsScreen } from "@/ui/clients/ClientsScreen";

// S14: client roster is reconciliation work, open to every member (F7) — the
// same "staff" floor `RoleGate` already uses for the reconciliation screens.
export default function ClientsPage() {
  return (
    <RoleGate requires="staff" area="clients">
      {() => <ClientsScreen />}
    </RoleGate>
  );
}
