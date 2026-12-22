// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
"use client";

import { accountStore } from "@/auth/store";
import type { Session } from "@/store/types";
import { useCallback, useEffect, useState } from "react";

export type SessionState = { loading: true } | { loading: false; session: Session | null };

/** The signed-in member, read once on mount; `reload` after a change. */
export function useSession(): SessionState & { reload: () => Promise<void> } {
  const [state, setState] = useState<SessionState>({ loading: true });
  const reload = useCallback(async () => {
    setState({ loading: false, session: await accountStore().currentSession() });
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { ...state, reload };
}
