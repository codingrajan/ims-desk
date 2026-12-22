// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { SubscriptionEvent, SubscriptionStatus } from "@/billing/razorpay";
/**
 * S16 packet point 3: `e2e/billing.spec.ts` flips a firm's subscription to
 * `active` "via the LocalStore test hook" — there is no Razorpay in this
 * repo (D-052) to deliver a real webhook, so the test needs a narrow, honest
 * door into the same `LocalBillingStore` the app reads, plus control over
 * the trial clock's `now` (the packet's "fake clock" for the day-40 case).
 *
 * Additive only: nothing here changes `LocalBillingStore`'s behaviour or its
 * interface, and nothing here ever reaches Razorpay or Supabase. Gated
 * behind `NEXT_PUBLIC_IMS_TEST_HOOKS === "1"` — a literal comparison, so
 * Next.js inlines the flag and dead-code-eliminates both functions' bodies
 * out of any build that does not set it. `playwright.config.ts`'s
 * `webServer` sets it for the `next build` its e2e run boots; nothing else
 * in this repo does, and it is not in `.env.example` (D-052: no key or flag
 * meant for a real deployment goes there).
 */
import type { BillingOutcome, BillingStore } from "@/store/billing";

const HOOKS_ENABLED = process.env.NEXT_PUBLIC_IMS_TEST_HOOKS === "1";

/**
 * Read straight off `window` rather than a module variable: Playwright's
 * `page.goto` is a full navigation (a fresh module graph), so a plain
 * closure variable set by `setNow()` would not survive it. A test sets this
 * once with `page.addInitScript()` (runs before every later navigation in
 * that page) and it holds across the whole spec; `setNow()` below is the
 * same-document convenience for a test that never navigates away.
 */
declare global {
  interface Window {
    __IMS_TEST_NOW__?: string;
    __imsBillingTestHooks?: BillingTestHooks;
  }
}

/** The trial clock's `now`, if a test has overridden it; null otherwise. Off-build: always null. */
export function getTestNow(): Date | null {
  if (!HOOKS_ENABLED) return null;
  if (typeof window === "undefined" || !window.__IMS_TEST_NOW__) return null;
  const d = new Date(window.__IMS_TEST_NOW__);
  return Number.isNaN(d.getTime()) ? null : d;
}

export interface BillingTestHooks {
  /** Sets the trial clock's `now` (ISO string) for the current document; or clears it. */
  setNow(iso?: string): void;
  /** Applies a synthetic subscription event, as the webhook route would. */
  applyEvent(input: {
    firmId: string;
    razorpaySubId: string;
    status: SubscriptionStatus;
    eventAt?: string;
  }): Promise<BillingOutcome>;
}

/** Off-build (the flag unset): a no-op, and `window.__imsBillingTestHooks` is never set. */
export function installBillingTestHooks(store: BillingStore): void {
  if (!HOOKS_ENABLED) return;
  if (typeof window === "undefined") return;
  window.__imsBillingTestHooks = {
    setNow(iso) {
      if (iso) window.__IMS_TEST_NOW__ = iso;
      else window.__IMS_TEST_NOW__ = undefined;
    },
    applyEvent({ firmId, razorpaySubId, status, eventAt }) {
      const event: SubscriptionEvent = {
        eventId: `test:${firmId}:${razorpaySubId}:${status}:${Date.now()}`,
        name: `test.${status}`,
        firmId,
        razorpaySubId,
        status,
        eventAt: eventAt ?? new Date().toISOString(),
        currentPeriodEnd: null,
      };
      return store.applySubscriptionEvent({
        eventId: event.eventId,
        payloadHash: event.eventId,
        event,
      });
    },
  };
}
