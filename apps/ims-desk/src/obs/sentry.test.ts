// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * 05 §8 row "Browser Sentry exfiltrating parsed register rows" and §9's
 * Sentry box: a synthetic parser crash, captured the way the SDK shapes an
 * event (every field that could carry a row filled with row data), leaves
 * `beforeSend` with message + stack and none of the row. No network: the SDK
 * is a fake at the `load` seam, and fetch throws.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type SentryEvent,
  type SentryInitOptions,
  initSentry,
  redactText,
  resetSentryGuardForTests,
  sentryOptions,
  stripEvent,
} from "./sentry";

beforeEach(() => {
  resetSentryGuardForTests();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("network call in a test");
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

/** One purchase-register row, SYNTHETIC (valid-shaped GSTIN, not a real taxpayer). */
const ROW = {
  supplier_gstin: "27AABCU9603R1ZM",
  supplier_name: "Shree Ganesh Traders",
  invoice_no: "SGT/2025/00417",
  invoice_date: "14-08-2025",
  taxable: "1,18,000.50x",
  contact: "accounts@shreeganesh.example",
};
const ROW_VALUES = Object.values(ROW);

/** The parser's own message shape (`src/engine/normalize.ts`: invalid amount: '<raw>'). */
function parseRegisterRow(row: typeof ROW): never {
  throw new Error(
    `invalid amount: '${row.taxable}' for invoice ${row.invoice_no} from ${row.supplier_gstin}`,
  );
}

function crash(): Error {
  try {
    parseRegisterRow(ROW);
  } catch (e) {
    return e as Error;
  }
  throw new Error("unreachable");
}

/** What a Sentry browser SDK would hand `beforeSend` for that crash, with every leaky field populated. */
function sdkShapedEvent(err: Error): SentryEvent {
  return {
    event_id: "0f0e0d0c0b0a09080706050403020100",
    timestamp: 1_758_500_000,
    level: "error",
    platform: "javascript",
    environment: "production",
    message: { message: "parse failed for %s", params: [ROW.supplier_name] },
    exception: {
      values: [
        {
          type: err.name,
          value: err.message,
          stacktrace: {
            frames: [
              {
                filename:
                  "https://app.example/_next/static/chunks/worker.js?row=SGT%2F2025%2F00417",
                function: "parseRegisterRow",
                lineno: 12,
                colno: 9,
                in_app: true,
                vars: { row: ROW },
                pre_context: [`const row = ${JSON.stringify(ROW)};`],
                context_line: `parse(${JSON.stringify(ROW)})`,
                post_context: [ROW.supplier_name],
              },
            ],
          },
          mechanism: { type: "onerror", handled: false, data: { row: ROW } },
        },
      ],
    },
    request: {
      url: `https://app.example/clients/c1/import?gstin=${ROW.supplier_gstin}`,
      method: "POST",
      data: Object.values(ROW).join(","),
      query_string: `gstin=${ROW.supplier_gstin}`,
      cookies: { "sb-access-token": "eyJ-SYNTHETIC" },
      headers: { referer: `https://app.example/?q=${ROW.supplier_name}` },
    },
    breadcrumbs: [
      { category: "console", message: `row ${JSON.stringify(ROW)}` },
      { category: "xhr", data: { body: ROW } },
    ],
    extra: { row: ROW, rows: [ROW, ROW] },
    contexts: { parser: { lastRow: ROW } },
    user: { email: ROW.contact, ip_address: "203.0.113.9" },
    tags: { supplier: ROW.supplier_name },
    fingerprint: [ROW.supplier_gstin],
  };
}

describe("stripEvent (beforeSend)", () => {
  it("a synthetic parser crash reports message + stack and carries no row data", () => {
    const stripped = stripEvent(sdkShapedEvent(crash()));
    const wire = JSON.stringify(stripped);

    for (const v of ROW_VALUES) expect(wire).not.toContain(v);
    // Fragments too: the invoice number's digit run and the GSTIN's PAN part.
    for (const frag of ["00417", "AABCU9603R", "118000", "1,18,000", "shreeganesh", "Ganesh"]) {
      expect(wire).not.toContain(frag);
    }
    expect(wire).not.toContain("eyJ-SYNTHETIC");
    expect(wire).not.toContain("203.0.113.9");

    // What remains is useful: type, the message's shape, and the stack.
    const ex = stripped.exception?.values?.[0];
    expect(ex?.type).toBe("Error");
    expect(ex?.value).toBe(
      "invalid amount: [redacted] for invoice SGT/[redacted]/[redacted] from [redacted]",
    );
    expect(ex?.stacktrace?.frames?.[0]).toEqual({
      filename: "https://app.example/_next/static/chunks/worker.js",
      function: "parseRegisterRow",
      lineno: 12,
      colno: 9,
      in_app: true,
    });
    expect(ex?.mechanism).toEqual({ type: "onerror", handled: false });
    expect(stripped.message).toBe("parse failed for %s");
    expect(stripped.request).toEqual({
      url: "https://app.example/clients/c1/import",
      method: "POST",
    });
    expect(stripped.breadcrumbs).toEqual([]);
    for (const gone of ["extra", "contexts", "user", "tags"])
      expect(stripped).not.toHaveProperty(gone);
  });

  it("a minimal event passes through with nothing added", () => {
    const stripped = stripEvent({
      exception: { values: [{ type: "TypeError", value: "x is undefined" }] },
    });
    expect(stripped).toEqual({
      exception: { values: [{ type: "TypeError", value: "x is undefined" }] },
      breadcrumbs: [],
    });
  });
});

describe("redactText", () => {
  it("replaces quoted spans, GSTINs, emails and digit runs; leaves prose", () => {
    expect(redactText(`date "31/02/2025" is not DD-MM-YYYY`)).toBe(
      "date [redacted] is not DD-MM-YYYY",
    );
    expect(redactText("gstin 29ABCDE1234F1Z5 bad")).toBe("gstin [redacted] bad");
    expect(redactText("mail a.b@c.example now")).toBe("mail [redacted] now");
    expect(redactText("amount 12,345.00 row 7")).toBe("amount [redacted] row 7");
    expect(redactText("portal record b2b[3].inv[0]: no rt")).toBe(
      "portal record b2b[3].inv[0]: no rt",
    );
  });
});

describe("request.url (role-6 7b)", () => {
  it("the path is redacted too: UUIDs, GSTINs, periods and digit runs; query and hash dropped", () => {
    const stripped = stripEvent({
      request: {
        url: "https://app.example/clients/3f2b8c1e-9a4d-4e7f-b6a2-0c5d8e1f2a3b/periods/2026-08/suppliers/27AABCU9603R1ZM?gstin=27AABCU9603R1ZM#row-00417",
        method: "GET",
      },
    });
    const url = stripped.request?.url ?? "";
    expect(url).toBe(
      "https://app.example/clients/[redacted]/periods/[redacted]-08/suppliers/[redacted]",
    );
    for (const frag of ["3f2b8c1e", "0c5d8e1f2a3b", "2026", "AABCU9603R", "00417", "gstin="]) {
      expect(url).not.toContain(frag);
    }
  });
});

describe("sentryOptions", () => {
  it("sendDefaultPii false, Replay off (rates 0, integration filtered), breadcrumbs dropped", () => {
    const o = sentryOptions("https://public@o0.ingest.example/1");
    expect(o.sendDefaultPii).toBe(false);
    expect(o.replaysSessionSampleRate).toBe(0);
    expect(o.replaysOnErrorSampleRate).toBe(0);
    expect(o.tracesSampleRate).toBe(0);
    expect(
      o.integrations([{ name: "Replay" }, { name: "BrowserTracing" }, { name: "Dedupe" }]),
    ).toEqual([{ name: "BrowserTracing" }, { name: "Dedupe" }]);
    expect(o.beforeBreadcrumb()).toBeNull();
    const e = o.beforeSend(sdkShapedEvent(crash()));
    for (const v of ROW_VALUES) expect(JSON.stringify(e)).not.toContain(v);
  });
});

describe("initSentry", () => {
  it("NEXT_PUBLIC_SENTRY_DSN is the client DSN; it wins over SENTRY_DSN (role-6 7d)", async () => {
    const init = vi.fn<(o: SentryInitOptions) => void>();
    await initSentry({
      load: () => ({ init }),
      env: {
        NEXT_PUBLIC_SENTRY_DSN: "https://pub@o0.ingest.example/2",
        SENTRY_DSN: "https://srv@o0.ingest.example/1",
      },
    });
    expect(init.mock.calls[0]?.[0]?.dsn).toBe("https://pub@o0.ingest.example/2");
  });

  it("the source reads process.env.NEXT_PUBLIC_SENTRY_DSN literally (Next inlines only that form)", () => {
    const src = readFileSync(path.join(__dirname, "sentry.ts"), "utf8");
    expect(src).toContain("process.env.NEXT_PUBLIC_SENTRY_DSN");
  });

  it("a second init in the same runtime is refused: one guarded init (role-6 7c)", async () => {
    const init = vi.fn<(o: SentryInitOptions) => void>();
    const load = vi.fn(() => ({ init }));
    const env = { NEXT_PUBLIC_SENTRY_DSN: "https://pub@o0.ingest.example/2" };
    expect(await initSentry({ load, env })).toEqual({ status: "initialised" });
    expect(await initSentry({ load, env })).toEqual({ status: "already_initialised" });
    expect(init).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("no DSN at all: no-op, the SDK is never loaded", async () => {
    const load = vi.fn();
    expect(await initSentry({ load, env: {} })).toEqual({ status: "not_configured" });
    expect(await initSentry({ load, env: { SENTRY_DSN: "  " } })).toEqual({
      status: "not_configured",
    });
    expect(load).not.toHaveBeenCalled();
  });

  it("SENTRY_DSN set: init is called once with the hardened options; no network", async () => {
    const init = vi.fn<(o: SentryInitOptions) => void>();
    const res = await initSentry({
      load: () => ({ init }),
      env: { SENTRY_DSN: "https://k@o0.ingest.example/1" },
    });
    expect(res).toEqual({ status: "initialised" });
    expect(init).toHaveBeenCalledTimes(1);
    const opts = init.mock.calls[0]?.[0];
    expect(opts?.dsn).toBe("https://k@o0.ingest.example/1");
    expect(opts?.sendDefaultPii).toBe(false);
    expect(opts?.replaysSessionSampleRate).toBe(0);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

/**
 * Role-6 7c: the hardening cannot be bypassed at activation. Walks the app
 * (source, config, instrumentation; not node_modules/.next) and fails on any
 * file other than `src/obs/sentry.ts` that imports `@sentry/*`, wraps the
 * Next config with Sentry, or calls the SDK's init. The patterns are built
 * from pieces so this file does not match itself.
 */
describe("one Sentry entry point (role-6 7c)", () => {
  const APP = path.resolve(__dirname, "../..");
  const SKIP = new Set(["node_modules", ".next", "test-results", "playwright-report", "coverage"]);
  const SCOPE = "@" + "sentry/";
  const PATTERNS = [
    new RegExp(`from\\s+["']${SCOPE}`),
    new RegExp(`(import|require)\\(\\s*["']${SCOPE}`),
    new RegExp(`\\bSentry\\.${"init"}\\s*\\(`),
    new RegExp(`with${"Sentry"}Config`),
  ];
  const ALLOWED = [path.join("src", "obs", "sentry.ts")];

  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      if (SKIP.has(name)) return [];
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) return walk(full);
      return /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(name) ? [full] : [];
    });
  }

  it("no file but src/obs/sentry.ts imports the SDK or initialises it", () => {
    const offenders = walk(APP)
      .filter((f) => !ALLOWED.includes(path.relative(APP, f)))
      .filter((f) => {
        const text = readFileSync(f, "utf8");
        return PATTERNS.some((re) => re.test(text));
      })
      .map((f) => path.relative(APP, f));
    expect(offenders).toEqual([]);
  });
});
