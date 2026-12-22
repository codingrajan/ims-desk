// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The browser-side KV instances the S7 import UI reads/writes through — one
 * for the D-051 `LocalStore` (kernel documents/audit), one for the app-level
 * records `Store` does not model (firms, clients, saved mapping presets,
 * batch fingerprints). Two separate IndexedDB *databases*, not two object
 * stores in one database: idb-keyval's `createStore(dbName, storeName)`
 * creates its object store only in that call's own `onupgradeneeded` (DB
 * version 1) — a second `createStore` call against the same `dbName` with a
 * different `storeName` finds the DB already at version 1 and never gets a
 * chance to create its store, so every read/write against it throws
 * `NotFoundError: … object store was not found`. Two database names sidestep
 * that entirely.
 */
import { type KV, idbKV, memoryKV } from "@/store/kv";

let kernelKvInstance: KV | null = null;
let appKvInstance: KV | null = null;

function isBrowser(): boolean {
  return typeof indexedDB !== "undefined";
}

/** The KV floor `LocalStore` is built on (kernel documents/audit/versions). */
export function kernelKv(): KV {
  if (!kernelKvInstance) {
    kernelKvInstance = isBrowser() ? idbKV("ims-desk-kernel", "kernel") : memoryKV();
  }
  return kernelKvInstance;
}

/** App-level records: firms, clients, mapping presets, batch fingerprints. */
export function appKv(): KV {
  if (!appKvInstance) {
    appKvInstance = isBrowser() ? idbKV("ims-desk-app", "app") : memoryKV();
  }
  return appKvInstance;
}
