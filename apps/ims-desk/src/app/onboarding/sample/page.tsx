// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
"use client";

import { RoleGate } from "@/ui/account/RoleGate";
import { SampleDemo } from "@/ui/onboarding/SampleDemo";

// S19: reuses the "clients" area gate — there is no dedicated onboarding
// `FirmArea` (that type lives in `ui/account/FirmShell.tsx`, out of this
// session's touch list) and adding a client is exactly what this screen does.
export default function OnboardingSamplePage() {
  return (
    <RoleGate requires="staff" area="clients">
      {() => <SampleDemo />}
    </RoleGate>
  );
}
