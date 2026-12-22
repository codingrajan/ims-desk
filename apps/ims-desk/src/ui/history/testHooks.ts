// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S17: `e2e/history.spec.ts` needs an accept and a reject in the store
 * before it reads the timeline. The worklist's action controls are S9's
 * (built in parallel, not merged here), so the spec gets a narrow door into
 * the same `LocalStore.applyAction` those controls call — the real machine,
 * the real sealed audit chain, nothing written around them.
 *
 * Installed on `window` by the history screen only, unconditionally: it
 * touches nothing but this browser's own IndexedDB, which the page's own
 * code can already write, and Playwright's `webServer` runs a production
 * build with no env flag to gate it on (the S16 billing hook's reasoning).
 * Once S9's worklist actions land, the spec can click them instead.
 */
import type { ImsAction } from "@/kernel/machine";
import { LocalStore } from "@/store/local";
import { kernelKv } from "@/ui/data/kv-instance";

export interface HistoryTestHooks {
  /** The client-period's register-side documents, with the supplier name each carries. */
  periodDocs(
    clientId: string,
    periodId: string,
  ): Promise<Array<{ id: string; supplierName: string; invoiceNo: string }>>;
  applyAction(
    clientId: string,
    docId: string,
    action: ImsAction,
    reason: string | null,
    actorName: string,
  ): Promise<{ ok: boolean; code?: string }>;
}

declare global {
  interface Window {
    __imsHistoryTestHooks?: HistoryTestHooks;
  }
}

function storeAs(clientId: string, actorName: string): LocalStore {
  return new LocalStore(kernelKv(), {
    tenantId: clientId,
    actor: { kind: "authenticated", id: `e2e:${actorName}`, name: actorName },
  });
}

/** Same single switch as the billing hooks (D-056): only Playwright's build sets it. */
const HOOKS_ENABLED = process.env.NEXT_PUBLIC_IMS_TEST_HOOKS === "1";

export function installHistoryTestHooks(): void {
  if (!HOOKS_ENABLED || typeof window === "undefined") return;
  window.__imsHistoryTestHooks = {
    async periodDocs(clientId, periodId) {
      const wl = await storeAs(clientId, "e2e").getWorklist(clientId, periodId);
      const out: Array<{ id: string; supplierName: string; invoiceNo: string }> = [];
      wl.reconciliation.results.forEach((r, i) => {
        const id = wl.docIds[i]?.books;
        if (id && r.books) {
          out.push({ id, supplierName: r.books.supplierName, invoiceNo: r.books.invoiceNo });
        }
      });
      return out;
    },
    async applyAction(clientId, docId, action, reason, actorName) {
      const r = await storeAs(clientId, actorName).applyAction(docId, { action, reason });
      return r.ok ? { ok: true } : { ok: false, code: r.code };
    },
  };
}
