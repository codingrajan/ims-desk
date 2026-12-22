// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * `sendEmail` — the one seam that ever calls Resend (D-052: behind env,
 * never activated, no network in any test). `RESEND_API_KEY` absent is a
 * typed `NotConfigured` result, not a thrown error: it logs the would-send
 * count and returns, so cron routes can run end to end on a keyless host
 * (keys row 3, D-043's Resend-sandbox park).
 */
import type { SendCounter } from "./sendCounter";

export interface EmailMessage {
  to: string[];
  subject: string;
  text: string;
}

export type SendEmailResult =
  | { ok: true }
  | { ok: false; code: "not_configured"; message: string }
  | { ok: false; code: "cap_reached"; message: string }
  | { ok: false; code: "send_failed"; message: string };

const RESEND_FROM = "IMS Desk <notify@ims-desk.invalid>";
const RESEND_URL = "https://api.resend.com/emails";

export interface SendEmailDeps {
  now: Date;
  counter: SendCounter;
  /** Injectable so tests can stub a throwing `fetch` without touching the network. */
  fetchImpl?: typeof fetch;
  apiKey?: string;
}

export async function sendEmail(
  message: EmailMessage,
  deps: SendEmailDeps,
): Promise<SendEmailResult> {
  const apiKey = deps.apiKey ?? process.env.RESEND_API_KEY;

  if (!apiKey) {
    // Would-send count only — never invented as a real send (D-052 §"never activated").
    console.info(
      `[email] RESEND_API_KEY not set — would send 1 email to ${message.to.length} recipient(s): "${message.subject}"`,
    );
    return { ok: false, code: "not_configured", message: "RESEND_API_KEY is not set" };
  }

  const gate = await deps.counter.increment(deps.now);
  if (!gate.ok) {
    const msg = `daily send cap (${gate.count}) reached — refusing send`;
    console.warn(`[email] ${msg}: "${message.subject}"`);
    return { ok: false, code: "cap_reached", message: msg };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(RESEND_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: RESEND_FROM,
        to: message.to,
        subject: message.subject,
        text: message.text,
      }),
    });
    if (!res.ok) {
      return { ok: false, code: "send_failed", message: `Resend responded ${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      code: "send_failed",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
