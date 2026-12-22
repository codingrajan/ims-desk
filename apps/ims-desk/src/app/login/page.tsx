// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
"use client";

import { authMode } from "@/auth/config";
import { AccountFrame } from "@/ui/account/AccountFrame";
import { LocalLogin } from "@/ui/account/LocalLogin";
import { SupabaseAuthForms } from "@/ui/account/SupabaseAuthForms";
import Link from "next/link";

export default function LoginPage() {
  return (
    <AccountFrame title="Sign in">
      {authMode === "supabase" ? (
        <>
          <SupabaseAuthForms intent="login" inviteToken={null} />
          <p className="acct-alt">
            New firm? <Link href="/signup">Create an account</Link>
          </p>
        </>
      ) : (
        <LocalLogin />
      )}
    </AccountFrame>
  );
}
