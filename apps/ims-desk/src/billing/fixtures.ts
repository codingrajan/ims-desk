// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * SYNTHETIC Razorpay webhook payloads — hand-written from the shapes in
 * Razorpay's public Subscriptions webhook documentation, NOT recorded from a
 * live account (D-052: keys row 4 is blank, nothing is activated). Every id,
 * timestamp and note below is invented. When a sandbox account exists, the
 * first real delivery of each event replaces its builder here and this header
 * changes to say so (docs/ims-desk/evidence/m2/billing.md).
 *
 * Shape: `{ entity: "event", account_id, event, contains, payload:
 * { subscription: { entity } [, payment: { entity }] }, created_at }`.
 * Razorpay puts the unique event id in the `X-Razorpay-Event-Id` header, not
 * the body; the builders return both.
 */

export const SYNTHETIC = true;

export const FIRM_ID = "11111111-1111-4111-8111-111111111111";
export const SUB_ID = "sub_SYNTHETIC00001";
export const PLAN_ID = "plan_SYNTHETIC00001";

/** 2026-10-12T10:00:00Z — inside the October IMS window the trial is anchored to (D-037). */
export const T0 = 1_791_799_200;

export type SyntheticEvent =
  | "subscription.authenticated"
  | "subscription.activated"
  | "subscription.charged"
  | "subscription.pending"
  | "subscription.halted"
  | "subscription.cancelled"
  | "subscription.completed"
  | "subscription.paused";

const STATUS_OF: Record<SyntheticEvent, string> = {
  "subscription.authenticated": "authenticated",
  "subscription.activated": "active",
  "subscription.charged": "active",
  "subscription.pending": "pending",
  "subscription.halted": "halted",
  "subscription.cancelled": "cancelled",
  "subscription.completed": "completed",
  "subscription.paused": "paused",
};

export interface SyntheticDelivery {
  eventId: string;
  body: string;
}

export function syntheticEvent(
  event: SyntheticEvent,
  opts: { eventId: string; at: number; firmId?: string | null; subId?: string },
): SyntheticDelivery {
  const subId = opts.subId ?? SUB_ID;
  const notes = opts.firmId === null ? {} : { firm_id: opts.firmId ?? FIRM_ID };
  const subscription = {
    id: subId,
    entity: "subscription",
    plan_id: PLAN_ID,
    customer_id: "cust_SYNTHETIC00001",
    status: STATUS_OF[event],
    current_start: opts.at,
    current_end: opts.at + 30 * 86_400,
    ended_at:
      event === "subscription.cancelled" || event === "subscription.completed" ? opts.at : null,
    quantity: 1,
    notes,
    charge_at: opts.at + 30 * 86_400,
    start_at: opts.at,
    end_at: opts.at + 120 * 30 * 86_400,
    auth_attempts: 0,
    total_count: 120,
    paid_count: event === "subscription.charged" ? 1 : 0,
    customer_notify: true,
    created_at: T0 - 60,
    expire_by: null,
    short_url: "https://rzp.io/i/SYNTHETIC",
    has_scheduled_changes: false,
    change_scheduled_at: null,
    source: "api",
    payment_method: "upi",
    offer_id: null,
    remaining_count: 119,
  };
  const payload: Record<string, unknown> = { subscription: { entity: subscription } };
  const contains = ["subscription"];
  if (event === "subscription.charged") {
    contains.push("payment");
    payload.payment = {
      entity: {
        id: "pay_SYNTHETIC00001",
        entity: "payment",
        amount: 99_900,
        currency: "INR",
        status: "captured",
        method: "upi",
        created_at: opts.at,
      },
    };
  }
  const body = JSON.stringify({
    entity: "event",
    account_id: "acc_SYNTHETIC00001",
    event,
    contains,
    payload,
    created_at: opts.at,
  });
  return { eventId: opts.eventId, body };
}
