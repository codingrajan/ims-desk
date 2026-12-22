// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S9 packet: pure view-state for row/bulk actions. Actions themselves go
 * through `Store.applyAction` only (D-051) — this module never decides a
 * gate, it only reflects what the store's kernel-backed result said. Kept
 * framework-free so the optimistic/revert machinery is unit-testable without
 * a DOM; `use-worklist-actions.ts` is the thin React wrapper.
 */
import type { DocState, ImsAction } from "@/kernel/machine";

/** The action that would re-request a row's current state — hidden from its
 * button row (02-worklist.html: an accepted row shows Reject/Pend, not
 * Accept; a rejected row shows Accept/Pend; a pending row shows Accept/Reject).
 * `deemed` hides all three (deemed-locked, D-031: reopening is `supersede`,
 * never a row action). */
export function actionOf(state: DocState): ImsAction | null {
  if (state === "accepted") return "accept";
  if (state === "rejected") return "reject";
  if (state === "pending") return "pend";
  return null;
}

export function targetStateOf(action: ImsAction): DocState {
  if (action === "accept") return "accepted";
  if (action === "reject") return "rejected";
  return "pending";
}

export interface RowActionView {
  /** The document's state as last confirmed (or seeded) from the store; null
   * until the initial `getDocument` read lands. */
  state: DocState | null;
  /** A gate refusal's message, verbatim from the kernel's `transition()` (CN
   * pend limit, unfiled-not-bulk-acceptable, ...) — cleared on the row's next
   * successful action. */
  gateMessage: string | null;
  /** True for the row that just reverted after a forced write failure
   * (02-worklist.html's "changed back" marker). Cleared on the next action. */
  changedBack: boolean;
}

export const ROW_ACTION_INITIAL: RowActionView = {
  state: null,
  gateMessage: null,
  changedBack: false,
};

export type RowActionsState = ReadonlyMap<string, RowActionView>;

export type RowActionEvent =
  | { type: "seed"; docId: string; state: DocState }
  | { type: "optimistic"; docId: string; to: DocState }
  | { type: "confirmed"; docId: string; to: DocState }
  | { type: "refused"; docId: string; from: DocState | null; message: string }
  | { type: "reverted"; docId: string; from: DocState | null };

export function rowActionsReducer(state: RowActionsState, ev: RowActionEvent): RowActionsState {
  const next = new Map(state);
  switch (ev.type) {
    case "seed":
      // Never clobber a row already touched this session (a late-arriving
      // seed read racing an in-flight action).
      if (!next.has(ev.docId)) next.set(ev.docId, { ...ROW_ACTION_INITIAL, state: ev.state });
      return next;
    case "optimistic":
      next.set(ev.docId, { state: ev.to, gateMessage: null, changedBack: false });
      return next;
    case "confirmed":
      next.set(ev.docId, { state: ev.to, gateMessage: null, changedBack: false });
      return next;
    case "refused":
      next.set(ev.docId, { state: ev.from, gateMessage: ev.message, changedBack: false });
      return next;
    case "reverted":
      next.set(ev.docId, { state: ev.from, gateMessage: null, changedBack: true });
      return next;
    default:
      return state;
  }
}

export function viewOf(state: RowActionsState, docId: string | null): RowActionView {
  if (!docId) return ROW_ACTION_INITIAL;
  return state.get(docId) ?? ROW_ACTION_INITIAL;
}
