// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The billing seam (S15): the webhook route writes subscription events
 * through `BillingStore` and nothing else.
 *
 * - `LocalBillingStore` — over the same KV floor as `LocalStore` (a Map in
 *   tests). Runs `reduceSubscription`; tested.
 * - `SupabaseBillingStore` — one call to 0004's `apply_subscription_event`
 *   under the service role (05 §6: the webhook route only). Compiles against
 *   the generated types; UNTESTED LIVE until keys rows 1 and 4. The SQL side
 *   is proven by supabase/tests/billing.test.sql.
 *
 * Kept out of `Store` (types.ts): the browser never writes billing state
 * (05 §2: `subscriptions` is select-only for `authenticated`).
 */
import {
  type ReduceOutcome,
  type StoredStatus,
  type SubscriptionEvent,
  type SubscriptionRecord,
  reduceSubscription,
} from "@/billing/razorpay";
import type { Database } from "@/db/types";
import type { KV } from "./kv";

export type BillingOutcome = ReduceOutcome | "replay" | "ignored";

export interface BillingEventInput {
  /** `X-Razorpay-Event-Id`, or `body:<payloadHash>` when the header is absent. */
  eventId: string;
  /** sha256 hex of the raw body. */
  payloadHash: string;
  /** null: a verified event outside the modelled set — recorded, no state change. */
  event: SubscriptionEvent | null;
}

export interface BillingStore {
  /** Atomic: the event is recorded iff this resolves; a throw records nothing (Razorpay retries). */
  applySubscriptionEvent(input: BillingEventInput): Promise<BillingOutcome>;
  getSubscription(firmId: string): Promise<SubscriptionRecord | null>;
}

// ---------------------------------------------------------------------------
// Local
// ---------------------------------------------------------------------------

const eventKey = (id: string) => `bill:event:${id}`;
const hashKey = (h: string) => `bill:hash:${h}`;
const subKey = (firmId: string) => `bill:sub:${firmId}`;
const subIdKey = (razorpaySubId: string) => `bill:subid:${razorpaySubId}`;

export class LocalBillingStore implements BillingStore {
  #queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly kv: KV) {}

  /** Serialise, as the row lock in `apply_subscription_event` does. */
  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(fn, fn);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  getSubscription(firmId: string): Promise<SubscriptionRecord | null> {
    return this.kv.get<SubscriptionRecord>(subKey(firmId)).then((r) => r ?? null);
  }

  applySubscriptionEvent(input: BillingEventInput): Promise<BillingOutcome> {
    return this.#serial(async () => {
      const { eventId, payloadHash, event } = input;
      if (
        (await this.kv.get(eventKey(eventId))) !== undefined ||
        (await this.kv.get(hashKey(payloadHash))) !== undefined
      ) {
        return "replay";
      }
      const record: Array<readonly [string, unknown]> = [
        [eventKey(eventId), { payloadHash, receivedAt: new Date().toISOString() }],
        [hashKey(payloadHash), eventId],
      ];
      if (!event) {
        await this.kv.setMany(record);
        return "ignored";
      }

      const firmId =
        event.firmId ?? (await this.kv.get<string>(subIdKey(event.razorpaySubId))) ?? null;
      const current = firmId ? await this.getSubscription(firmId) : null;
      const { outcome, next } = reduceSubscription(current, { ...event, firmId });
      if (outcome === "applied" && next) {
        record.push([subKey(next.firmId), next]);
        if (next.razorpaySubId) record.push([subIdKey(next.razorpaySubId), next.firmId]);
      }
      await this.kv.setMany(record);
      return outcome;
    });
  }
}

// ---------------------------------------------------------------------------
// Supabase (service role)
// ---------------------------------------------------------------------------

type Functions = Database["public"]["Functions"];
type SubscriptionRow = Database["public"]["Tables"]["subscriptions"]["Row"];

interface PostgrestError {
  code: string;
  message: string;
}

/**
 * 0004's argument names (from the generated types), with the nulls the SQL
 * accepts: the generator types every argument non-null, but an unmodelled
 * event passes null state fields and an event may lack a firm note or period
 * end — as `ApplyActionArgs` does for `reason` in supabase.ts.
 */
export type ApplySubscriptionEventArgs = {
  [K in keyof Functions["apply_subscription_event"]["Args"]]: K extends "evt_id" | "evt_hash"
    ? string
    : string | null;
};

export interface BillingSupabaseLike {
  rpc(
    fn: "apply_subscription_event",
    args: ApplySubscriptionEventArgs,
  ): PromiseLike<{ data: string | null; error: PostgrestError | null }>;
  from(table: "subscriptions"): {
    select(columns: string): {
      eq(
        column: string,
        value: string,
      ): {
        maybeSingle(): PromiseLike<{ data: SubscriptionRow | null; error: PostgrestError | null }>;
      };
    };
  };
}

const OUTCOMES: ReadonlySet<string> = new Set<BillingOutcome>([
  "applied",
  "stale",
  "terminal",
  "other_subscription",
  "unknown_firm",
  "replay",
  "ignored",
]);

export class SupabaseBillingStore implements BillingStore {
  constructor(private readonly client: BillingSupabaseLike) {}

  async applySubscriptionEvent(input: BillingEventInput): Promise<BillingOutcome> {
    const e = input.event;
    const { data, error } = await this.client.rpc("apply_subscription_event", {
      evt_id: input.eventId,
      evt_hash: input.payloadHash,
      evt_firm: e?.firmId ?? null,
      evt_sub_id: e?.razorpaySubId ?? null,
      evt_status: e?.status ?? null,
      evt_at: e?.eventAt ?? null,
      evt_period_end: e?.currentPeriodEnd ?? null,
    });
    if (error) throw new Error(`apply_subscription_event ${error.code}: ${error.message}`);
    if (!data || !OUTCOMES.has(data))
      throw new Error(`apply_subscription_event: unexpected result ${data}`);
    return data as BillingOutcome;
  }

  async getSubscription(firmId: string): Promise<SubscriptionRecord | null> {
    const { data, error } = await this.client
      .from("subscriptions")
      .select("firm_id, razorpay_sub_id, status, current_period_end, last_event_at")
      .eq("firm_id", firmId)
      .maybeSingle();
    if (error) throw new Error(`subscriptions ${error.code}: ${error.message}`);
    if (!data) return null;
    return {
      firmId: data.firm_id,
      razorpaySubId: data.razorpay_sub_id,
      status: data.status as StoredStatus,
      currentPeriodEnd: data.current_period_end,
      lastEventAt: data.last_event_at,
    };
  }
}
