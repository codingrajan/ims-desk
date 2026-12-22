// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Worklist screen (S8 packet point 1): bucket tabs, filter chips, the
 * before-matching rule bar, and the two-sided books|Δ|IMS grid, windowed
 * per `use-record-window.ts` above ~200 records.
 *
 * Row actions, keyboard bindings and the deemed-locked rendering are S9's
 * (this file): accept/reject/pend call `Store.applyAction` only — the
 * kernel (`src/kernel/machine.ts`) owns every gate and reason text; this
 * screen never decides one. Per the controller's ruling, an action targets
 * the IMS-side document id; a books-only row (the supplier hasn't filed)
 * carries no IMS document and renders no action controls at all.
 */
"use client";

import { summarizeWorklist } from "@/engine/buckets";
import { formatDelta, formatInr } from "@/engine/trace";
import type { MatchResult, Reconciliation } from "@/engine/types";
import type { DocState, ImsAction } from "@/kernel/machine";
import type { WorklistDocIds } from "@/store/documents";
import { localStoreFor } from "@/ui/data/store-instance";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppShell } from "../AppShell";
import type { Client } from "../data/clients";
import { ReasonCapture } from "./ReasonCapture";
import { actionOf } from "./actions";
import {
  type FilterChip,
  type TabKey,
  booksSide,
  chipMatches,
  docTypeOf,
  imsSide,
  isSavedNotFiled,
  recordId,
  supplierOf,
  tabOf,
} from "./model";
import { installWriteQueueTestHooks, usePendingWriteCount } from "./pending-writes";
import { buildSyntheticReconciliation } from "./synthetic";
import { useRecordWindow } from "./use-record-window";
import { type Toast, useWorklistActions } from "./use-worklist-actions";
import "./worklist.css";

interface RowRecord {
  id: string;
  result: MatchResult;
  /** The IMS-side document id S9's actions target (controller ruling); null
   * for a books-only row (supplier not filed — never actionable). */
  actionDocId: string | null;
}

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "matched", label: "Matched" },
  { key: "mismatched", label: "Mismatched" },
  { key: "not_filed", label: "Supplier not filed" },
];

const CHIPS: Array<{ key: FilterChip; label: string }> = [
  { key: "in_ims_only", label: "In IMS only" },
  { key: "head_mismatch", label: "Head mismatch" },
  { key: "cross_period", label: "Cross-period arrival" },
  { key: "credit_notes", label: "Credit notes" },
  { key: "carried_from", label: "Carried from Jul" },
];

const REASON_CONSEQUENCE: Record<"reject" | "pend", string> = {
  reject:
    "Rejecting returns this document to the supplier's IMS. It re-surfaces through his GSTR-1A, and the ITC stays out of your 2B until he amends and you accept.",
  pend: "Pending keeps the document open for another look; it still counts toward the credit-note pend limit and the 2B deadline for everything else.",
};

export interface WorklistScreenProps {
  client: Client;
  periodLabel: string;
  reconciliation: Reconciliation;
  /** S8b/D-055: the IMS-side document id behind each row, parallel to
   * `reconciliation.results` — absent in synthetic mode, which has no rows a
   * real action could target. */
  docIds?: WorklistDocIds[];
  /** Test-only escape hatch (S8 packet point 3): `?synthetic=500` swaps the
   * fixture reconciliation for a generated one at this size, so the
   * Playwright timing harness can exercise the grid at 500 records without
   * needing a 500-row fixture on disk. */
  syntheticCount?: number;
  /** S11 trial gating (D-037): an expired, unsubscribed trial makes the
   * worklist read-only — every action control is disabled with this reason
   * shown. Import, history and export stay available. */
  readOnlyReason?: string | null;
  /** `?tab=` deep link (S27 item 7: the chase screen's Supplier-not-filed
   * cross-link) — the tab to open on, instead of the usual default. */
  initialTab?: TabKey;
}

function rowLabel(result: MatchResult): string {
  const side = booksSide(result) ?? imsSide(result);
  const { name } = supplierOf(result);
  return side?.invoiceNo ? `${name} · ${side.invoiceNo}` : name;
}

