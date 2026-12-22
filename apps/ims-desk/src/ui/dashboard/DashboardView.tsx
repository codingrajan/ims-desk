// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { formatDayMonth, formatHeaderStamp } from "@/engine/clock";
import type { ClockResult } from "@/engine/clock";
import { formatInr } from "@/engine/trace";
import { DEMO_FIRM_NAME } from "@/ui/data/clients";
/**
 * Dashboard (F6, design/ims-desk/mockups/01-dashboard.html): client tiles,
 * the 31px clock (two-date truth, QRMP-aware), risk sort. Server-rendered —
 * no interactivity here beyond plain links, so no "use client".
 */
import Link from "next/link";
import type { DashboardClientRow, DashboardViewModel } from "./buildDashboard";
import { minibarSegments } from "./minibar";

const STATUS_LABEL: Record<
  DashboardClientRow["state"]["status"],
  { label: string; chip: string; icon: string }
> = {
  not_started: { label: "Not started", chip: "chip-notstarted", icon: "○" },
  in_progress: { label: "In progress", chip: "chip-inprogress", icon: "◠" },
  exported: { label: "Exported", chip: "chip-exported", icon: "▣" },
  done: { label: "Done", chip: "chip-done", icon: "✓" },
};

function StageName({ clock }: { clock: ClockResult }) {
  if (clock.stage === "locked") {
    return (
      <span>
        {clock.gen2bDate} generated &middot; locked &mdash; Recompute 2B to change actions
      </span>
    );
  }
  const labels: Record<string, string> = {
    info: "Info",
    caution: "Caution",
    danger: "Danger",
  };
  return (
    <span>
      {labels[clock.stage]} &middot; T&minus;{clock.daysToGen2b}
    </span>
  );
}

function ClockBanner({ clock }: { clock: ClockResult }) {
  return (
    <output className={`clock stage-${clock.stage}`} aria-live="polite">
      <div className="figure">
        <span className="num">{clock.daysToGen2b}</span>
        <span className="unit">days</span>
      </div>
      <div className="vr" aria-hidden="true" />
      <div className="truth">
        <span className="l1">
          GSTR-2B generates <b>{formatDayMonth(clock.gen2bDate)}</b> &mdash; unactioned invoices are
          deemed accepted
        </span>
        <span className="l2">
          Actions after that need <b>Recompute 2B</b>. Hard wall: GSTR-3B &mdash;{" "}
          <b>{formatDayMonth(clock.dueDate)}</b>.
        </span>
      </div>
      <div className="stagename">
        <StageName clock={clock} />
      </div>
    </output>
  );
}

