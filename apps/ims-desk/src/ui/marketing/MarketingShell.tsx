// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/** Public-page chrome: the app's own tokens, a simple header, and a footer with the legal links. */
import Link from "next/link";
import "./marketing.css";

export function MarketingShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="mk-shell">
      <header className="mk-header">
        <Link href="/" className="mk-brand">
          IMS Desk
        </Link>
        <nav aria-label="Marketing">
          <Link href="/login">Sign in</Link>
          <Link href="/signup" className="btn-primary mk-cta">
            Create a firm
          </Link>
        </nav>
      </header>
      <main className="mk-main">{children}</main>
      <footer className="mk-footer">
        <span>IMS Desk · © 2026 Rajan Agarwal · Apache-2.0</span>
        <nav aria-label="Legal">
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
        </nav>
      </footer>
    </div>
  );
}
