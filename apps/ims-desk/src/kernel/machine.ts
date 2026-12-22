// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The ims-desk override of the kernel's base state machine
 * (docs/shared/kernel-approvals.md §3), defined over
 * `@newideas/kernel-approvals` (extracted at K1). Pure: no I/O, no clock, no
 * ids. The base machine owns the decided/reason rules; this file owns the
 * state labels and ims-desk's own refusals.
 *
 *   (import) ──► open ──► accepted | rejected | pending
 *                  │                              │
 *                  └──── deemed (statutory clock) ◄┘
 *
 * `accepted`/`rejected`/`deemed` are DECIDED — terminal per version. Reopening
 * is never a transition here: it is `supersede`, which mints a new version
 * pointing at the decided one (D-031).
 *
 * The same gates are re-validated server-side by `apply_action`
 * (supabase/migrations/0002_apply_action.sql) — the one exception is the
 * bulk gate, which the server cannot see (`apply_action` acts on one row).
 */
import { pendLimitTaxPeriods } from "@/engine/classify";
import type { Classification, DocType } from "@/engine/types";
import * as kernel from "@newideas/kernel-approvals";

/** `documents.state` (04 §4 kernel mapping). */
export type DocState = "open" | "accepted" | "rejected" | "pending" | "deemed";

/** What a CA does to a row (PRD F3). */
export type ImsAction = "accept" | "reject" | "pend";

/** Kernel audit vocabulary (kernel §4 `action`) plus ims-desk's namespaced extra. */
export type AuditAction = "approve" | "reject" | "return" | "deem" | "ims:supersede";

/** What the machine needs to know about a document to gate an action. */
export interface ActionSubject {
  id: string;
  docType: DocType;
  state: DocState;
  classification: Classification | null;
  /** D-043 filing-status guard (engine/classify `imsFilingGuard`). */
  inImsUnfiled: boolean;
  currentVersionId: string;
  /** Earlier tax periods (via the `carried_from` chain) in which this subject was already pended. */
  pendedInPriorPeriods: number;
}

type ImsViolationCode = "already_pending" | "excluded" | "cn_pend_limit" | "bulk_unfiled";

export type ViolationCode = kernel.BaseViolationCode | ImsViolationCode;

export type Violation = kernel.Violation<ViolationCode>;

export type Transition = kernel.Transition<DocState, AuditAction>;

export interface ActionRequest extends kernel.ActionRequest<ImsAction> {
  /** True when the action is one row of a bulk selection. */
  bulk?: boolean;
}

function violation(code: ImsViolationCode, message: string): kernel.Violation<ImsViolationCode> {
  return { ok: false, code, message };
}

function isExcluded(c: Classification | null): boolean {
  return c?.startsWith("excluded_") ?? false;
}

/** ims-desk's labels on the base machine (kernel §3 "ims-desk as an override"). */
const IMS_DESK: kernel.MachineDef<
  DocState,
  ImsAction,
  AuditAction,
  ImsViolationCode,
  ActionSubject,
  ActionRequest
> = {
  base: {
    open: "open",
    pending: "returned",
    accepted: "decided",
    rejected: "decided",
    deemed: "decided",
  },
  actions: {
    accept: { to: "accepted", auditAction: "approve", needsReason: false },
    reject: { to: "rejected", auditAction: "reject", needsReason: true },
    pend: { to: "pending", auditAction: "return", needsReason: true },
  },
  deem: { to: "deemed", auditAction: "deem" },
  gate(s, action) {
    if (s.state === "pending" && action === "pend") {
      return violation("already_pending", "already pending");
    }
    if (isExcluded(s.classification)) {
      return violation(
        "excluded",
        action === null
          ? `excluded rows (${s.classification}) are not deemed`
          : `excluded rows (${s.classification}) are not actionable`,
      );
    }
    return null;
  },
  guard(s, req) {
    if (req.action === "pend") {
      const limit = pendLimitTaxPeriods(s.docType);
      if (limit !== null && s.pendedInPriorPeriods >= limit) {
        return violation(
          "cn_pend_limit",
          `a ${s.docType.replace("_", " ")} may be kept pending for ${limit} tax period only`,
        );
      }
    }
    if (req.bulk && req.action === "accept" && s.inImsUnfiled) {
      return violation(
        "bulk_unfiled",
        "saved in IMS but not filed by the supplier — never bulk-accepted",
      );
    }
    return null;
  },
};

export function transition(s: ActionSubject, req: ActionRequest): Transition | Violation {
  return kernel.transition(IMS_DESK, s, req);
}

/** The statutory deemed-acceptance clock (kernel §3/§5, actor `system:deemed`). */
export function deem(s: ActionSubject): Transition | Violation {
  return kernel.deem(IMS_DESK, s);
}

/**
 * A `document_versions` row (04 §4). `contentHash` is the store's own
 * change-detection key (sha256 of the version's lines); the table carries no
 * such column yet — the in-browser store keeps it beside the row.
 */
export interface VersionRow {
  id: string;
  documentId: string;
  seq: number;
  supersedesVersionId: string | null;
  sourceBatchId: string | null;
  contentHash: string;
}

export type Supersession =
  | { changed: false }
  | {
      changed: true;
      version: VersionRow;
      from: DocState;
      to: "open";
      auditAction: "ims:supersede";
    };

/**
 * Version supersession writer (D-031). A re-import with the same content is
 * idempotent; a changed one mints the next version pointing back at the
 * current one and reopens the subject on it. The current version is never
 * mutated — the caller stores the returned row beside it.
 */
export function supersede(
  doc: { state: DocState; current: VersionRow },
  next: { id: string; contentHash: string; sourceBatchId: string | null },
): Supersession {
  const r = kernel.supersede(doc.current, next);
  if (!r.changed) return r;
  return {
    changed: true,
    version: r.version,
    from: doc.state,
    to: "open",
    auditAction: "ims:supersede",
  };
}
