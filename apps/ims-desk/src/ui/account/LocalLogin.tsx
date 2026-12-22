// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Local mode sign-in: pick one of the profiles this browser holds. No
 * password — local mode is one device, and the label says so.
 */
"use client";

import { localAccounts } from "@/auth/store";
import type { Member } from "@/store/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

export function LocalLogin() {
  const router = useRouter();
  const [profiles, setProfiles] = useState<Member[] | null>(null);

  useEffect(() => {
    localAccounts().listProfiles().then(setProfiles);
  }, []);

  if (!profiles) return null;
  if (profiles.length === 0) {
    return (
      <>
        <p className="section-sub">No firm on this browser yet.</p>
        <p className="acct-alt">
          <Link href="/signup">Create a firm</Link>
        </p>
      </>
    );
  }

  async function continueAs(userId: string) {
    const r = await localAccounts().switchProfile(userId);
    if (r.ok) router.push("/dashboard");
  }

  return (
    <>
      <p className="section-sub">Continue as a profile held in this browser.</p>
      <ul className="profile-list" data-testid="profile-list">
        {profiles.map((p) => (
          <li key={p.userId}>
            <button type="button" onClick={() => continueAs(p.userId)}>
              <span className="who">{p.name ?? p.email}</span>
              <span className="meta">
                {p.email} · {p.role}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
