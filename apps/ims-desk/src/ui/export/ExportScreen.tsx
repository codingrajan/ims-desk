// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Export screen (S11, 02-ux S6, design/ims-desk/mockups/05-export.html): the
 * action counts about to export, the offline-tool JSON download with its
 * content hash and export history, the post-export checklist, and the
 * GSTR-3B Table 4 tie-out. Everything is read through the `Store`; the file
 * is built by `buildExportFromStore` (the same function the golden test
 * hashes). The schema is UNVERIFIED (D-050) and says so on screen and in
 * the file. Deliberately not gated by the trial: export stays available.
 */
"use client";

import { type ClockResult, computeClock } from "@/engine/clock";
import { SCHEMA_STATUS, SCHEMA_STATUS_TEXT, exportContentHash } from "@/engine/serialize";
import { type DiffKey, type Tieout, computeTieout } from "@/engine/tieout";
import { formatInr } from "@/engine/trace";
import type { DocType } from "@/engine/types";
import type { DocState } from "@/kernel/machine";
import type { Worklist } from "@/store/documents";
import { LocalStore } from "@/store/local";
import type { ExportRecord } from "@/store/types";
import { useSession } from "@/ui/account/useSession";
import type { Client } from "@/ui/data/clients";
import { kernelKv } from "@/ui/data/kv-instance";
import { localStoreFor } from "@/ui/data/store-instance";
import { useWorklist } from "@/ui/data/use-worklist";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "../AppShell";
import { b1SourceLabel, buildExportFromStore } from "./model";
import "./export.css";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function monthLabel(taxPeriod: string, offset = 0): string {
  const [y, m] = taxPeriod.split("-").map(Number);
  const idx = m - 1 + offset;
  return `${MONTHS[((idx % 12) + 12) % 12]} ${y + Math.floor(idx / 12)}`;
}

function dayMonth(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Kolkata",
  });
}

