// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S16 packet point 2: a banner when the trial is at or under 7 days left, or
 * has ended. Renders nothing while loading, signed out, subscribed, or
 * trial > 7 days out — the common case, so most pages show nothing here.
 * Conservative on "expired" (D-043's rule generalised): the copy says the
 * worklist goes read-only and export still works: it does not itself gate
 * anything (worklist/export actions are S9's file, out of this session's
 * touch list) — this banner only ever tells the CA where they stand and
 * links to `/billing`.
 */
"use client";

import Link from "next/link";
import { useTrial } from "./useTrial";

export function TrialBanner() {
  const info = useTrial();
  if (info.loading || !info.trial) return null;
  const trial = info.trial;

  if (trial.kind === "payment_issue") {
    return (
      <div className="alert alert-danger" role="alert" data-testid="trial-banner-payment-issue">
        <span className="ico" aria-hidden="true">
          ✗
        </span>
        <div>
          <div className="a-title">There is a problem with your payment</div>
          <div className="a-body">
            Your subscription is {trial.status}. <Link href="/billing">Open billing</Link> to fix
            it.
          </div>
        </div>
      </div>
    );
  }

  if (trial.kind === "trial" && trial.daysLeft <= 7) {
    return (
      <div className="alert alert-info" role="alert" data-testid="trial-banner-ending">
        <span className="ico" aria-hidden="true">
          i
        </span>
        <div>
          <div className="a-title">
            {trial.daysLeft} day{trial.daysLeft === 1 ? "" : "s"} left in your free trial
          </div>
          <div className="a-body">
            Free until your first export completes, or day 45, whichever comes first.{" "}
            <Link href="/billing">Manage billing</Link>
          </div>
        </div>
      </div>
    );
  }

  if (trial.kind === "trial_ended") {
    return (
      <div className="alert alert-danger" role="alert" data-testid="trial-banner-expired">
        <span className="ico" aria-hidden="true">
          ✗
        </span>
        <div>
          <div className="a-title">Your free trial has ended</div>
          <div className="a-body">
            The worklist is read-only; you can still export what you have already matched.{" "}
            <Link href="/billing">Start a subscription</Link>
          </div>
        </div>
      </div>
    );
  }

  return null;
}
