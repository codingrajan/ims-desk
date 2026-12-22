// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S11b (D-057 "no lost decisions"): the worklist's in-flight writes are
 * counted module-wide, so they outlive the screen that started them, and
 * a navigation can await every one of them before it completes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  flushPendingWrites,
  installWriteQueueTestHooks,
  pendingWriteCount,
  subscribePendingWrites,
  trackWrite,
} from "./pending-writes";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(async () => {
  await flushPendingWrites();
  vi.unstubAllGlobals();
});

describe("pending writes", () => {
  it("counts a write from start to settle and tells subscribers each change", async () => {
    const seen: number[] = [];
    const off = subscribePendingWrites(() => seen.push(pendingWriteCount()));
    const d = deferred<string>();
    const p = trackWrite(() => d.promise);
    expect(pendingWriteCount()).toBe(1);
    d.resolve("ok");
    await expect(p).resolves.toBe("ok");
    expect(pendingWriteCount()).toBe(0);
    off();
    expect(seen).toEqual([1, 0]);
  });

  it("flush resolves only once every write has settled, including one started mid-flush", async () => {
    const a = deferred<void>();
    const b = deferred<void>();
    void trackWrite(() => a.promise);
    let flushed = false;
    const f = flushPendingWrites().then(() => {
      flushed = true;
    });
    void trackWrite(() => b.promise);
    a.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(flushed).toBe(false);
    b.resolve();
    await f;
    expect(flushed).toBe(true);
    expect(pendingWriteCount()).toBe(0);
  });

  it("a failed write still leaves the count and never makes flush throw", async () => {
    const d = deferred<void>();
    const p = trackWrite(() => d.promise);
    d.reject(new Error("forced"));
    await expect(p).rejects.toThrow("forced");
    await expect(flushPendingWrites()).resolves.toBeUndefined();
    expect(pendingWriteCount()).toBe(0);
  });

  it("flush with nothing in flight resolves at once", async () => {
    await expect(flushPendingWrites()).resolves.toBeUndefined();
  });
});

describe("write-queue test hooks with NEXT_PUBLIC_IMS_TEST_HOOKS unset (D-056)", () => {
  it("installWriteQueueTestHooks leaves window.__imsWriteQueueTestHooks undefined", () => {
    const win: { __imsWriteQueueTestHooks?: unknown } = {};
    vi.stubGlobal("window", win);
    installWriteQueueTestHooks();
    expect(win.__imsWriteQueueTestHooks).toBeUndefined();
  });
});
