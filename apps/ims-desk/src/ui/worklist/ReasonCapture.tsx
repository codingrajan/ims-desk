// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S9 packet point 1: the reject/pend reason popover (02-worklist.html
 * "ReasonCapture"). The kernel requires a non-empty reason for both actions
 * (D-053) — this is the one place that reason is typed, whether the
 * confirm targets one row or a bulk selection.
 */
"use client";

import { useState } from "react";

const QUICK_PICKS = [
  "Goods returned",
  "Duplicate billing",
  "Wrong GSTIN on invoice",
  "Amount disputed",
  "Bill not received",
];

export function ReasonCapture({
  action,
  title,
  consequence,
  gateMessage,
  onCancel,
  onConfirm,
}: {
  action: "reject" | "pend";
  /** e.g. "Reject — Ekta Enterprises · INV/0456/26-27" or "Pend 3 selected". */
  title: string;
  consequence: string;
  /** A kernel refusal from a prior attempt on this popover (e.g. the CN pend
   * limit) — shown above the actions so the CA sees it before retrying. */
  gateMessage?: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const trimmed = reason.trim();

  // A native <dialog> is UA-styled `position: absolute` with no inset, which
  // resolves unpredictably inside this component's `position: fixed` overlay
  // wrapper across engines — a plain div with the ARIA role keeps the
  // fixed-overlay positioning (worklist.css `.reason-overlay`) exact.
  return (
    <div
      className="popover"
      // biome-ignore lint/a11y/useSemanticElements: see the comment above `return`
      role="dialog"
      aria-label={title}
      data-testid={`reason-popover-${action}`}
    >
      <div className="popover-title">{title}</div>
      <div className="popover-sub">
        Reason required. Recorded in the audit log against your login.
      </div>
      <label htmlFor="rc">Reason</label>
      <textarea
        id="rc"
        data-testid="reason-textarea"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <div className="quickpicks">
        {QUICK_PICKS.map((qp) => (
          <button
            key={qp}
            type="button"
            className="qp"
            onClick={() => setReason((r) => (r ? `${r} ${qp}` : qp))}
          >
            {qp}
          </button>
        ))}
      </div>
      <p className="consequence">{consequence}</p>
      {gateMessage && (
        <p className="gate-why" data-testid="reason-gate-message">
          {gateMessage}
        </p>
      )}
      <div className="actions">
        <button type="button" className="cancel" onClick={onCancel} data-testid="reason-cancel">
          Cancel
        </button>
        <button
          type="button"
          className="submit"
          data-testid="reason-confirm"
          disabled={trimmed.length === 0}
          onClick={() => onConfirm(trimmed)}
        >
          Confirm {action}
        </button>
      </div>
    </div>
  );
}
