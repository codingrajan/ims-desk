// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
"use client";

import { MembersScreen } from "@/ui/account/MembersScreen";
import { RoleGate } from "@/ui/account/RoleGate";
import { SampleFilesPrompt } from "@/ui/onboarding/SampleFilesPrompt";

export default function MembersPage() {
  return (
    <RoleGate requires="admin" area="members">
      {(session, reload) => (
        <>
          <SampleFilesPrompt />
          <MembersScreen session={session} reloadSession={reload} />
        </>
      )}
    </RoleGate>
  );
}
