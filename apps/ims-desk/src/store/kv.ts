// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The key-value floor under `LocalStore`: IndexedDB in the browser
 * (idb-keyval), a Map in tests. Values are structured-cloned both ways, so
 * a caller can never mutate what is stored by holding a reference.
 */
import { createStore, delMany, get, keys, set, setMany } from "idb-keyval";

export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  /** All-or-nothing: one IndexedDB transaction, as `apply_action` is one Postgres transaction. */
  setMany(entries: ReadonlyArray<readonly [string, unknown]>): Promise<void>;
}

/**
 * S17: a KV that can list and remove its keys — what firm deletion needs
 * (it enumerates, never guesses, what it removes). Kept a separate interface
 * so every existing `KV` stays valid; both real floors implement it.
 */
export interface EnumerableKV extends KV {
  keys(): Promise<string[]>;
  /** All-or-nothing removal, one transaction. */
  delMany(keys: ReadonlyArray<string>): Promise<void>;
}

export function isEnumerableKV(kv: KV): kv is EnumerableKV {
  const k = kv as Partial<EnumerableKV>;
  return typeof k.keys === "function" && typeof k.delMany === "function";
}

export function memoryKV(): EnumerableKV {
  const m = new Map<string, unknown>();
  return {
    async get<T>(key: string) {
      const v = m.get(key);
      return v === undefined ? undefined : (structuredClone(v) as T);
    },
    async set<T>(key: string, value: T) {
      m.set(key, structuredClone(value));
    },
    async setMany(entries) {
      const cloned = entries.map(([k, v]) => [k, structuredClone(v)] as const);
      for (const [k, v] of cloned) m.set(k, v);
    },
    async keys() {
      return [...m.keys()];
    },
    async delMany(keys) {
      for (const k of keys) m.delete(k);
    },
  };
}

/** Browser only: opens (or creates) the IndexedDB database on first call. */
export function idbKV(dbName = "ims-desk", storeName = "kernel"): EnumerableKV {
  const store = createStore(dbName, storeName);
  return {
    get: <T>(key: string) => get<T>(key, store),
    set: <T>(key: string, value: T) => set(key, value, store),
    setMany: (entries) =>
      setMany(
        entries.map(([k, v]) => [k, v] as [string, unknown]),
        store,
      ),
    keys: async () => (await keys(store)).map(String),
    delMany: (ks) => delMany([...ks], store),
  };
}