function stateChipFor(state: DocState | null): { cls: string; ico: string; label: string } {
  switch (state) {
    case "accepted":
      return { cls: "state-approved", ico: "✓", label: "Accepted" };
    case "rejected":
      return { cls: "state-rejected", ico: "✕", label: "Rejected" };
    case "pending":
      return { cls: "state-returned", ico: "•", label: "Pending" };
    case "deemed":
      return { cls: "state-deemed", ico: "■", label: "Deemed · locked" };
    default:
      return { cls: "state-open", ico: "○", label: "No action" };
  }
}

/** A popover request, row-scoped (one docId) or bulk (several). */
interface ReasonRequest {
  action: "reject" | "pend";
  docIds: string[];
  labels: string[];
  title: string;
}

export function WorklistScreen({
  client,
  periodLabel,
  reconciliation,
  docIds,
  syntheticCount,
  readOnlyReason = null,
  initialTab,
}: WorklistScreenProps) {
  const readOnly = readOnlyReason !== null;
  const rec = useMemo<Reconciliation>(() => {
    if (!syntheticCount) return reconciliation;
    return { results: buildSyntheticReconciliation(syntheticCount), excluded: [] };
  }, [reconciliation, syntheticCount]);

  const counts = useMemo(() => summarizeWorklist(rec), [rec]);
  const store = useMemo(() => localStoreFor(client.id), [client.id]);
  const { rows: actionRows, seed, perform, toasts, dismissToast } = useWorklistActions(store);
  const saving = usePendingWriteCount();
  useEffect(() => installWriteQueueTestHooks(), []);

  const [activeTab, setActiveTab] = useState<TabKey>(
    initialTab ?? (syntheticCount ? "mismatched" : "matched"),
  );
  const [activeChips, setActiveChips] = useState<ReadonlySet<FilterChip>>(new Set());
  const [sortDir, setSortDir] = useState<"none" | "asc" | "desc">("none");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [reasonRequest, setReasonRequest] = useState<ReasonRequest | null>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const lastClickedIndex = useRef<number | null>(null);

  const allRows = useMemo<RowRecord[]>(
    () =>
      rec.results.map((result, i) => ({
        id: recordId(result, i),
        result,
        actionDocId: docIds?.[i]?.ims ?? null,
      })),
    [rec, docIds],
  );

  // Seed each IMS document's current state once its id is known — reads only
  // (`Store.getDocument`); every state *change* still goes through
  // `perform` -> `Store.applyAction`.
  useEffect(() => {
    const ids = [...new Set(allRows.map((r) => r.actionDocId).filter((id): id is string => !!id))];
    if (ids.length === 0) return;
    let cancelled = false;
    Promise.all(ids.map((id) => store.getDocument(id))).then((docs) => {
      if (cancelled) return;
      docs.forEach((doc, i) => {
        if (doc) seed(ids[i], doc.state);
      });
    });
    return () => {
      cancelled = true;
    };
  }, [allRows, store, seed]);

  const tabRows = useMemo(
    () => allRows.filter((r) => tabOf(r.result) === activeTab),
    [allRows, activeTab],
  );

  const filteredRows = useMemo(() => {
    if (activeTab !== "mismatched" || activeChips.size === 0) return tabRows;
    return tabRows.filter((r) => [...activeChips].some((chip) => chipMatches(r.result, chip)));
  }, [tabRows, activeTab, activeChips]);

  const sortedRows = useMemo(() => {
    if (sortDir === "none") return filteredRows;
    const taxableOf = (r: RowRecord) =>
      booksSide(r.result)?.taxable ?? imsSide(r.result)?.taxable ?? 0;
    const copy = [...filteredRows];
    copy.sort((a, b) => (sortDir === "asc" ? 1 : -1) * (taxableOf(a) - taxableOf(b)));
    return copy;
  }, [filteredRows, sortDir]);

  const win = useRecordWindow(sortedRows);

  // Clear the focus ring if its row drops out of view (a tab/filter change)
  // — but never *set* one here: the first `j`/`k` press picks row 0 itself
  // (below), and a/r/p already default to row 0 when nothing is focused yet.
  useEffect(() => {
    if (focusedId && !sortedRows.some((r) => r.id === focusedId)) setFocusedId(null);
  }, [sortedRows, focusedId]);

  function toggleChip(chip: FilterChip) {
    setActiveChips((prev) => {
      const next = new Set(prev);
      if (next.has(chip)) next.delete(chip);
      else next.add(chip);
      return next;
    });
  }

  const toggleRow = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /** A plain click's own toggle is left to the checkbox's native behaviour
   * (`onChange` below) — Playwright's `.check()`/`.uncheck()` rely on that
   * native toggle actually happening. Only a shift-click is intercepted
   * here, to extend the *previous* click's intent across the range between
   * them instead of just toggling this one row. */
  function handleRowCheckboxClick(
    e: React.MouseEvent<HTMLInputElement>,
    id: string,
    index: number,
  ) {
    if (e.shiftKey && lastClickedIndex.current !== null) {
      e.preventDefault();
      const willSelect = !selected.has(id);
      setSelected((prev) => {
        const next = new Set(prev);
        const [a, b] = [lastClickedIndex.current as number, index].sort((x, y) => x - y);
        for (let i = a; i <= b; i++) {
          const rid = sortedRows[i]?.id;
          if (!rid) continue;
          if (willSelect) next.add(rid);
          else next.delete(rid);
        }
        return next;
      });
    }
    lastClickedIndex.current = index;
  }

  const selectedInTab = sortedRows.filter((r) => selected.has(r.id)).length;
  const allSelected = sortedRows.length > 0 && selectedInTab === sortedRows.length;
  if (selectAllRef.current) {
    selectAllRef.current.indeterminate = selectedInTab > 0 && !allSelected;
  }

  function toggleSelectAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const r of sortedRows) next.delete(r.id);
      } else {
        for (const r of sortedRows) next.add(r.id);
      }
      return next;
    });
  }

  const runAccept = useCallback(
    (rows: RowRecord[], bulk: boolean) => {
      if (readOnly) return;
      for (const r of rows) {
        if (!r.actionDocId) continue;
        void perform(r.actionDocId, "accept", { bulk, label: rowLabel(r.result) });
      }
    },
    [perform, readOnly],
  );

  const openReasonPopover = useCallback(
    (action: "reject" | "pend", rows: RowRecord[]) => {
      if (readOnly) return;
      const actionable = rows.filter(
        (r): r is RowRecord & { actionDocId: string } => !!r.actionDocId,
      );
      if (actionable.length === 0) return;
      const title =
        actionable.length === 1
          ? `${action === "reject" ? "Reject" : "Pend"} — ${rowLabel(actionable[0].result)}`
          : `${action === "reject" ? "Reject" : "Pend"} ${actionable.length} selected`;
      setReasonRequest({
        action,
        docIds: actionable.map((r) => r.actionDocId),
        labels: actionable.map((r) => rowLabel(r.result)),
        title,
      });
    },
    [readOnly],
  );

  async function confirmReason(reason: string) {
    if (!reasonRequest) return;
    const { action, docIds: ids, labels } = reasonRequest;
    const bulk = ids.length > 1;
    const results = await Promise.all(
      ids.map((id, i) => perform(id, action, { bulk, reason, label: labels[i] })),
    );
    // A gate refusal (e.g. the CN pend limit) keeps the popover open, showing
    // the kernel's own message, so the CA sees it before retrying or
    // cancelling — a thrown write failure already closed nothing and raised
    // its own toast, so it doesn't need the popover held open too.
    const stillGated = results.some((r) => r && !r.ok);
    if (!stillGated) setReasonRequest(null);
  }

  // Keyboard: j/k move the focus ring, a/r/p act on the focused row, x
  // toggles its selection (02-ux.md §S3's keyboard legend). Suspended while
  // a reason popover has focus so typing a reason doesn't fire shortcuts.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (reasonRequest) return;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (sortedRows.length === 0) return;
      const idx = sortedRows.findIndex((r) => r.id === focusedId);
      const current = idx >= 0 ? sortedRows[idx] : sortedRows[0];

      if (e.key === "j") {
        e.preventDefault();
        const next = idx === -1 ? 0 : Math.min(sortedRows.length - 1, idx + 1);
        setFocusedId(sortedRows[next].id);
      } else if (e.key === "k") {
        e.preventDefault();
        const prev = idx === -1 ? 0 : Math.max(0, idx - 1);
        setFocusedId(sortedRows[prev].id);
      } else if (e.key === "x") {
        e.preventDefault();
        toggleRow(current.id);
      } else if (e.key === "a" || e.key === "r" || e.key === "p") {
        if (readOnly || !current.actionDocId) return;
        const state = actionRows.get(current.actionDocId)?.state ?? null;
        if (state === "deemed") return;
        e.preventDefault();
        if (e.key === "a") {
          if (actionOf(state ?? "open") === "accept") return;
          runAccept([current], false);
        } else if (e.key === "r") {
          if (actionOf(state ?? "open") === "reject") return;
          openReasonPopover("reject", [current]);
        } else {
          if (actionOf(state ?? "open") === "pend") return;
          openReasonPopover("pend", [current]);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    sortedRows,
    focusedId,
    reasonRequest,
    actionRows,
    runAccept,
    openReasonPopover,
    toggleRow,
    readOnly,
  ]);

  const actionableTotal = useMemo(
    () => new Set(allRows.map((r) => r.actionDocId).filter(Boolean)).size,
    [allRows],
  );
  const actionedTotal = useMemo(
    () => [...actionRows.values()].filter((v) => v.state && v.state !== "open").length,
    [actionRows],
  );

  return (
    <AppShell
      clientId={client.id}
      clientName={client.name}
      clientGstin={client.gstin ?? ""}
      periodLabel={periodLabel}
      activeStep="worklist"
      client={client}
    >
      <ToastRail toasts={toasts} onDismiss={dismissToast} />

      {readOnly && (
        <div className="alert alert-danger" role="alert" data-testid="worklist-readonly">
          <span className="ico" aria-hidden="true">
            ✗
          </span>
          <div>
            <div className="a-title">Worklist is read-only</div>
            <div className="a-body">
              {readOnlyReason} Import, history and export stay available.{" "}
              <a href="/billing">Open billing</a>
            </div>
          </div>
        </div>
      )}

      <div className="tabs" role="tablist" aria-label="Match buckets">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={activeTab === t.key}
            className={activeTab === t.key ? "tab active" : "tab"}
            data-testid={`tab-${t.key}`}
            onClick={() => setActiveTab(t.key)}
          >
            {t.label} <b data-testid={`tab-${t.key}-count`}>{counts.tabs[tabCountKey(t.key)]}</b>
          </button>
        ))}
      </div>

      <div className="filterbar">
        <span className="label">Filter</span>
        {activeTab === "mismatched" &&
          CHIPS.map((c) => (
            <button
              key={c.key}
              type="button"
              className="chip-filter"
              aria-pressed={activeChips.has(c.key)}
              data-testid={`chip-${c.key}`}
              onClick={() => toggleChip(c.key)}
            >
              {c.label} <b data-testid={`chip-${c.key}-count`}>{chipCount(counts, c.key)}</b>
            </button>
          ))}
        <button
          type="button"
          className="sort-btn"
          data-testid="sort-taxable"
          onClick={() => setSortDir((d) => (d === "asc" ? "desc" : d === "desc" ? "none" : "asc"))}
        >
          Sort by taxable{sortDir === "none" ? "" : sortDir === "asc" ? " ↑" : " ↓"}
        </button>
      </div>

      <div className="rulebar">
        <span className="k">Before matching</span>
        <span>
          Excluded by rule &mdash; <b>{counts.rulebar.excluded.total} rows</b>: reverse charge{" "}
          {counts.rulebar.excluded.rcm} &middot; imports {counts.rulebar.excluded.import} &middot;
          ISD credits {counts.rulebar.excluded.isd}. <b>{counts.rulebar.toMatching}</b> rows go to
          matching.
        </span>
        <span className="sep" aria-hidden="true">
          &middot;
        </span>
        <span className="k">Matched, never chased</span>
        <span>
          Exempt / nil-rated &mdash; <b>{counts.rulebar.exemptMatched} rows</b>
        </span>
        <span className="sep" aria-hidden="true">
          &middot;
        </span>
        <span className="k">Saved, not filed</span>
        <span>
          <b>{counts.rulebar.savedNotFiled} rows</b> &mdash; matched on figures, not yet filed;
          outside the three tabs
        </span>
        <span className="sep" aria-hidden="true">
          &middot;
        </span>
        <span className="k">Tolerance</span>
        <span>
          <b>{counts.rulebar.tolerance.count} documents</b> differing by &le; &#8377;1, matched
          clean under the &plusmn;&#8377;1 rule
        </span>
      </div>

      {sortedRows.length === 0 ? (
        <p className="empty-tab" data-testid="worklist-empty">
          No rows in this bucket.
        </p>
      ) : (
        <div className="grid-scroll" ref={win.containerRef} data-testid="worklist-grid">
          <table className="grid">
            <colgroup>
              <col style={{ width: 40 }} />
              <col style={{ width: 164 }} />
              <col style={{ width: 44 }} />
              <col style={{ width: 111 }} />
              <col style={{ width: 62 }} />
              <col style={{ width: 65 }} />
              <col style={{ width: 53 }} />
              <col style={{ width: 45 }} />
              <col style={{ width: 45 }} />
              <col style={{ width: 53 }} />
              <col style={{ width: 55 }} />
              <col style={{ width: 71 }} />
              <col style={{ width: 111 }} />
              <col style={{ width: 62 }} />
              <col style={{ width: 65 }} />
              <col style={{ width: 53 }} />
              <col style={{ width: 45 }} />
              <col style={{ width: 45 }} />
              <col style={{ width: 53 }} />
              <col style={{ width: 53 }} />
            </colgroup>
            <thead>
              <tr className="grouprow">
                <th className="froz froz-1" />
                <th className="froz froz-2" />
                <th className="froz froz-3" />
                <th className="g-books" colSpan={8}>
                  As per books &mdash; purchase register
                </th>
                <th className="g-delta">&Delta;</th>
                <th className="g-ims" colSpan={8}>
                  As per IMS &mdash; supplier filed
                </th>
              </tr>
              <tr className="colrow">
                <th className="froz froz-1">
                  <input
                    ref={selectAllRef}
                    className="cbx"
                    type="checkbox"
                    id="sel-all"
                    checked={allSelected}
                    onChange={toggleSelectAll}
                    aria-label={`Select all ${sortedRows.length} selectable ${activeTab} rows`}
                    data-testid="select-all"
                  />
                </th>
                <th className="froz froz-2">Supplier</th>
                <th className="froz froz-3">
                  Doc<span className="sr-only"> type</span>
                </th>
                <th className="blockstart">Invoice no</th>
                <th>Date</th>
                <th className="num">Taxable</th>
                <th className="num">IGST</th>
                <th className="num">CGST</th>
                <th className="num">SGST</th>
                <th className="num">Cess</th>
                <th className="num">Rate</th>
                <th className="num blockstart">
                  Diff<span className="sr-only">erence</span>
                </th>
                <th className="blockstart">Invoice no</th>
                <th>Date</th>
                <th className="num">Taxable</th>
                <th className="num">IGST</th>
                <th className="num">CGST</th>
                <th className="num">SGST</th>
                <th className="num">Cess</th>
                <th className="num">Rate</th>
              </tr>
            </thead>
            {win.topSpacer > 0 && (
              <tbody>
                <tr style={{ height: win.topSpacer }}>
                  <td colSpan={20} />
                </tr>
              </tbody>
            )}
            {win.visible.map((row, i) => {
              const globalIndex = win.startIndex + i;
              const view = row.actionDocId ? (actionRows.get(row.actionDocId) ?? null) : null;
              return (
                <RecordTbody
                  key={row.id}
                  row={row}
                  selected={selected.has(row.id)}
                  focused={row.id === focusedId}
                  view={view}
                  readOnlyReason={readOnlyReason}
                  onToggle={() => toggleRow(row.id)}
                  onCheckboxClick={(e) => handleRowCheckboxClick(e, row.id, globalIndex)}
                  onFocus={() => setFocusedId(row.id)}
                  onAccept={() => runAccept([row], false)}
                  onReject={() => openReasonPopover("reject", [row])}
                  onPend={() => openReasonPopover("pend", [row])}
                  onMeasured={(px) => win.registerHeight(row.id, px)}
                  alreadyMeasured={win.isMeasured(row.id)}
                />
              );
            })}
            {win.bottomSpacer > 0 && (
              <tbody>
                <tr style={{ height: win.bottomSpacer }}>
                  <td colSpan={20} />
                </tr>
              </tbody>
            )}
          </table>
        </div>
      )}

      <div className="selection-footer" data-testid="selection-footer">
        <div className="left">
          <span data-testid="selection-count">
            <b>{selectedInTab}</b> selected
          </span>
          {selectedInTab > 0 && (
            <div className="footer-actions">
              <button
                type="button"
                className="fbtn primary"
                data-testid="bulk-accept"
                disabled={readOnly}
                title={readOnlyReason ?? undefined}
                onClick={() =>
                  runAccept(
                    sortedRows.filter((r) => selected.has(r.id)),
                    true,
                  )
                }
              >
                Accept {selectedInTab}
              </button>
              <button
                type="button"
                className="fbtn destructive"
                data-testid="bulk-reject"
                disabled={readOnly}
                title={readOnlyReason ?? undefined}
                onClick={() =>
                  openReasonPopover(
                    "reject",
                    sortedRows.filter((r) => selected.has(r.id)),
                  )
                }
              >
                Reject
              </button>
              <button
                type="button"
                className="fbtn"
                data-testid="bulk-pend"
                disabled={readOnly}
                title={readOnlyReason ?? undefined}
                onClick={() =>
                  openReasonPopover(
                    "pend",
                    sortedRows.filter((r) => selected.has(r.id)),
                  )
                }
              >
                Pend
              </button>
            </div>
          )}
        </div>
        <div className="footer-right">
          {saving > 0 && (
            <output className="footer-saving" data-testid="saving-indicator">
              Saving {saving}&hellip;
            </output>
          )}
          <span data-testid="onchase-count">{counts.onChase} on the chase list</span>
          <output className="footer-progress" aria-live="polite" data-testid="actioned-progress">
            <b>{actionedTotal}</b> of {actionableTotal} IMS documents actioned
          </output>
          <div className="keylegend">
            <span className="lbl">Keys</span>
            <kbd>j</kbd>
            <kbd>k</kbd> move &middot; <kbd>a</kbd>
            <kbd>r</kbd>
            <kbd>p</kbd> accept / reject / pend &middot; <kbd>x</kbd> select &middot;{" "}
            <kbd>shift</kbd>+click for a range
          </div>
        </div>
      </div>

      {reasonRequest && (
        <div className="reason-overlay" data-testid="reason-overlay">
          <ReasonCapture
            action={reasonRequest.action}
            title={reasonRequest.title}
            consequence={REASON_CONSEQUENCE[reasonRequest.action]}
            gateMessage={
              reasonRequest.docIds.length === 1
                ? (actionRows.get(reasonRequest.docIds[0])?.gateMessage ?? null)
                : null
            }
            onCancel={() => setReasonRequest(null)}
            onConfirm={confirmReason}
          />
        </div>
      )}
    </AppShell>
  );
}