const rupees = (n: number) => `₹${formatInr(Math.abs(n))}`;
const signed = (n: number) => (n < 0 ? `−${rupees(n)}` : rupees(n));
const shortHash = (h: string) => `${h.slice(0, 8)}…${h.slice(-4)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const DOC_ROWS: Array<{ label: string; types: DocType[]; gate?: string }> = [
  { label: "B2B invoice", types: ["b2b_invoice"] },
  { label: "Debit note", types: ["debit_note"] },
  {
    label: "Credit note",
    types: ["credit_note"],
    gate: "pending is allowed but limited to one tax period (Oct-2025 IMS enhancement); the grid states the limit on the row",
  },
  { label: "ISD invoice / ISD credit note", types: ["isd_invoice", "isd_credit_note"] },
  {
    label: "ECO document",
    types: ["eco_document"],
    gate: "pending limited to one tax period, as for credit notes",
  },
];

interface Loaded {
  worklist: Worklist;
  file: Awaited<ReturnType<typeof buildExportFromStore>>["file"];
  states: Array<DocState | null>;
  hash: string;
  history: ExportRecord[];
  rule37a: number | null;
}

export function ExportScreen({
  client,
  periodId,
  periodLabel,
}: {
  client: Client;
  periodId: string;
  periodLabel: string;
}) {
  const session = useSession();
  const worklist = useWorklist(client.id, periodId);
  // The signed-in member is the export's actor; primitives only, so the
  // store (and the load effect keyed on it) is stable across renders.
  const member = session.loading ? null : (session.session?.member ?? null);
  const actorId = member?.userId ?? null;
  const actorName = member ? (member.name ?? member.email ?? member.userId) : null;
  const actorEmail = member?.email ?? null;
  const store = useMemo(() => {
    if (!actorId || !actorName) return localStoreFor(client.id);
    return new LocalStore(kernelKv(), {
      tenantId: client.id,
      actor: { kind: "authenticated", id: actorId, name: actorName, email: actorEmail },
    });
  }, [client.id, actorId, actorName, actorEmail]);
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gen, setGen] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: gen re-reads history after a recorded export
  useEffect(() => {
    if (!worklist) return;
    let cancelled = false;
    (async () => {
      const { file, states } = await buildExportFromStore({
        worklist,
        getDocument: (id) => store.getDocument(id),
        gstin: client.gstin ?? "",
        taxPeriod: periodId,
      });
      const [hash, history, rule37a] = await Promise.all([
        exportContentHash(file.json),
        store.listExports(client.id, periodId),
        store.getTieoutInput(client.id, periodId),
      ]);
      if (!cancelled) setData({ worklist, file, states, hash, history, rule37a });
    })();
    return () => {
      cancelled = true;
    };
  }, [worklist, store, client.id, client.gstin, periodId, gen]);

  const download = useCallback(async () => {
    if (!data || data.file.counts.total === 0) return;
    const blob = new Blob([data.file.json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = data.file.fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    const { accept, reject, pend, total } = data.file.counts;
    const r = await store.recordExport({
      clientId: client.id,
      periodId,
      kind: "offline_json",
      actionCounts: { accept, reject, pend, total },
      contentHash: data.hash,
    });
    setError(r.ok ? null : r.message);
    setGen((g) => g + 1);
  }, [data, store, client.id, periodId]);

  const saveRule37a = useCallback(
    async (raw: string) => {
      const cleaned = raw.replace(/[,\s₹]/g, "");
      const amount = cleaned === "" ? null : Number(cleaned);
      if (amount !== null && !Number.isFinite(amount)) {
        setError("Enter the rule-37A reversal as a number, e.g. 22,800.");
        return;
      }
      const r = await store.setTieoutInput(client.id, periodId, amount);
      setError(r.ok ? null : r.message);
      setGen((g) => g + 1);
    },
    [store, client.id, periodId],
  );

  const clock = useMemo(
    () =>
      computeClock(
        {
          taxPeriod: periodId,
          qrmp: client.qrmp,
          stateCode: client.stateCode ?? client.gstin?.slice(0, 2) ?? "07",
        },
        new Date(),
      ),
    [periodId, client],
  );

  return (
    <AppShell
      clientId={client.id}
      clientName={client.name}
      clientGstin={client.gstin ?? ""}
      periodLabel={periodLabel}
      activeStep="export"
      client={client}
    >
      <div className="content export-screen" data-testid="export-screen">
        <h1 className="section-title">Export &mdash; {periodLabel}</h1>
        {!data ? (
          <p className="section-sub">Loading&hellip;</p>
        ) : (
          <Body
            data={data}
            client={client}
            periodId={periodId}
            clock={clock}
            error={error}
            onDownload={download}
            onRule37a={saveRule37a}
          />
        )}
      </div>
    </AppShell>
  );
}

function Body({
  data,
  client,
  periodId,
  clock,
  error,
  onDownload,
  onRule37a,
}: {
  data: Loaded;
  client: Client;
  periodId: string;
  clock: ClockResult;
  error: string | null;
  onDownload: () => void;
  onRule37a: (raw: string) => void;
}) {
  const { file, hash, history } = data;
  const { counts, omitted } = file;
  const imsDocs = counts.total + omitted.open;
  const tieout = useMemo(
    () =>
      computeTieout({
        reconciliation: data.worklist.reconciliation,
        imsStates: data.states,
        rule37a: data.rule37a,
      }),
    [data],
  );
  const latest = history[0] ?? null;
  const unchanged = latest !== null && latest.contentHash === hash;
  const kb = Math.max(1, Math.round(new TextEncoder().encode(file.json).length / 1024));
  const empty = counts.total === 0;

  return (
    <>
      <p className="section-sub">
        {plural(imsDocs, "IMS document")}
        {omitted.open === 0 ? ", all decided" : `, ${omitted.open} undecided`}. The file below is
        what the GSTN IMS Offline Tool uploads.
      </p>
      {error && (
        <div className="alert alert-danger" role="alert" data-testid="export-error">
          <div className="a-body">{error}</div>
        </div>
      )}

      <div className="cols">
        <div>
          <section className="panel" data-testid="export-counts">
            <div className="panel-head">
              <span>Actions about to export</span>
              <span className="cnt">
                {monthLabel(periodId)} &middot; {plural(counts.total, "document")} &middot;{" "}
                {omitted.open} undecided
              </span>
            </div>
            <div className="totalrow">
              <div className="t acc">
                <span className="k">Accept</span>
                <span className="v" data-testid="count-accept">
                  {counts.accept}
                </span>
              </div>
              <div className="t rej">
                <span className="k">Reject</span>
                <span className="v" data-testid="count-reject">
                  {counts.reject}
                </span>
              </div>
              <div className="t pnd">
                <span className="k">Pend</span>
                <span className="v" data-testid="count-pend">
                  {counts.pend}
                </span>
              </div>
              <div className="t all">
                <span className="k">Total</span>
                <span className="v" data-testid="count-total">
                  {counts.total}
                </span>
              </div>
            </div>
            <table className="counts">
              <thead>
                <tr>
                  <th>Document type</th>
                  <th>Accept</th>
                  <th>Reject</th>
                  <th>Pend</th>
                  <th>Total</th>
                </tr>
              </thead>
              <tbody>
                {DOC_ROWS.map((row) => {
                  const t = row.types.reduce(
                    (s, ty) => ({
                      accept: s.accept + counts.byDocType[ty].accept,
                      reject: s.reject + counts.byDocType[ty].reject,
                      pend: s.pend + counts.byDocType[ty].pend,
                    }),
                    { accept: 0, reject: 0, pend: 0 },
                  );
                  const total = t.accept + t.reject + t.pend;
                  const cell = (n: number) => <td className={n === 0 ? "z" : undefined}>{n}</td>;
                  return (
                    <tr key={row.label}>
                      <td>
                        {row.label}
                        {row.gate && <span className="gate">{row.gate}</span>}
                      </td>
                      {cell(t.accept)}
                      {cell(t.reject)}
                      {cell(t.pend)}
                      {cell(total)}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td>{counts.accept}</td>
                  <td>{counts.reject}</td>
                  <td>{counts.pend}</td>
                  <td>{counts.total}</td>
                </tr>
              </tfoot>
            </table>
            {omitted.deemed > 0 && (
              <p className="deemed-note" data-testid="deemed-note">
                <b>{plural(omitted.deemed, "document is", "documents are")} not in this file.</b>{" "}
                Deemed accepted by GSTN when the GSTR-2B generated, so the action is no longer yours
                to send &mdash; logged against actor <b>system:deemed</b>.
              </p>
            )}
            {omitted.open > 0 && (
              <p className="deemed-note" data-testid="undecided-note">
                <b>
                  {plural(omitted.open, "undecided document is", "undecided documents are")} not in
                  this file.
                </b>{" "}
                With no action, GSTN deems them accepted when the GSTR-2B generates on{" "}
                {dayMonth(clock.gen2bDate)}.
              </p>
            )}
          </section>

          {empty ? (
            <div className="stateblock" data-testid="export-empty">
              <h3>No actions to export yet</h3>
              <p>
                {plural(imsDocs, "document")} matched, 0 decided. The offline tool rejects an empty
                action file, so there is nothing worth downloading.
              </p>
              <button className="btn-primary" type="button" disabled aria-describedby="why-empty">
                Download offline-tool JSON
              </button>
              <p style={{ marginTop: 12 }} id="why-empty">
                <a href={`/clients/${client.id}/worklist`}>Decide the worklist first</a> &mdash;
                bulk-accept the matched rows and the file is one click away.
              </p>
            </div>
          ) : (
            <section className="panel">
              <div className="panel-head">
                <span>Offline-tool JSON</span>
              </div>
              <div className="panel-body">
                <div className="dl">
                  <button
                    type="button"
                    className="btn-primary"
                    data-testid="download-json"
                    onClick={onDownload}
                  >
                    {unchanged ? "Download again — identical file" : "Download offline-tool JSON"}
                  </button>
                  <div className="filemeta">
                    <span className="fname" data-testid="export-filename">
                      {file.fileName}
                    </span>
                    {plural(counts.total, "action")} &middot; {kb} KB &middot; schema{" "}
                    <b>{SCHEMA_STATUS}</b>
                  </div>
                </div>
                <p className="hashline">
                  <span className="k">Content hash</span>
                  <span data-testid="export-hash">sha256:{hash}</span>
                </p>
                {unchanged && (
                  <p className="hist-empty" data-testid="unchanged-note">
                    Unchanged since your last export &mdash; same content hash. Downloading again
                    gives you the identical file.
                  </p>
                )}
                <p className="synthetic" data-testid="schema-status">
                  <b>{SCHEMA_STATUS_TEXT}.</b> The file follows the IMS JSON shapes of the synthetic
                  fixtures, the documented best guess, and stays labelled until a round-trip against
                  the real GSTN macro tool is recorded (PRD F5, top build risk).
                </p>
              </div>
            </section>
          )}

          <section className="panel">
            <div className="panel-head">
              <span>Export history</span>
              <span className="cnt">
                re-export is allowed; identical state produces an identical file
              </span>
            </div>
            {history.length === 0 ? (
              <p className="hist-empty">No export recorded for {monthLabel(periodId)} yet.</p>
            ) : (
              <table className="hist" data-testid="export-history">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Actions</th>
                    <th>Content hash</th>
                    <th>State</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((e, i) => {
                    const older = history[i + 1];
                    return (
                      <tr key={e.id} data-testid="export-history-row">
                        <td>
                          {when(e.createdAt)}
                          <br />
                          <span className="who">{e.actorEmail ?? e.actorName}</span>
                        </td>
                        <td>
                          {e.actionCounts.total}
                          <br />
                          <span className="who">
                            {e.actionCounts.accept} / {e.actionCounts.reject} /{" "}
                            {e.actionCounts.pend}
                          </span>
                        </td>
                        <td className="h">{shortHash(e.contentHash)}</td>
                        <td>
                          {!older ? (
                            <span className="unchanged">First export of this state</span>
                          ) : older.contentHash === e.contentHash ? (
                            <span className="unchanged">
                              Unchanged since last export &mdash; same hash, re-downloaded
                            </span>
                          ) : (
                            <span className="newer">Changed since the previous export</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>
        </div>

        <div>
          <Checklist
            fileName={file.fileName}
            counts={counts}
            clock={clock}
            onChase={data.worklist.summary.onChase}
            clientId={client.id}
          />
          <TieoutPanel
            tieout={tieout}
            periodId={periodId}
            rule37a={data.rule37a}
            onRule37a={onRule37a}
          />
        </div>
      </div>
    </>
  );
}

function Checklist({
  fileName,
  counts,
  clock,
  onChase,
  clientId,
}: {
  fileName: string;
  counts: { accept: number; reject: number; pend: number };
  clock: ClockResult;
  onChase: number;
  clientId: string;
}) {
  return (
    <section className="panel">
      <div className="panel-head">
        <span>After you download &mdash; on the portal</span>
      </div>
      <ol className="checklist">
        <li>
          Open the <b>GSTN IMS Offline Tool</b> (Excel macro) and enable macros.
          <span className="why">Downloaded once from the portal.</span>
        </li>
        <li>
          Load <b>{fileName}</b> into the offline tool, per the offline tool&rsquo;s documented
          import flow &mdash; not yet verified.
          <span className="why">
            Until the round-trip through the real GSTN macro is recorded, this step describes the
            documented flow and not a mechanism we have run.
          </span>
        </li>
        <li>
          On the portal: <b>Returns &rarr; Invoice Management System &rarr; Upload</b>, then confirm
          the counts read back as{" "}
          <b>
            {counts.accept} accepted &middot; {counts.reject} rejected &middot; {counts.pend}{" "}
            pending
          </b>
          .
        </li>
        <li className="key">
          Run <b>Recompute GSTR-2B</b> on the portal &mdash; Returns &rarr; GSTR-2B &rarr;
          Recompute.
          <span className="why">
            Mandatory for any action taken after 2B generates on {dayMonth(clock.gen2bDate)},
            harmless before it. Without this the 2B still shows the pre-action figures and Table 4
            will not tie.
          </span>
        </li>
        <li>
          Check the recomputed 2B against the tie-out on this page, then file{" "}
          <b>GSTR-3B by {dayMonth(clock.dueDate)}</b>.
          <span className="why">The 3B due date is the real wall, not the 14th.</span>
        </li>
        <li>
          Chase the {plural(onChase, "document")} still on the chase list &mdash; anything the
          supplier files before you file 3B can still be recomputed in.
          <span className="why">
            <a href={`/clients/${clientId}/chase`}>Open the chase list</a>
          </span>
        </li>
      </ol>
    </section>
  );
}

const DIFF_LABEL: Record<DiffKey, (n: number, periodId: string) => string> = {
  not_filed: (n) => `Supplier not filed — ${plural(n, "invoice")}`,
  rejected: (n) => `Rejected in IMS — ${plural(n, "document")}`,
  pended: (n, p) => `Pended, carried into ${monthLabel(p, 1)} — ${plural(n, "document")}`,
  saved_not_filed: (n) => `Saved in IMS, not filed by the supplier — ${plural(n, "document")}`,
  itc_not_available: (n) => `Not available as ITC in the portal file — ${plural(n, "document")}`,
  value_differences: (n) => `Value differences — ${plural(n, "document")}`,
  in_2b_not_in_books: (n, p) =>
    `In the portal file but not in the ${MONTHS[Number(p.slice(5, 7)) - 1]} register — ${plural(n, "document")}`,
};

function TieoutPanel({
  tieout: t,
  periodId,
  rule37a,
  onRule37a,
}: {
  tieout: Tieout;
  periodId: string;
  rule37a: number | null;
  onRule37a: (raw: string) => void;
}) {
  const [draft, setDraft] = useState(rule37a === null ? "" : formatInr(rule37a));
  useEffect(() => setDraft(rule37a === null ? "" : formatInr(rule37a)), [rule37a]);
  const lines = t.diffLines.filter((l) => l.count > 0);
  const diffSum = lines.reduce((s, l) => s + l.amount, 0);

  return (
    <section className="panel" data-testid="tieout">
      <div className="panel-head">
        <span>GSTR-3B Table 4 tie-out</span>
        <span className="cnt">{monthLabel(periodId)} &middot; a display, not a filing</span>
      </div>
      <table className="tieout">
        <tbody>
          <tr className="grp">
            <td colSpan={2}>4A &mdash; ITC available</td>
          </tr>
          <tr className={t.a1.count === 0 ? "head nil" : "head"}>
            <td>
              <span className="ref">4A(1)</span>Import of goods &mdash; IGST paid on{" "}
              {plural(t.a1.count, "bill")} of entry
              <span className="src">
                from the portal file &middot; the IMPG / IMPGSEZ rows excluded before matching
              </span>
            </td>
            <td className="amt" data-testid="tieout-4a1">
              {rupees(t.a1.amount)}
            </td>
          </tr>
          <tr className="head nil">
            <td>
              <span className="ref">4A(2)</span>Import of services
              <span className="src">no file this product reads carries it &mdash; nil</span>
            </td>
            <td className="amt">{rupees(0)}</td>
          </tr>
          <tr className={t.a3.count === 0 ? "head nil" : "head"}>
            <td>
              <span className="ref">4A(3)</span>Inward supplies liable to reverse charge &mdash;{" "}
              {plural(t.a3.count, "row")}
              <span className="src">
                from the register &middot; the RCM rows excluded before matching
              </span>
            </td>
            <td className="amt" data-testid="tieout-4a3">
              {rupees(t.a3.amount)}
            </td>
          </tr>
          <tr className={t.a4.count === 0 ? "head nil" : "head"}>
            <td>
              <span className="ref">4A(4)</span>ITC from ISD &mdash;{" "}
              {plural(t.a4.count, "ISD document")}
              <span className="src">
                from the portal file &middot; the ISD credits excluded before matching
              </span>
            </td>
            <td className="amt">{signed(t.a4.amount)}</td>
          </tr>
          <tr className="head">
            <td>
              <span className="ref">4A(5)</span>All other ITC &mdash; as per GSTR-2B, after your IMS
              actions
              <span className="src">
                {plural(t.a5.count, "document")} &middot; rejected and pended are out of this figure
                {t.undecided > 0 ? ` · ${t.undecided} undecided counted as deemed accepted` : ""}
              </span>
            </td>
            <td className="amt" data-testid="tieout-4a5">
              {signed(t.a5.amount)}
            </td>
          </tr>

          <tr className="deriv">
            <td>How 4A(5) reconciles to the register</td>
            <td className="amt" />
          </tr>
          <tr className="deriv">
            <td>
              ITC as per books &mdash; the {monthLabel(periodId)} register rows, before the 4B
              reversals
            </td>
            <td className="amt">{signed(t.books.amount)}</td>
          </tr>
          <tr className="deriv">
            <td>Difference &mdash; books less 4A(5)</td>
            <td className="amt" data-testid="tieout-difference">
              {signed(t.difference)}
            </td>
          </tr>
          {lines.map((l, i) => (
            <tr key={l.key} className={i === lines.length - 1 ? "sub last" : "sub"}>
              <td>{DIFF_LABEL[l.key](l.count, periodId)}</td>
              <td className={l.amount < 0 ? "amt neg" : "amt"}>{signed(l.amount)}</td>
            </tr>
          ))}

          <tr className="subtotal">
            <td>
              <span className="ref">4A</span>Total ITC available
            </td>
            <td className="amt" data-testid="tieout-4a">
              {signed(t.aTotal)}
            </td>
          </tr>

          <tr className="grp">
            <td colSpan={2}>4B &mdash; ITC reversed</td>
          </tr>
          <tr className={t.b1.count === 0 ? "head nil" : "head"}>
            <td>
              <span className="ref">4B(1)</span>Ineligible u/s 17(5) &mdash; blocked credits
              <span className="src" data-testid="tieout-4b1-source">
                source: {b1SourceLabel(t)} &middot; {plural(t.b1.count, "row")}
              </span>
            </td>
            <td className="amt neg">−{rupees(t.b1.amount)}</td>
          </tr>
          <tr className="head entered">
            <td>
              <span className="ref">4B(2)</span>
              <label htmlFor="r37a">
                Reversals &mdash; rule 37A / s.16(2)(c): supplier filed GSTR-1 but not GSTR-3B
              </label>
              <span className="src">
                rule 37A turns on the <em>supplier&rsquo;s</em> 3B, which is not a field in the 2B
                or the IMS JSON &mdash; so you enter it
                {t.b2.entered ? "" : " · not entered yet, counted as ₹0"}
              </span>
            </td>
            <td className="amt">
              <span className="entryfield">
                −₹
                <input
                  id="r37a"
                  className="ca-input"
                  type="text"
                  inputMode="numeric"
                  value={draft}
                  data-testid="rule37a-input"
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => onRule37a(draft)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") onRule37a(draft);
                  }}
                />
              </span>
              <span className="ca-tag">CA-entered</span>
            </td>
          </tr>

          <tr className="net">
            <td>
              <span className="ref">4C</span>Net ITC available for {monthLabel(periodId)}
              <span className="src">
                4A total less 4B &mdash; the figure you type into the portal
              </span>
            </td>
            <td className="amt" data-testid="tieout-4c">
              {signed(t.c)}
            </td>
          </tr>
        </tbody>
      </table>
      <p className="tieout-note">
        Every figure here is computed from data already held &mdash; <b>except 4B(2)</b>, which you
        type in and which is labelled as such on the row. The 4A ladder sums to {signed(t.aTotal)}{" "}
        and the difference lines sum to {signed(diffSum)}, reconciling 4A(5) to the register
        exactly. Nothing is filed from here.
      </p>
    </section>
  );
}
