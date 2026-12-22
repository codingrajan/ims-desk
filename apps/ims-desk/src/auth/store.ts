// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The account store the UI talks to: `LocalStore` over the app KV in local
 * mode (D-051), `SupabaseStore` over the browser client once keys exist.
 * Browser only (IndexedDB / cookie session).
 */
import { LocalStore } from "@/store/local";
import { type SupabaseLike, SupabaseStore } from "@/store/supabase";
import type { SupabaseDocumentsLike } from "@/store/supabase-documents";
import type { Store } from "@/store/types";
import { appKv } from "@/ui/data/kv-instance";
import { supabaseBrowser } from "./supabase-browser";

let local: LocalStore | null = null;
let remote: SupabaseStore | null = null;

/** Local mode's store, with the local-only profile methods (switchProfile, signOut, ...). */
export function localAccounts(): LocalStore {
  // The kernel ctx is unused by the account methods; documents are not
  // written through this instance.
  local ??= new LocalStore(appKv(), {
    tenantId: "local",
    actor: { kind: "authenticated", id: null, name: "local profile" },
  });
  return local;
}

export function accountStore(): Store {
  const client = supabaseBrowser();
  if (!client) return localAccounts();
  // supabase-js's builder is structurally wider than `SupabaseLike`; the
  // adapter only calls what `SupabaseLike` and `SupabaseDocumentsLike` name.
  remote ??= new SupabaseStore(client as unknown as SupabaseLike & SupabaseDocumentsLike);
  return remote;
}
