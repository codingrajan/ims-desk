// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
"use client";

import { authMode } from "@/auth/config";
import { AccountFrame } from "@/ui/account/AccountFrame";
import { LocalCreateFirm, LocalJoin } from "@/ui/account/LocalSignup";
import { SupabaseAuthForms } from "@/ui/account/SupabaseAuthForms";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";

function Signup() {
  const invite = useSearchParams().get("invite");
  const title = invite ? "Accept invite" : "Create your firm";
  return (
    <AccountFrame title={title}>
      {authMode === "supabase" ? (
        <SupabaseAuthForms intent="signup" inviteToken={invite} />
      ) : invite ? (
        <LocalJoin token={invite} />
      ) : (
        <LocalCreateFirm />
      )}
      <p className="acct-alt" style={{ borderTop: "none", paddingTop: 8 }}>
        How IMS Desk handles your firm&rsquo;s and your clients&rsquo; data:{" "}
        <Link href="/privacy">Privacy</Link> · <Link href="/terms">Terms</Link>
      </p>
    </AccountFrame>
  );
}

export default function SignupPage() {
  return (
    <Suspense>
      <Signup />
    </Suspense>
  );
}
