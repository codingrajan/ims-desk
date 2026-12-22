// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * ValidationReport (03-design-system.md §5): collapsible error list with row
 * numbers. The engine's `ValidationIssue` (engine/normalize.ts) carries no
 * severity field — every issue it reports is a row the engine could not use
 * (bad date/GSTIN/amount, or a conflicting duplicate withheld entirely), so
 * this renders every row as "Error" rather than inventing a warning tier the
 * data doesn't back. Named in the S7 packet: "ValidationReport rendering the
 * worker's structured errors."
 */
"use client";

import type { ValidationIssue } from "@/engine/normalize";
import { useState } from "react";

export interface ValidationReportProps {
  issues: ValidationIssue[];
  rowCount: number;
  importedCount: number;
}

const COLLAPSED_LIMIT = 4;

export function ValidationReport({ issues, rowCount, importedCount }: ValidationReportProps) {
  const [expanded, setExpanded] = useState(true);
  if (issues.length === 0) return null;

  const shown = expanded ? issues : issues.slice(0, COLLAPSED_LIMIT);
  const hidden = issues.length - shown.length;

  return (
    <>
      <p className="parsed-note">
        <b>
          {importedCount} document{importedCount === 1 ? "" : "s"} read from {rowCount} row
          {rowCount === 1 ? "" : "s"}
        </b>{" "}
        &mdash; {issues.length} row{issues.length === 1 ? "" : "s"} failed and{" "}
        {issues.length === 1 ? "is" : "are"} listed below, never silently dropped.{" "}
        <button
          type="button"
          className="toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Hide errors" : "Show errors"}
        </button>
      </p>
      {expanded && (
        <div className="validation-report" data-testid="validation-report">
          {shown.map((issue, i) => (
            <div className="vr-row" key={`${issue.rowIndex}-${issue.code}-${i}`}>
              <span className="rownum mono">R{issue.rowIndex + 1}</span>
              <span className="sev error">Error</span>
              <span>{issue.message}</span>
            </div>
          ))}
          {hidden > 0 && <p className="vr-more">+ {hidden} more</p>}
        </div>
      )}
    </>
  );
}
