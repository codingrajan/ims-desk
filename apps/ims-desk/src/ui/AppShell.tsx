// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * App shell (S7 packet point 1): 192px firm-level nav, client header with
 * period switch, 01-04 step tabs. Structure and class names follow
 * design/ims-desk/mockups/03-import.html's `.shell`/`.nav`/`.topbar`/`.steps`
 * verbatim (tokens live in globals.css).
 *
 * S11b (D-057): the step tabs link to the client's real pages, and every
 * link here waits for in-flight worklist writes before it navigates
 * (`FlushLink`); `beforeunload` warns while any write is still pending.
 */
"use client";

import { computeClock, formatDayMonth } from "@/engine/clock";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";
import { DASHBOARD_NOW, rhythmFor } from "./dashboard/clientRhythm";
import { DEFAULT_PERIOD_ID, DEMO_FIRM_NAME } from "./data/clients";
import type { Client } from "./data/clients";
import {
  flushPendingWrites,
  pendingWriteCount,
  useUnloadGuardWhileSaving,
} from "./worklist/pending-writes";

export type StepKey = "import" | "worklist" | "chase" | "export";

const STEPS: Array<{ key: StepKey; num: string; label: string }> = [
  { key: "import", num: "01", label: "Import" },
  { key: "worklist", num: "02", label: "Worklist" },
  { key: "chase", num: "03", label: "Chase" },
  { key: "export", num: "04", label: "Export" },
];

export interface AppShellProps {
  clientId: string;
  clientName: string;
  clientGstin: string;
  periodLabel: string;
  /** null on a client page that is not one of the four steps (history). */
  activeStep: StepKey | null;
  /**
   * The compact ClockBanner (D-066/F-07/F-08, packet S27 item 5) renders
   * top-right of the client header when given — Import/Worklist/Chase/
   * Export pass their resolved client so it renders once, here, instead of
   * four times; History (activeStep null) omits it, per the mockups.
   */
  client?: Pick<Client, "qrmp" | "stateCode" | "gstin">;
  children: React.ReactNode;
}

/** Compact top-right badge: same stage classes as the dashboard's ClockBanner. */
function CompactClockBanner({ client }: { client: Pick<Client, "qrmp" | "stateCode" | "gstin"> }) {
  const rhythm = rhythmFor(client);
  const clock = computeClock(
    { taxPeriod: DEFAULT_PERIOD_ID, qrmp: rhythm.qrmp, stateCode: rhythm.stateCode },
    DASHBOARD_NOW,
  );
  return (
    <output className={`clock-banner stage-${clock.stage}`} aria-live="polite">
      <span className="days">{clock.daysToGen2b}d</span>
      <span className="dates">
        <span>
          GSTR-2B generates <b>{formatDayMonth(clock.gen2bDate)}</b>
        </span>
        <span>
          Recompute 2B until you file 3B <b>{formatDayMonth(clock.dueDate)}</b>
        </span>
      </span>
    </output>
  );
}

/**
 * A `Link` that, while worklist writes are in flight, holds the navigation
 * until they have all landed. With nothing pending it is a plain `Link`.
 */
function FlushLink({ href, onClick, ...rest }: ComponentProps<typeof Link> & { href: string }) {
  const router = useRouter();
  return (
    <Link
      href={href}
      {...rest}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0) return;
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        if (pendingWriteCount() === 0) return;
        e.preventDefault();
        void flushPendingWrites().then(() => router.push(href));
      }}
    />
  );
}

export function AppShell({
  clientId,
  clientName,
  clientGstin,
  periodLabel,
  activeStep,
  client,
  children,
}: AppShellProps) {
  useUnloadGuardWhileSaving();
  return (
    <div className="shell">
      <nav className="nav">
        <div className="brand">
          {DEMO_FIRM_NAME}
          <span>Chartered Accountants</span>
        </div>
        <ul>
          <li>
            <FlushLink href="/dashboard">Dashboard</FlushLink>
          </li>
          <li>
            <FlushLink href="/dashboard" className="active">
              Clients
            </FlushLink>
          </li>
          <li>
            <FlushLink href="/settings/members">Settings</FlushLink>
          </li>
          <li>
            <FlushLink href="/billing">Billing</FlushLink>
          </li>
        </ul>
      </nav>

      <div className="main">
        <header className="topbar">
          <div className="clientline">
            <span className="switcher" aria-haspopup="listbox">
              <span className="nm">{clientName}</span>
              <span className="caret" aria-hidden="true">
                &#9662;
              </span>
              <span className="sr-only">switch client</span>
            </span>
            <span className="gstin mono">{clientGstin}</span>
            <span className="period-switch" aria-haspopup="listbox">
              Period <b>{periodLabel}</b>
              <span className="caret" aria-hidden="true">
                &#9662;
              </span>
            </span>
            <FlushLink className="backlink" href="/dashboard">
              All clients
            </FlushLink>
            <FlushLink className="backlink" href={`/clients/${clientId}/history`}>
              History
            </FlushLink>
          </div>
          {client && <CompactClockBanner client={client} />}
        </header>

        <nav className="steps" aria-label="Client period steps">
          {STEPS.map((step) => (
            <FlushLink
              key={step.key}
              className={step.key === activeStep ? "step active" : "step"}
              href={`/clients/${clientId}/${step.key}`}
              aria-current={step.key === activeStep ? "step" : undefined}
            >
              <b>{step.num}</b>
              {step.label}
            </FlushLink>
          ))}
        </nav>

        {children}
      </div>
    </div>
  );
}
