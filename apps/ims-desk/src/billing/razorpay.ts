// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Razorpay subscriptions (S15; 04 §5, 05 §6/§8/§9). Built behind env and
 * NEVER activated in this repo (D-052, keys row 4): every test drives this
 * module with synthetic payloads and a fetch stub that throws.
 *
 * - `verifyWebhookSignature`: HMAC-SHA256 of the raw body under
 *   RAZORPAY_WEBHOOK_SECRET, hex, compared in constant time.
 * - `createSubscription`: POST /v1/subscriptions with basic auth; a missing
 *   key is the typed `NotConfigured` state, and nothing is fetched.
 * - `parseWebhookEvent` + `reduceSubscription`: event → `subscriptions` row.
 *   The same rules run in SQL as `apply_subscription_event` (0004); the two
 *   must agree (src/store/billing.test.ts, supabase/tests/billing.test.sql).
 *
 * Idempotency is on the event id (Razorpay's `X-Razorpay-Event-Id` header)
 * and, because that header is not covered by the signature, also on the
 * payload hash: the BillingStore records both and a second sighting of either
 * is a replay.
 */

export const SUBSCRIPTION_STATUSES = [
  "created",
  "authenticated",
  "active",
  "pending",
  "halted",
  "cancelled",
  "completed",
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** `subscriptions.status` also holds 0001's default for a firm with no Razorpay subscription yet. */
export type StoredStatus = SubscriptionStatus | "trialing";

const TERMINAL: ReadonlySet<StoredStatus> = new Set(["cancelled", "completed"]);

/** The subscription webhook events this build models, and the state each moves to. */
const EVENT_STATUS: Readonly<Record<string, SubscriptionStatus>> = {
  "subscription.authenticated": "authenticated",
  "subscription.activated": "active",
  "subscription.charged": "active",
  "subscription.pending": "pending",
  "subscription.halted": "halted",
  "subscription.cancelled": "cancelled",
  "subscription.completed": "completed",
};

// ---------------------------------------------------------------------------
// Signature
// ---------------------------------------------------------------------------

const HEX64 = /^[0-9a-f]{64}$/;

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Constant-time over equal-length inputs; lengths are public (both are 32-byte MACs here). */
function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function hmacSha256(secret: string, message: string): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", key, enc.encode(message)));
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * True iff `header` is the hex HMAC-SHA256 of `rawBody` under `secret`. An
 * empty secret verifies nothing: an unconfigured deployment accepts no
 * webhook, rather than one signed with the empty key.
 */
export async function verifyWebhookSignature(
  rawBody: string,
  header: string | null | undefined,
  secret: string | null | undefined,
): Promise<boolean> {
  if (!secret) return false;
  const sig = (header ?? "").trim().toLowerCase();
  if (!HEX64.test(sig)) return false;
  const expected = await hmacSha256(secret, rawBody);
  return timingSafeEqual(expected, hexToBytes(sig));
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export const RAZORPAY_API = "https://api.razorpay.com/v1";

export interface NotConfigured {
  ok: false;
  code: "not_configured";
  missing: string[];
}

export interface ProviderError {
  ok: false;
  code: "provider_error";
  message: string;
}

export interface CreatedSubscription {
  id: string;
  status: string;
  /** Razorpay's hosted authorisation link; the checkout surface is S16's. */
  shortUrl: string | null;
}

export type CreateResult =
  | { ok: true; subscription: CreatedSubscription }
  | NotConfigured
  | ProviderError;

type Env = Record<string, string | undefined>;
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const REQUIRED_KEYS = ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_PLAN_ID"] as const;

/**
 * Creates the firm's subscription on the plan in RAZORPAY_PLAN_ID.
 * No card up front (D-037): this is called when the firm chooses to
 * subscribe, not at sign-up. The firm id rides in `notes`, which every
 * subscription webhook echoes back — that is how an event finds its firm.
 */
export async function createSubscription(
  input: { firmId: string; totalCount?: number },
  deps: { env?: Env; fetch?: FetchLike } = {},
): Promise<CreateResult> {
  const env = deps.env ?? process.env;
  const missing = REQUIRED_KEYS.filter((k) => !env[k]?.trim());
  if (missing.length > 0) return { ok: false, code: "not_configured", missing };

  const doFetch: FetchLike = deps.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const auth = btoa(`${env.RAZORPAY_KEY_ID?.trim()}:${env.RAZORPAY_KEY_SECRET?.trim()}`);
  let res: Response;
  try {
    res = await doFetch(`${RAZORPAY_API}/subscriptions`, {
      method: "POST",
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        plan_id: env.RAZORPAY_PLAN_ID?.trim(),
        // Razorpay requires a finite count; 120 monthly cycles = 10 years.
        total_count: input.totalCount ?? 120,
        customer_notify: 1,
        notes: { firm_id: input.firmId },
      }),
    });
  } catch (e) {
    return {
      ok: false,
      code: "provider_error",
      message: `Razorpay request failed: ${(e as Error).message}`,
    };
  }

  const json = (await res.json().catch(() => null)) as {
    id?: unknown;
    status?: unknown;
    short_url?: unknown;
    error?: { description?: unknown };
  } | null;
  if (!res.ok || typeof json?.id !== "string") {
    const why =
      typeof json?.error?.description === "string" ? json.error.description : "unexpected response";
    return { ok: false, code: "provider_error", message: `Razorpay ${res.status}: ${why}` };
  }
  return {
    ok: true,
    subscription: {
      id: json.id,
      status: typeof json.status === "string" ? json.status : "created",
      shortUrl: typeof json.short_url === "string" ? json.short_url : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Event → state
// ---------------------------------------------------------------------------

export interface SubscriptionEvent {
  eventId: string;
  name: string;
  /** `notes.firm_id` as written by `createSubscription`; null when absent. */
  firmId: string | null;
  razorpaySubId: string;
  status: SubscriptionStatus;
  /** The event's own `created_at` — the order key for out-of-order delivery. */
  eventAt: string;
  currentPeriodEnd: string | null;
}

export type ParseResult =
  | { ok: true; event: SubscriptionEvent | null }
  | { ok: false; message: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const unixIso = (v: unknown): string | null =>
  typeof v === "number" && Number.isFinite(v) ? new Date(v * 1000).toISOString() : null;

/**
 * A verified body → the state change it asks for. `event: null` is a
 * well-formed event outside the modelled set (e.g. `subscription.paused`):
 * recorded, no state change.
 */
export function parseWebhookEvent(rawBody: string, eventId: string): ParseResult {
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return { ok: false, message: "body is not JSON" };
  }
  if (!isObj(body) || typeof body.event !== "string")
    return { ok: false, message: "no event name" };
  const eventAt = unixIso(body.created_at);
  if (!eventAt) return { ok: false, message: "no event created_at" };

  const status = EVENT_STATUS[body.event];
  if (!status) return { ok: true, event: null };

  const payload = isObj(body.payload) ? body.payload : null;
  const sub = payload && isObj(payload.subscription) ? payload.subscription.entity : null;
  if (!isObj(sub) || typeof sub.id !== "string" || !sub.id) {
    return { ok: false, message: "no subscription entity" };
  }
  const notes = isObj(sub.notes) ? sub.notes : {};
  const firmId = typeof notes.firm_id === "string" && notes.firm_id ? notes.firm_id : null;

  return {
    ok: true,
    event: {
      eventId,
      name: body.event,
      firmId,
      razorpaySubId: sub.id,
      status,
      eventAt,
      currentPeriodEnd: unixIso(sub.current_end),
    },
  };
}

/** One firm's `subscriptions` row, as the reducer sees it. */
export interface SubscriptionRecord {
  firmId: string;
  razorpaySubId: string | null;
  status: StoredStatus;
  currentPeriodEnd: string | null;
  lastEventAt: string | null;
}

export type ReduceOutcome =
  | "applied"
  | "stale"
  | "terminal"
  | "other_subscription"
  | "unknown_firm";

/**
 * The state rules, identical to `apply_subscription_event` in 0004:
 * a different live subscription on the row wins; a cancelled/completed
 * subscription is absorbing; an event older than the last applied one is
 * dropped (ties apply, in arrival order); otherwise the row takes the event's
 * status. `current` must be the event's firm's row (or null if it has none).
 */
export function reduceSubscription(
  current: SubscriptionRecord | null,
  event: SubscriptionEvent,
): { outcome: ReduceOutcome; next: SubscriptionRecord | null } {
  const firmId = current?.firmId ?? event.firmId;
  if (!firmId) return { outcome: "unknown_firm", next: current };

  const sameSub = current?.razorpaySubId === event.razorpaySubId;
  if (current?.razorpaySubId && !sameSub && !TERMINAL.has(current.status)) {
    return { outcome: "other_subscription", next: current };
  }
  if (current && sameSub && TERMINAL.has(current.status))
    return { outcome: "terminal", next: current };
  if (
    current &&
    sameSub &&
    current.lastEventAt &&
    Date.parse(event.eventAt) < Date.parse(current.lastEventAt)
  ) {
    return { outcome: "stale", next: current };
  }
  return {
    outcome: "applied",
    next: {
      firmId,
      razorpaySubId: event.razorpaySubId,
      status: event.status,
      currentPeriodEnd:
        event.currentPeriodEnd ?? (sameSub ? (current?.currentPeriodEnd ?? null) : null),
      lastEventAt: event.eventAt,
    },
  };
}
