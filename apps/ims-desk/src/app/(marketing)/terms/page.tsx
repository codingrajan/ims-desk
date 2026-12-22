// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * `/terms` (05-security-privacy.md §4, §5, §7; S18 packet point 4). Copy
 * lives in `../legal.ts`; the clauses that need a lawyer are marked pending
 * legal review rather than written.
 */
import type { Metadata } from "next";
import Link from "next/link";
import { LegalSections, TemplateNotice } from "../LegalSections";
import { TERMS_INTRO, TERMS_SECTIONS } from "../legal";

export const metadata: Metadata = { title: "Terms — IMS Desk" };

export default function TermsPage() {
  return (
    <>
      <section className="mk-section" style={{ marginTop: 0, paddingTop: 0, borderTop: "none" }}>
        <h1>Terms</h1>
        <TemplateNotice />
        {TERMS_INTRO.map((p) => (
          <p key={p}>{p}</p>
        ))}
        <p>
          See also: <Link href="/privacy">Privacy</Link>
        </p>
      </section>
      <LegalSections sections={TERMS_SECTIONS} />
    </>
  );
}