function ClientRow({ row }: { row: DashboardClientRow }) {
  const { client, state, clock, qrmp } = row;
  const status = STATUS_LABEL[state.status];
  const href =
    state.status === "not_started" ? `/clients/${client.id}/import` : `/clients/${client.id}/chase`;

  return (
    <Link className="client-row" href={href} data-testid={`client-row-${client.id}`}>
      <div>
        <span className="client-name">{client.name}</span>
        {qrmp && (
          <span className="client-tags">
            <span className="tag-qrmp">QRMP &middot; quarterly</span>
          </span>
        )}
        <span className="client-gstin mono">{client.gstin}</span>
      </div>
      <div className="minibar-wrap">
        {state.bucketCounts ? (
          <>
            <div
              className="minibar"
              role="img"
              aria-label={`${state.bucketCounts.matched} matched, ${state.bucketCounts.mismatched} mismatched, ${state.bucketCounts.notFiled} not filed`}
            >
              {minibarSegments(state.bucketCounts).map((seg) => (
                <span
                  key={seg.cls}
                  className={seg.cls}
                  style={{ flexGrow: seg.count, flexBasis: 0 }}
                />
              ))}
            </div>
            <span className="minibar-legend">
              <b className="k-m">{state.bucketCounts.matched}</b>{" "}
              <span className="k-m">matched</span> &middot;{" "}
              <b className="k-x">{state.bucketCounts.mismatched}</b>{" "}
              <span className="k-x">mismatched</span> &middot;{" "}
              <b className="k-n">{state.bucketCounts.notFiled}</b>{" "}
              <span className="k-n">not filed</span>
            </span>
          </>
        ) : (
          <span className="waiting">waiting for files &mdash; no register, no IMS JSON</span>
        )}
        {qrmp && clock.quarterLabel && (
          <span className="minibar-legend" style={{ color: "var(--blue-700)" }}>
            quarter {clock.quarterLabel} &middot; 2B generates{" "}
            <b>{formatDayMonth(clock.gen2bDate)}</b> &middot; 3B/IFF due{" "}
            <b>{formatDayMonth(clock.dueDate)}</b>
          </span>
        )}
      </div>
      <div className={state.itcUnactioned ? "itc" : "itc zero"}>
        <span className="itc-figure">&#8377;{formatInr(state.itcUnactioned ?? 0)}</span>
        <span className="itc-sub">
          {state.status === "not_started" ? "no import yet this period" : "ITC unactioned"}
        </span>
      </div>
      <div>
        <span className={`chip ${status.chip}`}>
          <span className="ico" aria-hidden="true">
            {status.icon}
          </span>
          {status.label}
        </span>
      </div>
      <div className="row-arrow" aria-hidden="true">
        &rsaquo;
      </div>
    </Link>
  );
}

export function DashboardView({ vm }: { vm: DashboardViewModel }) {
  const anchor = vm.monthly[0] ?? vm.qrmp[0];

  return (
    <div className="shell">
      <nav className="nav">
        <div className="brand">
          {DEMO_FIRM_NAME}
          <span>Chartered Accountants</span>
        </div>
        <ul>
          <li>
            <a href="/dashboard" className="active">
              Dashboard
            </a>
          </li>
          <li>
            <a href="/clients">Clients</a>
          </li>
          <li>
            <a href="/settings/members">Settings</a>
          </li>
          <li>
            <a href="/billing">Billing</a>
          </li>
        </ul>
      </nav>
      <div className="main">
        <header className="topbar">
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <h1>Dashboard</h1>
            <span className="period-switch">
              Period <b>{vm.periodLabel}</b>
              <span className="caret" aria-hidden="true">
                &#9662;
              </span>
            </span>
          </div>
          <div className="topbar-right">
            <time>{formatHeaderStamp(new Date())}</time>
          </div>
        </header>

        {anchor && <ClockBanner clock={anchor.clock} />}

        <div className="summary-strip">
          <span>
            <strong>{vm.totals.clientCount}</strong> clients
          </span>
          <span className="sep" aria-hidden="true">
            &middot;
          </span>
          <span className="flag-amber">
            <strong>{vm.totals.needAttention}</strong> need attention
          </span>
          <span className="sep" aria-hidden="true">
            &middot;
          </span>
          <span>
            <span className="big">&#8377;{formatInr(vm.totals.itcUnactionedActual)}</span> ITC
            unactioned <strong>(actuals only)</strong>
          </span>
        </div>

        <div className="content">
          <div className="list-head">
            <span>Client</span>
            <span>Buckets &mdash; matched / mismatched / not filed</span>
            <span className="num">ITC unactioned</span>
            <span>Status</span>
            <span />
          </div>

          <div className="section-label">
            Inside this window &mdash; monthly clients{" "}
            <span>&middot; not started ranks above in progress</span>
          </div>
          {vm.monthly.map((row) => (
            <ClientRow key={row.client.id} row={row} />
          ))}

          {vm.qrmp.length > 0 && (
            <>
              <div className="section-label">
                Outside this window &mdash; quarterly (QRMP){" "}
                <span>&middot; monthly IMS actions, quarterly 3B</span>
              </div>
              {vm.qrmp.map((row) => (
                <ClientRow key={row.client.id} row={row} />
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
