// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { type LegalSection, PENDING_LEGAL_REVIEW, TEMPLATE_NOTICE } from "./legal";

/** The notice that this copy is a template, shown at the top of both pages. */
export function TemplateNotice() {
  return (
    <p className="mk-footnote" data-testid="template-notice">
      {TEMPLATE_NOTICE}
    </p>
  );
}

/** One `/privacy` or `/terms` section; a pending-review section carries the visible marker. */
export function LegalSections({ sections }: { sections: LegalSection[] }) {
  return (
    <>
      {sections.map((s) => (
        <section key={s.id} id={s.id} className="mk-section">
          <h2>{s.heading}</h2>
          {s.pendingLegalReview ? (
            <p className="mk-footnote" data-testid="pending-legal-review">
              {PENDING_LEGAL_REVIEW}
            </p>
          ) : null}
          {s.paragraphs.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </section>
      ))}
    </>
  );
}