function ToastRail({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: string) => void }) {
  if (toasts.length === 0) return null;
  return (
    <div className="toast-rail" data-testid="toast-rail">
      {toasts.map((t) => (
        <div
          className="toast toast-danger"
          role="alert"
          key={t.id}
          data-testid={`toast-${t.action}`}
        >
          <span className="ico" aria-hidden="true">
            &#9587;
          </span>
          <div className="t-body">
            <div className="t-title">{actionLabel(t.action)} not saved</div>
            <div className="t-msg">
              <b>{t.label}</b>. The write did not reach the store, so the row is back to No action.
              Nothing was lost and nothing was recorded against your login.
            </div>
            {t.retry && (
              <button
                type="button"
                className="t-act"
                data-testid={`toast-retry-${t.action}`}
                onClick={t.retry}
              >
                Retry {t.action}
              </button>
            )}
          </div>
          <button
            type="button"
            className="t-close"
            aria-label="Dismiss"
            onClick={() => onDismiss(t.id)}
          >
            &times;
          </button>
        </div>
      ))}
    </div>
  );
}

function actionLabel(a: ImsAction): string {
  return a === "accept" ? "Accept" : a === "reject" ? "Reject" : "Pend";
}

function tabCountKey(tab: TabKey): "matched" | "mismatched" | "notFiled" {
  return tab === "not_filed" ? "notFiled" : tab;
}

