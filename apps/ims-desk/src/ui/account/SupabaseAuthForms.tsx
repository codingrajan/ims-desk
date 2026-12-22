// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Supabase mode sign-up / sign-in (05 §1: email+password and email OTP only;
 * no OAuth). Rendered only when both public keys are set. COMPILED, UNTESTED
 * LIVE until keys row 1 — no test drives these forms, and no build here has
 * the keys, so they never render in this repo.
 */
"use client";

import { accountStore } from "@/auth/store";
import { supabaseBrowser } from "@/auth/supabase-browser";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "./Field";

type Method = "password" | "otp";

export function SupabaseAuthForms({
  intent,
  inviteToken,
}: {
  intent: "signup" | "login";
  inviteToken: string | null;
}) {
  const router = useRouter();
  const [method, setMethod] = useState<Method>("password");
  const [otpSentTo, setOtpSentTo] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const needsFirm = intent === "signup" && !inviteToken;

  /** After Supabase has a session: join the invited firm, or create one. */
  async function finish(f: FormData) {
    const store = accountStore();
    if (inviteToken) {
      const r = await store.acceptInvite(inviteToken, { name: "", email: "" });
      if (!r.ok) return setMessage(r.message);
    } else if (needsFirm) {
      const r = await store.createFirm({
        firmName: String(f.get("firm-name") ?? ""),
        gstin: String(f.get("firm-gstin") ?? "") || null,
        you: { name: "", email: "" },
      });
      if (!r.ok) return setMessage(r.message);
    }
    router.push(needsFirm ? "/settings/members" : "/dashboard");
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const supabase = supabaseBrowser();
    if (!supabase) return setMessage("Supabase is not configured.");
    const f = new FormData(e.currentTarget);
    const email = String(f.get("email") ?? "").trim();
    setBusy(true);
    setMessage(null);
    try {
      if (method === "password") {
        const password = String(f.get("password") ?? "");
        const { data, error } =
          intent === "signup"
            ? await supabase.auth.signUp({ email, password })
            : await supabase.auth.signInWithPassword({ email, password });
        if (error) return setMessage(error.message);
        if (!data.session) return setMessage(`Confirm the link sent to ${email}, then sign in.`);
        return await finish(f);
      }
      if (!otpSentTo) {
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: { shouldCreateUser: intent === "signup" },
        });
        if (error) return setMessage(error.message);
        setOtpSentTo(email);
        return;
      }
      const { error } = await supabase.auth.verifyOtp({
        email: otpSentTo,
        token: String(f.get("otp") ?? "").trim(),
        type: "email",
      });
      if (error) return setMessage(error.message);
      return await finish(f);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <div className="form-row method-tabs" role="tablist" aria-label="Sign-in method">
        {(["password", "otp"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={method === m}
            className={method === m ? "btn-secondary" : "btn-ghost"}
            onClick={() => {
              setMethod(m);
              setOtpSentTo(null);
            }}
          >
            {m === "password" ? "Email and password" : "Email code"}
          </button>
        ))}
      </div>
      <div className="form-grid">
        <Field id="email" label="Email" type="email" autoComplete="email" required />
        {method === "password" && (
          <Field
            id="password"
            label="Password"
            type="password"
            autoComplete={intent === "signup" ? "new-password" : "current-password"}
            required
          />
        )}
        {method === "otp" && otpSentTo && (
          <Field
            id="otp"
            label={`Code sent to ${otpSentTo}`}
            inputMode="numeric"
            autoComplete="one-time-code"
            className="mono"
            required
          />
        )}
        {needsFirm && (
          <>
            <Field id="firm-name" label="Firm name" autoComplete="organization" required />
            <Field id="firm-gstin" label="Firm GSTIN (optional)" className="mono" maxLength={15} />
          </>
        )}
      </div>
      {message && (
        <p className="form-error" role="alert">
          {message}
        </p>
      )}
      <div className="action-row">
        <button type="submit" className="btn-primary" disabled={busy}>
          {method === "otp" && !otpSentTo
            ? "Send code"
            : intent === "signup"
              ? "Create account"
              : "Sign in"}
        </button>
      </div>
    </form>
  );
}
