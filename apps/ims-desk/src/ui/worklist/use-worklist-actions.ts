// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S9: the React wiring around `actions.ts`'s reducer. Sequences one
 * `Store.applyAction` call and folds its result — never sets kernel state
 * itself. A gate refusal (kernel `Violation`) reverts the row and shows its
 * message inline; a thrown promise (the `local.ts` test hook's forced
 * failure) reverts the row and raises a danger toast with retry, per
 * 02-worklist.html "Action write failed".
 */
"use client";

import type { ActionRequest, DocState, ImsAction } from "@/kernel/machine";
import type { Store } from "@/store/types";
import { useCallback, useReducer, useState } from "react";
import { type RowActionsState, rowActionsReducer, targetStateOf, viewOf } from "./actions";
import { trackWrite } from "./pending-writes";

export interface Toast {
  id: string;
  docId: string;
  action: ImsAction;
  label: string;
  message: string;
  /** Re-runs the same request; omitted once retrying can't help. */
  retry: (() => void) | null;
}

export interface PerformOptions {
  reason?: string | null;
  bulk?: boolean;
  /** Supplier + invoice, for the toast's message (never the doc id). */
  label: string;
}

export function useWorklistActions(store: Store) {
  const [rows, dispatch] = useReducer(rowActionsReducer, new Map() as RowActionsState);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const seed = useCallback((docId: string, state: DocState) => {
    dispatch({ type: "seed", docId, state });
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);

  const perform = useCallback(
    async (docId: string, action: ImsAction, opts: PerformOptions) => {
      const before = viewOf(rows, docId).state;
      const to = targetStateOf(action);
      const req: ActionRequest = { action, reason: opts.reason ?? null, bulk: opts.bulk };
      dispatch({ type: "optimistic", docId, to });
      try {
        // Counted until it settles, so a navigation can wait for it (S11b).
        const result = await trackWrite(() => store.applyAction(docId, req));
        if (result.ok) {
          dispatch({ type: "confirmed", docId, to: result.state });
        } else {
          dispatch({ type: "refused", docId, from: before, message: result.message });
        }
        return result;
      } catch (err) {
        dispatch({ type: "reverted", docId, from: before });
        const message = err instanceof Error ? err.message : String(err);
        setToasts((t) => [
          ...t,
          {
            id: `${docId}:${action}:${Date.now()}`,
            docId,
            action,
            label: opts.label,
            message,
            retry: () => {
              void perform(docId, action, opts);
            },
          },
        ]);
        return null;
      }
    },
    [rows, store],
  );

  return { rows, seed, perform, toasts, dismissToast };
}
