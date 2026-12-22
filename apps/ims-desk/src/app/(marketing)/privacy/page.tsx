// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * `/privacy` (05-security-privacy.md §4; S18 packet point 4): the
 * processor/fiduciary split, the sub-processor table and the WhatsApp link
 * disclosure, in plain language. Copy lives in `../legal.ts`.
 */
import type { Metadata } from "next";
import { LegalSections, TemplateNotice } from "../LegalSections";
import { GRIEVANCE, PRIVACY_INTRO, PRIVACY_SECTIONS, SUB_PROCESSORS } from "../legal";

export const metadata: Metadata = { title: "Privacy — IMS Desk" };

export default function PrivacyPage() {
  return (
    <>
      <section className="mk-section" style={{ marginTop: 0, paddingTop: 0, borderTop: "none" }}>
        <h1>Privacy</h1>
        <TemplateNotice />
        {PRIVACY_INTRO.map((p) => (
          <p key={p}>{p}</p>
        ))}
      </section>

      <LegalSections sections={PRIVACY_SECTIONS} />

      <section id="sub-processors" className="mk-section">
        <h2>Sub-processors</h2>
        <p>The services that handle data on our behalf, what each can hold, and where.</p>
        <table className="mk-compare-table">
          <thead>
            <tr>
              <th>Sub-processor</th>
              <th>Role</th>
              <th>Data it can hold</th>
              <th>Region</th>
            </tr>
          </thead>
          <tbody>
            {SUB_PROCESSORS.map((s) => (
              <tr key={s.name}>
                <td>{s.name}</td>
                <td>{s.role}</td>
                <td>{s.holds}</td>
                <td>{s.region}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section id="grievance" className="mk-section">
        <h2>{GRIEVANCE.heading}</h2>
        <p>{GRIEVANCE.text}</p>
        {GRIEVANCE.address ? (
          <p>
            <a href={`mailto:${GRIEVANCE.address}`}>{GRIEVANCE.address}</a>
          </p>
        ) : (
          <p className="mk-footnote">{GRIEVANCE.addressPending}</p>
        )}
      </section>
    </>
  );
}
