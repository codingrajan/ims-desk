// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * "Try with sample files" (S19 packet point 1; `07-gtm.md` §4): the
 * zero-risk first touch — one click ingests the M1 fixture pair for the
 * DEMO client and lands on its worklist, no upload required. Reachable from
 * `/settings/members`'s post-signup prompt (`SampleFilesPrompt.tsx`).
 */
"use client";

import { InlineAlert } from "@/ui/InlineAlert";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { DEMO_CLIENT_ID, loadSampleDemo } from "./loadSampleDemo";

type State = { kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string };

export function SampleDemo() {
  const router = useRouter();
  const [state, setState] = useState<State>({ kind: "idle" });

  async function tryIt() {
    setState({ kind: "loading" });
    try {
      const { clientId } = await loadSampleDemo();
      router.push(`/clients/${clientId}/worklist`);
    } catch (err) {
      setState({
        kind: "error",
        message: err instanceof Error ? err.message : "Could not load the sample files.",
      });
    }
  }

  return (
    <>
      <h1 className="section-title">Try with sample files</h1>
      <p className="section-sub">
        A purchase register and a GSTR-2B download for a fictional client (
        <b>{DEMO_CLIENT_ID === "shakti" ? "Shakti Polymers Pvt Ltd" : DEMO_CLIENT_ID}</b>, marked{" "}
        <b>DEMO</b> throughout) — no real client data needed to see the worklist and export work.
      </p>
      {state.kind === "error" && (
        <InlineAlert variant="danger" title="Sample files did not load" body={state.message} />
      )}
      <div className="action-row">
        <button
          type="button"
          className="btn-primary"
          onClick={tryIt}
          disabled={state.kind === "loading"}
          data-testid="try-sample-files"
        >
          {state.kind === "loading" ? "Loading sample files…" : "Try with sample files"}
        </button>
      </div>
    </>
  );
}
