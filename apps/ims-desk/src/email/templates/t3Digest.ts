// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * T-3 digest (01-prd.md F3, 02-ux.md §5: "T-3 days: banner + digest… No
 * panic-red until T-2") and 06-ops-runbook.md §2's "one email per firm, not
 * per client (all a firm's clients in one send)". Pure string builder — no
 * Resend/fetch here (`resend.ts` owns the send, `route.ts` owns the cron
 * wiring) — so the risk selection is exercised with a fake clock, no network.
 *
 * "At risk" (controller ruling): `clock.stage` is `"caution"` OR `"danger"`,
 * and the client is not yet exported — a client already past T-3 is more at
 * risk, not less, so danger clients keep appearing every day until exported.
 * `"locked"` and already-exported clients are excluded: locked means the
 * window is over (nothing left to chase into this 2B), and an exported
 * client has nothing this digest can still change.
 */
import type { ClockResult } from "@/engine/clock";

export interface T3DigestClient {
  name: string;
  gstin: string;
  clock: ClockResult;
  /** True once the client's dashboard status is "exported" or "done" (reconciliation.ts). */
  exported: boolean;
}

export interface T3DigestInput {
  firmName: string;
  periodLabel: string;
  clients: T3DigestClient[];
}

export interface DigestEmail {
  subject: string;
  text: string;
}

/** Clients this digest is for — exported so the cron route can decide "send at all". */
export function clientsAtRisk(clients: T3DigestClient[]): T3DigestClient[] {
  return clients.filter(
    (c) => !c.exported && (c.clock.stage === "caution" || c.clock.stage === "danger"),
  );
}

/** `null` when nobody is at risk today — the cron route sends nothing, logs why. */
export function buildT3Digest(input: T3DigestInput): DigestEmail | null {
  const atRisk = clientsAtRisk(input.clients);
  if (atRisk.length === 0) return null;

  const subject = `[IMS Desk] ${atRisk.length} client${atRisk.length === 1 ? "" : "s"} at risk before GSTR-2B generation (${input.periodLabel})`;

  const lines = atRisk.map(
    (c) =>
      `- ${c.name} (${c.gstin}) — ${c.clock.stage === "danger" ? "DANGER" : "T-3"}: GSTR-2B generates ${c.clock.gen2bDate}, GSTR-3B/IFF due ${c.clock.dueDate}`,
  );

  const text = [
    `Namaste ${input.firmName},`,
    "",
    `${input.periodLabel} — the following client${atRisk.length === 1 ? " is" : "s are"} at risk and not yet exported:`,
    "",
    ...lines,
    "",
    "Open the dashboard to review and action before the window closes.",
    "",
    "— IMS Desk",
  ].join("\n");

  return { subject, text };
}
