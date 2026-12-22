// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Firm-level chrome for settings and billing: the AppShell's 192px nav
 * (same `.shell`/`.nav` classes), firm name and GSTIN in the brand block,
 * the signed-in member at the foot of the nav.
 */
"use client";

import { authMode } from "@/auth/config";
import { localAccounts } from "@/auth/store";
import { supabaseBrowser } from "@/auth/supabase-browser";
import type { Session } from "@/store/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ModeLabel } from "./AccountFrame";
import "./account.css";

export type FirmArea = "clients" | "members" | "billing";

export function FirmShell({
  session,
  active,
  children,
}: {
  session: Session;
  active: FirmArea;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const { member, firm } = session;

  async function signOut() {
    if (authMode === "local") await localAccounts().signOut();
    else await supabaseBrowser()?.auth.signOut();
    router.push("/login");
  }

  return (
    <div className="shell">
      <nav className="nav">
        <div className="brand">
          {firm.name}
          <span className={firm.gstin ? "mono" : undefined}>
            {firm.gstin ?? "Chartered Accountants"}
          </span>
        </div>
        <ul>
          <li>
            <Link href="/dashboard" className={undefined}>
              Dashboard
            </Link>
          </li>
          <li>
            <Link href="/clients" className={active === "clients" ? "active" : undefined}>
              Clients
            </Link>
          </li>
          <li>
            <Link href="/settings/members" className={active === "members" ? "active" : undefined}>
              Members
            </Link>
          </li>
          <li>
            <Link href="/billing" className={active === "billing" ? "active" : undefined}>
              Billing
            </Link>
          </li>
        </ul>
        <div className="nav-foot">
          <span data-testid="signed-in-as">
            {member.name ?? member.email} · {member.role}
          </span>
          <button type="button" className="btn-ghost" onClick={signOut}>
            {authMode === "local" ? "Switch profile" : "Sign out"}
          </button>
        </div>
        <ModeLabel />
      </nav>
      <div className="main">
        <div className="content">{children}</div>
      </div>
    </div>
  );
}
