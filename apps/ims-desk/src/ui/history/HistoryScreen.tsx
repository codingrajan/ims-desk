// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * /clients/[id]/history (S17; 02-ux.md S7 History / audit): the period
 * timeline from the Store — imports and every audit event, with who, action,
 * doc, reason and time in IST — an action filter, and the audit CSV (every
 * cell through the shared sanitizer, src/export/csv.ts).
 */
"use client";

import { auditCsv, auditCsvFilename } from "@/export/auditCsv";
import { localStoreFor } from "@/ui/data/store-instance";
import { useEffect, useMemo, useState } from "react";
import {
  HISTORY_FILTERS,
  type HistoryFilter,
  type TimelineRow,
  filterCounts,
  filterRows,
  timelineRows,
} from "./model";
import { installHistoryTestHooks } from "./testHooks";
import "./history.css";

function download(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function HistoryScreen({
  clientId,
  periodId,
  periodLabel,
}: {
  clientId: string;
  periodId: string;
  periodLabel: string;
}) {
  const [rows, setRows] = useState<TimelineRow[] | undefined>(undefined);
  const [filter, setFilter] = useState<HistoryFilter>("all");

  useEffect(() => {
    installHistoryTestHooks();
    let cancelled = false;
    localStoreFor(clientId)
      .listPeriodHistory(clientId, periodId)
      .then((entries) => {
        if (!cancelled) setRows(timelineRows(entries));
      });
    return () => {
      cancelled = true;
    };
  }, [clientId, periodId]);

  const counts = useMemo(() => (rows ? filterCounts(rows) : null), [rows]);
  const shown = useMemo(() => (rows ? filterRows(rows, filter) : []), [rows, filter]);

  if (!rows || !counts) {
    return (
      <div className="content">
        <p>Loading&hellip;</p>
      </div>
    );
  }

  return (
    <div className="content history">
      <div className="history-head">
        <div>
          <h1 className="section-title">History · {periodLabel}</h1>
          <p className="section-sub">
            Every import and every decision on this period, oldest first. Times are IST.
          </p>
        </div>
        <button
          type="button"
          className="btn-secondary"
          data-testid="history-csv"
          disabled={rows.length === 0}
          // The whole period's trail, whatever the filter shows.
          onClick={() => download(auditCsvFilename(clientId, periodId), auditCsv(rows))}
        >
          Download CSV
        </button>
      </div>

      {rows.length === 0 ? (
        <p className="history-empty" data-testid="history-empty">
          History starts with your first import.
        </p>
      ) : (
        <>
          <fieldset className="history-filters" aria-label="Filter by action">
            {HISTORY_FILTERS.filter((f) => f.key === "all" || counts[f.key] > 0).map((f) => (
              <button
                key={f.key}
                type="button"
                className="history-filter"
                aria-pressed={filter === f.key}
                data-testid={`history-filter-${f.key}`}
                onClick={() => setFilter(f.key)}
              >
                {f.label} <span className="n">{counts[f.key]}</span>
              </button>
            ))}
          </fieldset>

          <div className="history-scroll">
            <table className="history-table" data-testid="history-table">
              <thead>
                <tr>
                  <th scope="col">Time (IST)</th>
                  <th scope="col">Who</th>
                  <th scope="col">Action</th>
                  <th scope="col">Document</th>
                  <th scope="col">Reason</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.key} data-testid="history-row" data-filter={r.filter}>
                    <td className="mono t">{r.timeIst}</td>
                    <td>{r.who}</td>
                    <td>
                      <span className={`act act-${r.filter}`}>{r.action}</span>
                    </td>
                    <td>{r.doc}</td>
                    <td>{r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
