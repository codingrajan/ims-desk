// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The two crons' actual logic, separated from `route.ts` so it runs under
 * Vitest with a fake clock and a `memoryKV()` — no Next.js request/response
 * plumbing, no network (D-052: fetch is stubbed to throw in every test that
 * doesn't configure `RESEND_API_KEY`).
 */
import { localAccounts } from "@/auth/store";
import { computeClock } from "@/engine/clock";
import type { Worklist } from "@/store/documents";
import type { KV } from "@/store/kv";
import type { Client } from "@/store/types";
import { rhythmFor } from "@/ui/dashboard/clientRhythm";
import { getClientDashboardState } from "@/ui/dashboard/reconciliation";
import { DEFAULT_PERIOD_ID, DEFAULT_PERIOD_LABEL, DEMO_FIRM_NAME } from "@/ui/data/clients";
import { actualCronRunsForDay, expectedCronRunsForDay, recordCronRun } from "./cronRuns";
import { type ListMembersFn, firmAdminRecipients } from "./firmRecipients";
import { istDateKey } from "./ist";
import { digestRecipients } from "./recipients";
import { type SendEmailResult, sendEmail } from "./resend";
import { makeSendCounter } from "./sendCounter";
import { buildBuilderDigest } from "./templates/builderDigest";
import { type T3DigestClient, buildT3Digest } from "./templates/t3Digest";

const defaultListMembers: ListMembersFn = () => localAccounts().listMembers();

/**
 * T-3 digest only — the same "read through the Store seam, say so" gap as
 * `listMembers` above (firmRecipients.ts's stated gap): `localAccounts()`
 * on the server is a fresh, empty `memoryKV()`-backed store per request
 * (D-051, `ui/data/kv-instance.ts`'s `isBrowser()` check), so this default
 * finds zero clients until a real server-side Store exists (S19b, D-059).
 */
const defaultClients = async (): Promise<ReadonlyArray<Client>> => {
  const r = await localAccounts().listClients();
  return r.ok ? r.value : [];
};

export interface DigestDeps {
  now: Date;
  kv: KV;
  fetchImpl?: typeof fetch;
  apiKey?: string;
  env?: Record<string, string | undefined>;
  /** T-3 digest only — defaults to the real local-mode Store (see firmRecipients.ts's stated gap). */
  listMembers?: ListMembersFn;
  /**
   * T-3 digest only — a client's stored worklist (S8b). Defaults to none: a server cron has no
   * local-mode data, and a client with no worklist reads as not started, so it stays listed.
   */
  getWorklist?: (clientId: string, periodId: string) => Promise<Worklist | null>;
  /**
   * T-3 digest only — the firm's clients (S19b, D-059: the Store's
   * `ClientStore`, never a compile-time fixture array). Defaults to
   * `defaultClients` above — zero clients server-side in local mode today.
   */
  clients?: () => Promise<ReadonlyArray<Client>>;
}

export interface DigestRunResult {
  skipped: boolean;
  reason?: string;
  sends: Array<{ firmName: string; result: SendEmailResult }>;
}

function idempotencyKey(job: string, now: Date): string {
  return `cron-ran:${job}:${istDateKey(now)}`;
}

/** Groups the (still single-firm-named, D-059 open item) clients and their clock state, per firm id. */
async function clockRowsByFirm(
  now: Date,
  getWorklist: NonNullable<DigestDeps["getWorklist"]>,
  clients: ReadonlyArray<Client>,
): Promise<Map<string, { firmName: string; clients: T3DigestClient[] }>> {
  const byFirm = new Map<string, { firmName: string; clients: T3DigestClient[] }>();
  for (const client of clients) {
    const rhythm = rhythmFor(client);
    const clock = computeClock(
      { taxPeriod: DEFAULT_PERIOD_ID, qrmp: rhythm.qrmp, stateCode: rhythm.stateCode },
      now,
    );
    const state = getClientDashboardState(
      client.id,
      await getWorklist(client.id, DEFAULT_PERIOD_ID),
    );
    const exported = state.status === "exported" || state.status === "done";
    const entry = byFirm.get(client.firmId) ?? { firmName: DEMO_FIRM_NAME, clients: [] };
    entry.clients.push({ name: client.name, gstin: client.gstin ?? "", clock, exported });
    byFirm.set(client.firmId, entry);
  }
  return byFirm;
}

export async function runT3DigestCron(deps: DigestDeps): Promise<DigestRunResult> {
  const idKey = idempotencyKey("digest", deps.now);
  if (await deps.kv.get<boolean>(idKey)) {
    return { skipped: true, reason: "already ran today (IST)", sends: [] };
  }
  await deps.kv.set(idKey, true);
  await recordCronRun(deps.kv, "digest", deps.now);

  const counter = makeSendCounter(deps.kv);
  const listMembers = deps.listMembers ?? defaultListMembers;
  const sends: DigestRunResult["sends"] = [];

  for (const [, { firmName, clients }] of await clockRowsByFirm(
    deps.now,
    deps.getWorklist ?? (async () => null),
    await (deps.clients ?? defaultClients)(),
  )) {
    const email = buildT3Digest({
      firmName,
      periodLabel: DEFAULT_PERIOD_LABEL,
      clients,
    });
    if (!email) continue; // nobody at risk today — nothing to send, not an error.

    const recipients = await firmAdminRecipients(listMembers);
    if (!recipients.ok) {
      console.info(
        `[email] no firm admin recipients (${recipients.reason}) — would send: "${email.subject}"`,
      );
      sends.push({
        firmName,
        result: {
          ok: false,
          code: "not_configured",
          message: recipients.reason ?? "no recipients",
        },
      });
      continue;
    }

    const result = await sendEmail(
      { to: recipients.emails, subject: email.subject, text: email.text },
      { now: deps.now, counter, fetchImpl: deps.fetchImpl, apiKey: deps.apiKey },
    );
    sends.push({ firmName, result });
  }

  return { skipped: false, sends };
}

export async function runBuilderDigestCron(deps: DigestDeps): Promise<DigestRunResult> {
  const idKey = idempotencyKey("builder-digest", deps.now);
  if (await deps.kv.get<boolean>(idKey)) {
    return { skipped: true, reason: "already ran today (IST)", sends: [] };
  }
  await deps.kv.set(idKey, true);
  await recordCronRun(deps.kv, "builder-digest", deps.now);

  const counter = makeSendCounter(deps.kv);
  const recipients = digestRecipients(deps.env);

  const email = buildBuilderDigest({
    periodLabel: `week of ${istDateKey(deps.now)}`,
    emailsSentToday: await counter.countFor(deps.now),
    cronRuns: {
      expected: expectedCronRunsForDay(deps.now),
      actual: await actualCronRunsForDay(deps.kv, deps.now),
    },
  });

  if (!recipients) {
    console.info(
      `[email] DIGEST_RECIPIENTS not set — would send builder digest: "${email.subject}"`,
    );
    return {
      skipped: false,
      sends: [
        {
          firmName: "builder",
          result: { ok: false, code: "not_configured", message: "DIGEST_RECIPIENTS is not set" },
        },
      ],
    };
  }

  const result = await sendEmail(
    { to: recipients, subject: email.subject, text: email.text },
    { now: deps.now, counter, fetchImpl: deps.fetchImpl, apiKey: deps.apiKey },
  );
  return { skipped: false, sends: [{ firmName: "builder", result }] };
}