function chipCount(counts: ReturnType<typeof summarizeWorklist>, chip: FilterChip): number {
  switch (chip) {
    case "in_ims_only":
      return counts.chips.inImsOnly;
    case "head_mismatch":
      return counts.chips.headMismatch;
    case "cross_period":
      return counts.chips.crossPeriod;
    case "credit_notes":
      return counts.chips.creditNotes;
    case "carried_from":
      return counts.chips.crossPeriod;
    default:
      return 0;
  }
}

function RecordTbody({
  row,
  selected,
  focused,
  view,
  readOnlyReason,
  onToggle,
  onCheckboxClick,
  onFocus,
  onAccept,
  onReject,
  onPend,
  onMeasured,
  alreadyMeasured,
}: {
  row: RowRecord;
  selected: boolean;
  focused: boolean;
  view: { state: DocState | null; gateMessage: string | null; changedBack: boolean } | null;
  readOnlyReason: string | null;
  onToggle: () => void;
  onCheckboxClick: (e: React.MouseEvent<HTMLInputElement>) => void;
  onFocus: () => void;
  onAccept: () => void;
  onReject: () => void;
  onPend: () => void;
  onMeasured: (px: number) => void;
  alreadyMeasured: boolean;
}) {
  const { result } = row;
  const books = booksSide(result);
  const ims = imsSide(result);
  const { name, gstin } = supplierOf(result);
  const { label: docLabel } = docTypeOf(result);
  const savedNotFiled = isSavedNotFiled(result);
  const state = view?.state ?? null;
  const deemed = state === "deemed";
  const chip = stateChipFor(state);
  const hiddenAction = row.actionDocId ? actionOf(state ?? "open") : null;

  // A known id skips `getBoundingClientRect()` (a forced synchronous layout)
  // on every re-render — at 500 records under the <100ms filter/sort budget
  // (S8 packet point 3), re-measuring rows whose height hasn't changed is
  // pure overhead. Only a never-before-seen id (freshly scrolled into view,
  // or a brand-new dataset) pays for the real measurement.
  const measureRef = (el: HTMLTableSectionElement | null) => {
    if (el && !alreadyMeasured) onMeasured(el.getBoundingClientRect().height);
  };

  return (
    <tbody
      className={[
        "rec",
        selected ? "selected" : "",
        focused ? "focused" : "",
        deemed ? "deemed" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      ref={measureRef}
      data-testid="worklist-record"
      data-record-id={row.id}
      data-doc-id={row.actionDocId ?? ""}
      data-state={state ?? "open"}
      tabIndex={-1}
      onFocus={onFocus}
    >
      <tr className="vals">
        <td className="froz froz-1">
          <input
            className="cbx"
            type="checkbox"
            checked={selected}
            onChange={onToggle}
            onClick={onCheckboxClick}
            aria-label={`Select ${name} ${books?.invoiceNo ?? ims?.invoiceNo ?? ""}`}
          />
        </td>
        <td className="froz froz-2">
          <span className="supplier-name">{name}</span>
          <span className="supplier-gstin">{gstin}</span>
          {savedNotFiled && <span className="idchips">saved, not filed</span>}
        </td>
        <td className="froz froz-3">
          <span className={`doc ${docLabel === "CN" ? "cn" : docLabel === "DN" ? "dn" : ""}`}>
            {docLabel}
          </span>
        </td>
        <td className="code blockstart">
          {books?.invoiceNo ?? <span className="dim">&mdash;</span>}
        </td>
        <td className="dt">{books?.date ?? <span className="dim">&mdash;</span>}</td>
        <td className="num">
          {books ? formatInr(books.taxable) : <span className="dim">&mdash;</span>}
        </td>
        <td className="num">
          {books ? formatInr(books.igst) : <span className="dim">&mdash;</span>}
        </td>
        <td className="num">
          {books ? formatInr(books.cgst) : <span className="dim">&mdash;</span>}
        </td>
        <td className="num">
          {books ? formatInr(books.sgst) : <span className="dim">&mdash;</span>}
        </td>
        <td className="num">
          {books ? formatInr(books.cess) : <span className="dim">&mdash;</span>}
        </td>
        <td className="rate">{books?.rateLabel ?? <span className="dim">&mdash;</span>}</td>
        <td className="num blockstart">
          <span className="delta">
            <span className={`d1 ${result.delta?.taxable === 0 ? "zero" : ""}`}>
              {formatDelta(result.delta?.taxable ?? 0)}
            </span>
          </span>
        </td>
        <td className="code blockstart">
          {ims?.invoiceNo ?? <span className="dim">&mdash;</span>}
        </td>
        <td className="dt">{ims?.date ?? <span className="dim">&mdash;</span>}</td>
        <td className="num">
          {ims ? formatInr(ims.taxable) : <span className="dim">&mdash;</span>}
        </td>
        <td className="num">{ims ? formatInr(ims.igst) : <span className="dim">&mdash;</span>}</td>
        <td className="num">{ims ? formatInr(ims.cgst) : <span className="dim">&mdash;</span>}</td>
        <td className="num">{ims ? formatInr(ims.sgst) : <span className="dim">&mdash;</span>}</td>
        <td className="num">{ims ? formatInr(ims.cess) : <span className="dim">&mdash;</span>}</td>
        <td className="rate">{ims?.rateLabel ?? <span className="dim">&mdash;</span>}</td>
      </tr>
      <tr className="trace">
        <td colSpan={20}>
          <div className="traceline">
            <div className="trace-txt">
              {view?.changedBack && <span className="marker changed">changed back</span>}
              {deemed && <span className="marker locked">deemed · locked</span>}
              {!deemed && result.priorPeriod && (
                <span className="marker">carried from last period</span>
              )}
              {result.ruleTrace}
            </div>
            <div className="trace-right">
              <span className={`state-chip ${chip.cls}`} data-testid="state-chip">
                <span className="ico" aria-hidden="true">
                  {chip.ico}
                </span>
                {chip.label}
              </span>
              {row.actionDocId && !deemed && (
                <div className="rowactions">
                  {hiddenAction !== "accept" && (
                    <button
                      type="button"
                      className="ra-btn accept"
                      onClick={onAccept}
                      data-testid="ra-accept"
                      disabled={readOnlyReason !== null}
                      title={readOnlyReason ?? undefined}
                    >
                      Accept
                    </button>
                  )}
                  {hiddenAction !== "reject" && (
                    <button
                      type="button"
                      className="ra-btn reject"
                      onClick={onReject}
                      data-testid="ra-reject"
                      disabled={readOnlyReason !== null}
                      title={readOnlyReason ?? undefined}
                    >
                      Reject
                    </button>
                  )}
                  {hiddenAction !== "pend" && (
                    <button
                      type="button"
                      className="ra-btn pend"
                      onClick={onPend}
                      data-testid="ra-pend"
                      disabled={readOnlyReason !== null}
                      title={readOnlyReason ?? undefined}
                    >
                      Pend
                    </button>
                  )}
                </div>
              )}
              {view?.gateMessage && (
                <span className="gate-why" data-testid="gate-why">
                  {view.gateMessage}
                </span>
              )}
            </div>
          </div>
        </td>
      </tr>
    </tbody>
  );
}
