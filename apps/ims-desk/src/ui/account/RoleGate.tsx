// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Renders `requireRole(role, session)` (src/auth/roles.ts): the page for a
 * member who holds the role, a sign-in prompt for a visitor, and a plain
 * refusal — inside the firm's own chrome — for a member who does not. The
 * database refuses the same actions on its own; this is the UI saying so.
 */
"use client";

import { requireRole } from "@/auth/roles";
import type { Role, Session } from "@/store/types";
import Link from "next/link";
import { InlineAlert } from "../InlineAlert";
import { AccountFrame } from "./AccountFrame";
import { type FirmArea, FirmShell } from "./FirmShell";
import { useSession } from "./useSession";

const AREA_LABEL: Record<FirmArea, string> = {
  clients: "Clients",
  members: "Members",
  billing: "Billing",
};

export function RoleGate({
  requires,
  area,
  children,
}: {
  requires: Role;
  area: FirmArea;
  children: (session: Session, reload: () => Promise<void>) => React.ReactNode;
}) {
  const state = useSession();
  if (state.loading) {
    return <main className="acct-page" aria-busy="true" />;
  }
  const check = requireRole(requires, state.session);
  if (!check.ok && check.reason === "signed_out") {
    return (
      <AccountFrame title="Sign in to continue">
        <p className="section-sub" data-testid="role-signed-out">
          {AREA_LABEL[area]} belongs to a firm. Sign in, or create your firm.
        </p>
        <p className="acct-alt">
          <Link href="/login">Sign in</Link> · <Link href="/signup">Create a firm</Link>
        </p>
      </AccountFrame>
    );
  }
  if (!check.ok) {
    const session = state.session!;
    return (
      <FirmShell session={session} active={area}>
        <h1 className="section-title">{AREA_LABEL[area]}</h1>
        <div className="gate-refused" data-testid="role-refused">
          <InlineAlert
            variant="info"
            title="Admins only"
            body={
              <>
                Billing and firm settings are admin-only. You are <b>staff</b> at{" "}
                {session.firm.name}; ask an admin if you need a change here.
              </>
            }
          />
        </div>
      </FirmShell>
    );
  }
  return (
    <FirmShell session={check.session} active={area}>
      {children(check.session, state.reload)}
    </FirmShell>
  );
}
