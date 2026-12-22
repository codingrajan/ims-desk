// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Local mode sign-up (S12): a password-less profile and the firm, kept in
 * this browser's IndexedDB only. With `?invite=<token>` it is the join form
 * instead: the invitee's name against the email the invite names.
 */
"use client";

import { localAccounts } from "@/auth/store";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { InlineAlert } from "../InlineAlert";
import { Field } from "./Field";

export function LocalCreateFirm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    const r = await localAccounts().createFirm({
      firmName: String(f.get("firm-name") ?? ""),
      gstin: String(f.get("firm-gstin") ?? "") || null,
      you: { name: String(f.get("your-name") ?? ""), email: String(f.get("your-email") ?? "") },
    });
    setBusy(false);
    if (!r.ok) {
      setError(
        r.code === "conflict"
          ? "This browser already holds a firm. Sign in to it instead."
          : r.message,
      );
      return;
    }
    router.push("/settings/members");
  }

  return (
    <form onSubmit={submit} noValidate>
      <p className="section-sub">You become the firm&rsquo;s admin. No password on this device.</p>
      <div className="form-grid">
        <Field id="your-name" label="Your name" autoComplete="name" required />
        <Field
          id="your-email"
          label="Your email"
          type="email"
          autoComplete="email"
          hint="Matches invites on this device. Not sent anywhere."
          required
        />
        <Field id="firm-name" label="Firm name" autoComplete="organization" required />
        <Field
          id="firm-gstin"
          label="Firm GSTIN (optional)"
          className="mono"
          maxLength={15}
          autoCapitalize="characters"
          spellCheck={false}
        />
      </div>
      {error && (
        <p className="form-error" role="alert" data-testid="signup-error">
          {error}
        </p>
      )}
      <div className="action-row">
        <button type="submit" className="btn-primary" disabled={busy}>
          Create firm
        </button>
      </div>
      <p className="acct-alt">
        Already set up on this browser? <Link href="/login">Sign in</Link>
      </p>
    </form>
  );
}

export function LocalJoin({ token }: { token: string }) {
  const router = useRouter();
  const [email, setEmail] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    localAccounts().inviteEmail(token).then(setEmail);
  }, [token]);

  if (email === undefined) return null;
  if (email === null) {
    return (
      <InlineAlert
        variant="danger"
        title="Invite not found"
        body="This link does not match an invite held in this browser. Local mode keeps the firm on one device; open the link where the invite was created."
      />
    );
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    const r = await localAccounts().acceptInvite(token, {
      name: String(f.get("your-name") ?? ""),
      email: email ?? "",
    });
    setBusy(false);
    if (!r.ok) {
      setError(r.message);
      return;
    }
    router.push("/dashboard");
  }

  return (
    <form onSubmit={submit} noValidate>
      <p className="section-sub">You were invited as {email}.</p>
      <div className="form-grid">
        <Field id="your-email" label="Email" value={email} readOnly />
        <Field id="your-name" label="Your name" autoComplete="name" required />
      </div>
      {error && (
        <p className="form-error" role="alert" data-testid="join-error">
          {error}
        </p>
      )}
      <div className="action-row">
        <button type="submit" className="btn-primary" disabled={busy}>
          Join firm
        </button>
      </div>
    </form>
  );
}
