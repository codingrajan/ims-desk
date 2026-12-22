// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Error monitoring, hardened (05-security-privacy.md §3 and §8, D-034;
 * S18 packet point 1). Sentry sits INSIDE the raw-file control: a crash in
 * the register/portal parser must not carry the CA's rows off the device.
 *
 * - DSN: `NEXT_PUBLIC_SENTRY_DSN` (the only variable Next.js inlines into the
 *   browser bundle, so the parser worker's errors are covered — role-6 7d),
 *   falling back to `SENTRY_DSN` on the server. Both absent → `initSentry` is
 *   a no-op and never loads the SDK (D-052: no keys exist in this repo, so
 *   every build is the no-op). A DSN is public by design; it is not a secret.
 * - One guarded init (role-6 7c): `initSentry` initialises the SDK at most
 *   once per runtime, and `sentry.test.ts` fails if any file other than this
 *   one imports `@sentry/*` or calls `Sentry.init(` — so an SDK-generated
 *   `sentry.*.config.ts` cannot start a second, unstripped client.
 * - `sendDefaultPii: false`; Session Replay off (sample rates 0 and any
 *   integration named `Replay` filtered out of the defaults).
 * - `beforeSend` = `stripEvent`: an allowlist, not a denylist. It keeps the
 *   error type, a redacted message and the stack frames' file/function/line,
 *   and drops request bodies/headers/cookies/query, breadcrumbs, `extra`,
 *   `user`, `tags`, frame locals and source context. Quoted values, GSTINs,
 *   emails and digit runs inside messages are replaced with `[redacted]`,
 *   because the parser's own errors quote the offending cell
 *   (`invalid amount: '…'` in `src/engine/normalize.ts`). Residual, stated:
 *   an UNQUOTED name interpolated into a message is not detectable as row
 *   data, so engine/worker errors must keep quoting raw values.
 * - `request.url` keeps origin + path only, and the path goes through the
 *   same redaction plus a UUID pattern (role-6 7b): a client id, a period or
 *   a GSTIN in a page path does not leave the device.
 * - `beforeBreadcrumb` returns null: no breadcrumb is ever recorded.
 *
 * NOT ACTIVATED: the Sentry SDK is not a dependency of this app yet
 * (package.json is outside S18's touch list, and a build session adds no
 * dependency for a key that does not exist). `initSentry` takes the SDK at
 * the seam (`load`), so the call site is `initSentry({ load: () => import("@sentry/nextjs") })`
 * once keys row N and the package arrive. The options object below is what
 * the SDK would receive; its shape follows Sentry's documented `init`
 * options, and is tested here, not against a live project.
 */

export interface SentryStackFrame {
  filename?: string;
  function?: string;
  lineno?: number;
  colno?: number;
  in_app?: boolean;
  module?: string;
  vars?: Record<string, unknown>;
  pre_context?: string[];
  context_line?: string;
  post_context?: string[];
  [k: string]: unknown;
}

export interface SentryException {
  type?: string;
  value?: string;
  stacktrace?: { frames?: SentryStackFrame[] };
  mechanism?: { type?: string; handled?: boolean; data?: Record<string, unknown> };
}

export interface SentryEvent {
  event_id?: string;
  timestamp?: number;
  level?: string;
  platform?: string;
  environment?: string;
  release?: string;
  message?: string | { message?: string; formatted?: string; params?: unknown[] };
  logentry?: { message?: string; params?: unknown[] };
  exception?: { values?: SentryException[] };
  request?: {
    url?: string;
    method?: string;
    data?: unknown;
    query_string?: unknown;
    cookies?: unknown;
    headers?: Record<string, string>;
    env?: unknown;
  };
  breadcrumbs?: unknown[];
  extra?: Record<string, unknown>;
  contexts?: Record<string, unknown>;
  user?: unknown;
  tags?: Record<string, unknown>;
  fingerprint?: string[];
  [k: string]: unknown;
}

export interface SentryIntegration {
  name: string;
}

export interface SentryInitOptions {
  dsn: string;
  sendDefaultPii: false;
  replaysSessionSampleRate: 0;
  replaysOnErrorSampleRate: 0;
  /** Default tracing off: no transaction payloads either. */
  tracesSampleRate: 0;
  integrations: (defaults: SentryIntegration[]) => SentryIntegration[];
  beforeSend: (event: SentryEvent) => SentryEvent | null;
  beforeBreadcrumb: () => null;
}

export interface SentryLike {
  init(options: SentryInitOptions): unknown;
}

const REDACTED = "[redacted]";

/**
 * Row-shaped content inside a free-text message. Order matters: quoted
 * spans first (they may contain any of the rest), then GSTINs (15 chars,
 * state code + PAN + entity + Z + check), emails, and any run of 4+ digits
 * (amounts, invoice numbers, phone numbers, dates without separators).
 */
const ROW_SHAPED: RegExp[] = [
  /'[^']*'/g,
  /"[^"]*"/g,
  /`[^`]*`/g,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/gi,
  /[^\s@]+@[^\s@]+\.[^\s@]+/g,
  /\d[\d,.]{3,}\d|\d{4,}/g,
];

export function redactText(text: string): string {
  let out = text;
  for (const re of ROW_SHAPED) out = out.replace(re, REDACTED);
  return out;
}

function stripFrame(f: SentryStackFrame): SentryStackFrame {
  const kept: SentryStackFrame = {};
  if (typeof f.filename === "string") kept.filename = f.filename.split("?")[0];
  if (typeof f.function === "string") kept.function = f.function;
  if (typeof f.module === "string") kept.module = f.module;
  if (typeof f.lineno === "number") kept.lineno = f.lineno;
  if (typeof f.colno === "number") kept.colno = f.colno;
  if (typeof f.in_app === "boolean") kept.in_app = f.in_app;
  return kept;
}

function messageText(m: SentryEvent["message"]): string | undefined {
  if (typeof m === "string") return m;
  // Formatted strings would already contain the params; use the template.
  return m?.message;
}

/**
 * `beforeSend`: rebuild the event from an allowlist. Anything not copied
 * here does not leave the device, whatever a future SDK version attaches.
 */
export function stripEvent(event: SentryEvent): SentryEvent {
  const out: SentryEvent = {};
  for (const k of [
    "event_id",
    "timestamp",
    "level",
    "platform",
    "environment",
    "release",
  ] as const) {
    const v = event[k];
    if (typeof v === "string" || typeof v === "number") (out as Record<string, unknown>)[k] = v;
  }
  if (Array.isArray(event.fingerprint)) out.fingerprint = event.fingerprint.map(redactText);

  const msg = messageText(event.message) ?? event.logentry?.message;
  if (typeof msg === "string") out.message = redactText(msg);

  const values = event.exception?.values;
  if (Array.isArray(values)) {
    out.exception = {
      values: values.map((x) => {
        const e: SentryException = {};
        if (typeof x.type === "string") e.type = x.type;
        if (typeof x.value === "string") e.value = redactText(x.value);
        const frames = x.stacktrace?.frames;
        if (Array.isArray(frames)) e.stacktrace = { frames: frames.map(stripFrame) };
        if (x.mechanism) {
          e.mechanism = {};
          if (typeof x.mechanism.type === "string") e.mechanism.type = x.mechanism.type;
          if (typeof x.mechanism.handled === "boolean") e.mechanism.handled = x.mechanism.handled;
        }
        return e;
      }),
    };
  }

  if (event.request) {
    // Path only, redacted: no body, no query string, no headers, no cookies.
    const url =
      typeof event.request.url === "string"
        ? redactText(event.request.url.split(/[?#]/)[0] ?? "")
        : undefined;
    out.request = {};
    if (url) out.request.url = url;
    if (typeof event.request.method === "string") out.request.method = event.request.method;
  }

  out.breadcrumbs = [];
  return out;
}

export function sentryOptions(dsn: string): SentryInitOptions {
  return {
    dsn,
    sendDefaultPii: false,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    tracesSampleRate: 0,
    integrations: (defaults) => defaults.filter((i) => !/replay/i.test(i.name)),
    beforeSend: (event) => stripEvent(event),
    beforeBreadcrumb: () => null,
  };
}

export type SentryInitResult =
  | { status: "not_configured" }
  | { status: "initialised" }
  | { status: "already_initialised" };

let initialised = false;

/** Test seam only: forget that this runtime initialised the SDK. */
export function resetSentryGuardForTests(): void {
  initialised = false;
}

/**
 * Initialise Sentry iff a DSN is set, at most once per runtime. With none the
 * SDK is never loaded, so a no-key build carries no monitoring code path at
 * all. `process.env.NEXT_PUBLIC_SENTRY_DSN` is written out literally so
 * Next.js inlines it into the browser bundle.
 */
export async function initSentry(deps: {
  load: () => SentryLike | Promise<SentryLike>;
  env?: Record<string, string | undefined>;
}): Promise<SentryInitResult> {
  const env = deps.env ?? {
    NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
    SENTRY_DSN: process.env.SENTRY_DSN,
  };
  const dsn = env.NEXT_PUBLIC_SENTRY_DSN?.trim() || env.SENTRY_DSN?.trim();
  if (!dsn) return { status: "not_configured" };
  if (initialised) return { status: "already_initialised" };
  initialised = true;
  const sdk = await deps.load();
  sdk.init(sentryOptions(dsn));
  return { status: "initialised" };
}
