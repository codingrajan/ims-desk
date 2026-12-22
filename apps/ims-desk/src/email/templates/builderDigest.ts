// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Weekly builder digest (06-ops-runbook.md §4): "signups, active firms,
 * error count (Sentry), cron-run count (expected vs actual), DB size
 * (watermark vs 400MB line), email count (vs 100/day and 3,000/mo),
 * bandwidth (vs Vercel Hobby 100GB). If the digest stops arriving, that is
 * itself the alarm."
 *
 * D-052: every integration this needs (Supabase Auth/billing for
 * signups/active firms, Sentry, DB-size measurement, Vercel bandwidth) is
 * unbuilt or unactivated in this session's touch list. Each such field is
 * "n/a — <reason>", never invented (§0/D-052). Only the two metrics this
 * session itself owns — email sends today and today's cron-run count — are
 * real numbers.
 */
export interface CronRunCounts {
  expected: number;
  actual: number;
}

export interface BuilderDigestMetrics {
  periodLabel: string;
  emailsSentToday: number;
  cronRuns: CronRunCounts;
}

export interface DigestEmail {
  subject: string;
  text: string;
}

const NA = (reason: string) => `n/a — ${reason}`;

export function buildBuilderDigest(m: BuilderDigestMetrics): DigestEmail {
  const subject = `[IMS Desk] Weekly builder digest — ${m.periodLabel}`;

  const lines = [
    `Signups: ${NA("no Supabase Auth activated yet (keys row 1, S12)")}`,
    `Active firms: ${NA("no billing/auth data source yet (S12/S15)")}`,
    `Error count (Sentry): ${NA("Sentry not integrated yet (S17)")}`,
    `Cron runs (expected vs actual): ${m.cronRuns.actual}/${m.cronRuns.expected}`,
    `DB size (watermark vs 400MB line): ${NA("DB size measurement not implemented yet (S22 backup/health)")}`,
    `Email count (vs 100/day, 3,000/mo): ${m.emailsSentToday}/100 today`,
    `Bandwidth (vs Vercel Hobby 100GB): ${NA("no bandwidth API wired yet (S22)")}`,
  ];

  const text = [
    "Namaste,",
    "",
    `Weekly ops digest — ${m.periodLabel}.`,
    "",
    ...lines.map((l) => `- ${l}`),
    "",
    "If this digest stops arriving, treat that as the incident (06-ops-runbook.md §4).",
    "",
    "— IMS Desk",
  ].join("\n");

  return { subject, text };
}
