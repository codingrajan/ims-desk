// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The post-signup nudge (S19 packet: create firm → "Try with sample files"):
 * shown above `/settings/members` only while the firm has no client yet, so
 * it never nags a firm that has already added a real one.
 */
"use client";

import { accountStore } from "@/auth/store";
import Link from "next/link";
import { useEffect, useState } from "react";

export function SampleFilesPrompt() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    let cancelled = false;
    accountStore()
      .listClients()
      .then((r) => {
        if (!cancelled && r.ok) setShow(r.value.length === 0);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!show) return null;

  return (
    <div className="alert alert-info" data-testid="sample-files-prompt">
      <span className="ico" aria-hidden="true">
        i
      </span>
      <div>
        <div className="a-title">New here?</div>
        <div className="a-body">
          See the worklist and export work before adding a real client —{" "}
          <Link href="/onboarding/sample">try with sample files</Link>.
        </div>
      </div>
    </div>
  );
}
