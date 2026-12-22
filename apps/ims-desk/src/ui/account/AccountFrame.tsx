// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The frame for sign-up and sign-in: one narrow column, the product name
 * over a strong rule, and — in local mode — the label that says where the
 * data lives.
 */
import { LOCAL_MODE_LABEL, authMode } from "@/auth/config";
import "./account.css";

export function ModeLabel() {
  if (authMode !== "local") return null;
  return (
    <span className="mode-label" data-testid="local-mode-label">
      {LOCAL_MODE_LABEL}
    </span>
  );
}

export function AccountFrame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="acct-page">
      <div className="acct-panel">
        <div className="acct-brand">
          IMS Desk
          <span>GST IMS worklist for CA firms</span>
        </div>
        <ModeLabel />
        <h1 className="section-title">{title}</h1>
        {children}
      </div>
    </main>
  );
}
