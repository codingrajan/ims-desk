// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { LANDING_HERO } from "@/ui/marketing/copy";
import Link from "next/link";

/** Landing page. Copy lives in `src/ui/marketing/copy.ts`; no analytics, no third-party scripts. */
export default function LandingPage() {
  return (
    <section className="mk-hero">
      <h1>{LANDING_HERO.headline}</h1>
      <p>{LANDING_HERO.sub}</p>
      <div className="mk-hero-ctas">
        <Link href="/dashboard" className="btn-primary mk-cta">
          {LANDING_HERO.primaryCta}
        </Link>
        <span className="mk-hero-cta-note">({LANDING_HERO.primaryCtaNote})</span>
      </div>
      <p className="mk-hero-secondary">{LANDING_HERO.caution}</p>
    </section>
  );
}
