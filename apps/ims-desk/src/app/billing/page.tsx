// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
"use client";

import type { StoredStatus } from "@/billing/razorpay";
import type { TrialState } from "@/billing/trial";
import { InlineAlert } from "@/ui/InlineAlert";
import { RoleGate } from "@/ui/account/RoleGate";
import { billingStore } from "@/ui/billing/store";
import { useTrial } from "@/ui/billing/useTrial";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

// S12 built only the admin gate; S16 adds the trial/subscription read and
// the "Start subscription" button. D-054: this build never shows prices
// in-app.
type ConfigState = { loading: true } | { loading: false; configured: boolean };
type SubscribeState =
  | { phase: "idle" }
  | { phase: "working" }
  | { phase: "error"; message: string };

const STATUS_LABEL: Record<StoredStatus, string> = {
  trialing: "No subscription yet",
  created: "Subscription created — waiting on Razorpay authorisation",
  authenticated: "Authorised — active from the next charge",
  active: "Active",
  pending: "Payment pending",
  halted: "Payment halted",
  cancelled: "Cancelled",
  completed: "Completed",
};

export default function BillingPage() {
  return (
    <RoleGate requires="admin" area="billing">
      {(session) => <BillingScreen firmId={session.firm.id} firmName={session.firm.name} />}
    </RoleGate>
  );
}

function BillingScreen({ firmId, firmName }: { firmId: string; firmName: string }) {
  const [config, setConfig] = useState<ConfigState>({ loading: true });
  const [subscribe, setSubscribe] = useState<SubscribeState>({ phase: "idle" });
  const [shortUrl, setShortUrl] = useState<string | null>(null);
  const trialInfo = useTrial();

  useEffect(() => {
    let cancelled = false;
    fetch("/api/billing/config")
      .then((r) => r.json())
      .then((j: { configured: boolean }) => {
        if (!cancelled) setConfig({ loading: false, configured: j.configured });
      })
      .catch(() => {
        if (!cancelled) setConfig({ loading: false, configured: false });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const startSubscription = useCallback(async () => {
    setSubscribe({ phase: "working" });
    try {
      const res = await fetch("/api/billing/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ firmId }),
      });
      const json = (await res.json()) as
        | { ok: true; subscription: { id: string; status: string; shortUrl: string | null } }
        | { ok: false; code: string; message?: string };
      if (!json.ok) {
        setSubscribe({
          phase: "error",
          message:
            "message" in json && json.message
              ? json.message
              : "Payments are not yet enabled on this installation.",
        });
        return;
      }
      // S15's open item: persist razorpay_sub_id through the Store. The API
      // route cannot — it has no browser IndexedDB — so the client applies
      // the created subscription into the same LocalBillingStore the trial
      // banner and this screen both read.
      await billingStore().applySubscriptionEvent({
        eventId: `create:${json.subscription.id}`,
        payloadHash: `create:${json.subscription.id}`,
        event: {
          eventId: `create:${json.subscription.id}`,
          name: "local.subscription.created",
          firmId,
          razorpaySubId: json.subscription.id,
          status: "created",
          eventAt: new Date().toISOString(),
          currentPeriodEnd: null,
        },
      });
      setShortUrl(json.subscription.shortUrl);
      setSubscribe({ phase: "idle" });
      if (!trialInfo.loading) trialInfo.reload();
    } catch (e) {
      setSubscribe({ phase: "error", message: (e as Error).message });
    }
  }, [firmId, trialInfo]);

  return (
    <>
      <h1 className="section-title">Billing</h1>
      <p className="section-sub">{firmName}</p>
      {/* e2e only: the firm id, so `e2e/billing.spec.ts` can drive the test hook for this firm. */}
      <span data-testid="firm-id" hidden>
        {firmId}
      </span>

      <section aria-label="Trial" data-testid="billing-trial">
        {trialInfo.loading ? null : trialInfo.trial === null ? null : (
          <TrialSummary trial={trialInfo.trial} />
        )}
      </section>

      <section aria-label="Subscription" data-testid="billing-subscription">
        {config.loading ? null : !config.configured ? (
          <div data-testid="billing-not-configured">
            <InlineAlert
              variant="info"
              title="Payments are not yet enabled on this installation"
              body="No payment provider is connected to this build. Nothing is charged."
            />
          </div>
        ) : (
          <>
            {trialInfo.loading || !trialInfo.trial ? null : (
              <p className="section-sub">
                Subscription:{" "}
                {
                  STATUS_LABEL[
                    trialInfo.trial.kind === "subscribed" ||
                    trialInfo.trial.kind === "payment_issue"
                      ? trialInfo.trial.status
                      : "trialing"
                  ]
                }
              </p>
            )}
            <button
              type="button"
              className="btn-primary"
              onClick={startSubscription}
              disabled={subscribe.phase === "working"}
              data-testid="start-subscription"
            >
              {subscribe.phase === "working" ? "Starting…" : "Start subscription"}
            </button>
            {shortUrl && (
              <p className="section-sub">
                <a href={shortUrl}>Continue to payment</a>
              </p>
            )}
            {subscribe.phase === "error" && (
              <InlineAlert
                variant="danger"
                title="Could not start the subscription"
                body={subscribe.message}
              />
            )}
          </>
        )}
      </section>

      <p className="section-sub">The plan and its price are set by whoever runs this deployment.</p>
    </>
  );
}

function TrialSummary({ trial }: { trial: TrialState }) {
  if (trial.kind === "subscribed") {
    return <InlineAlert variant="success" title="Subscribed" body={`Status: ${trial.status}`} />;
  }
  if (trial.kind === "payment_issue") {
    return (
      <InlineAlert
        variant="danger"
        title="Payment issue"
        body={`Your subscription is ${trial.status}. Check your payment method with Razorpay.`}
      />
    );
  }
  if (trial.kind === "trial_ended") {
    return (
      <InlineAlert
        variant="danger"
        title="Your free trial has ended"
        body="The worklist is read-only; export still works. Start a subscription below to unlock it again."
      />
    );
  }
  return (
    <InlineAlert
      variant="info"
      title={`${trial.daysLeft} day${trial.daysLeft === 1 ? "" : "s"} left in your free trial`}
      body="Free until your first export completes, or day 45, whichever comes first. No card required."
    />
  );
}
