// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S11b (D-057 "no lost decisions"): every worklist write in flight, counted
 * module-wide so the count outlives the screen that started the write. A
 * navigation out of the client-period (AppShell's links) awaits
 * `flushPendingWrites` before it completes, `useWorklist` awaits it before
 * it reads, the worklist footer shows "Saving N…" while the count is
 * non-zero, and `beforeunload` warns while it is — so a CA's decision is
 * never silently undone by leaving the page mid-write.
 *
 * The write itself is still one `Store.applyAction` (D-051); this module only
 * watches its promise. Framework-free except the two hooks at the bottom.
 */
import { useEffect, useSyncExternalStore } from "react";

const inflight = new Set<Promise<void>>();
const listeners = new Set<() => void>();

/** Same single switch as every other window test hook (D-056). */
const HOOKS_ENABLED = process.env.NEXT_PUBLIC_IMS_TEST_HOOKS === "1";
/** e2e only: hold each write back this long, to model a slow store. */
let testDelayMs = 0;

function notify(): void {
  for (const l of listeners) l();
}

/** Run one write and count it until it settles (either way). */
export function trackWrite<T>(write: () => Promise<T>): Promise<T> {
  const delay = HOOKS_ENABLED ? testDelayMs : 0;
  const run =
    delay > 0
      ? new Promise<void>((r) => setTimeout(r, delay)).then(write)
      : Promise.resolve().then(write);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  inflight.add(settled);
  notify();
  void settled.then(() => {
    inflight.delete(settled);
    notify();
  });
  return run;
}

export function pendingWriteCount(): number {
  return inflight.size;
}

export function subscribePendingWrites(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Resolves once nothing is in flight — including writes started while it waits. Never rejects. */
export async function flushPendingWrites(): Promise<void> {
  while (inflight.size > 0) await Promise.all([...inflight]);
}

export interface WriteQueueTestHooks {
  setDelayMs(ms: number): void;
}

declare global {
  interface Window {
    __imsWriteQueueTestHooks?: WriteQueueTestHooks;
  }
}

export function installWriteQueueTestHooks(): void {
  if (!HOOKS_ENABLED || typeof window === "undefined") return;
  window.__imsWriteQueueTestHooks = {
    setDelayMs(ms) {
      testDelayMs = Math.max(0, ms);
    },
  };
}

/** The live in-flight count, for the "Saving N…" footer. */
export function usePendingWriteCount(): number {
  return useSyncExternalStore(subscribePendingWrites, pendingWriteCount, () => 0);
}

/** Warn before the page unloads while any write is in flight. */
export function useUnloadGuardWhileSaving(): void {
  const count = usePendingWriteCount();
  useEffect(() => {
    if (count === 0) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [count]);
}
