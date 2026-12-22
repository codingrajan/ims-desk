// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * `/privacy` and `/terms` copy held to 05-security-privacy.md: the
 * sub-processor table is read from the doc itself (§4) and must match the
 * page row for row; the §4 statements the packet names are present; every
 * section that depends on the open legal consult carries the marker.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  GRIEVANCE,
  PENDING_LEGAL_REVIEW,
  PRIVACY_INTRO,
  PRIVACY_SECTIONS,
  SUB_PROCESSORS,
  SUB_PROCESSORS_BEYOND_SPEC,
  TERMS_SECTIONS,
} from "./legal";

const SPEC = path.resolve(__dirname, "../../../../../docs/ims-desk/05-security-privacy.md");

/** The rows of 05 §4's sub-processor table: `| Name | role | data | region |`. */
function specSubProcessors(): string[][] {
  const text = readFileSync(SPEC, "utf8");
  const start = text.indexOf("**Sub-processors");
  const end = text.indexOf("\n\n", text.indexOf("| Supabase", start));
  return text
    .slice(start, end)
    .split("\n")
    .filter((l) => /^\s*\|/.test(l) && !/^\s*\|\s*(Sub-processor|---)/.test(l))
    .map((l) =>
      l
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim()),
    );
}

const all = (sections: typeof PRIVACY_SECTIONS) =>
  sections.flatMap((s) => [s.heading, ...s.paragraphs]).join("\n");

describe("/privacy sub-processor table", () => {
  it("names 05 §4's sub-processors in order, then only the sourced extras", () => {
    const spec = specSubProcessors();
    expect(spec.map((r) => r[0])).toEqual([
      "Supabase",
      "Vercel",
      "Razorpay",
      "Resend",
      "Sentry",
      "GitHub",
      "Cloudflare (R2)",
    ]);
    expect(SUB_PROCESSORS.map((s) => s.name)).toEqual([
      ...spec.map((r) => r[0]),
      ...Object.keys(SUB_PROCESSORS_BEYOND_SPEC),
    ]);
  });

  it("each 05 §4 row's region agrees with the doc", () => {
    const spec = specSubProcessors();
    SUB_PROCESSORS.slice(0, spec.length).forEach((s, i) => {
      const docRegion = spec[i]?.[3] ?? "";
      const key = /Mumbai|bom1|India|international/i.exec(docRegion)?.[0]?.toLowerCase();
      expect(key, `${s.name}: doc region "${docRegion}"`).toBeTruthy();
      expect(s.region.toLowerCase()).toContain(
        key === "international" ? "international" : (key as string),
      );
    });
  });
});

describe("/privacy statements (05 §4)", () => {
  const text = all(PRIVACY_SECTIONS);
  it("states the fiduciary/processor split", () => {
    expect(text).toMatch(/your firm as the Data Fiduciary/);
    expect(text).toMatch(/IMS Desk is the Data Processor/);
  });
  it("discloses the wa.me mechanism and the copy-text path", () => {
    expect(text).toMatch(/wa\.me/);
    expect(text).toMatch(/Meta/);
    expect(text).toMatch(/copy/i);
  });
  it("says raw files are never received and what leaves India", () => {
    expect(text).toMatch(/never receive your raw files/);
    expect(text).toMatch(/leave India/);
  });
  it("marks every consult-dependent section, and says so in the intro", () => {
    for (const id of ["roles", "where", "retention"]) {
      expect(PRIVACY_SECTIONS.find((s) => s.id === id)?.pendingLegalReview, id).toBe(true);
    }
    expect(TERMS_SECTIONS.find((s) => s.id === "pending")?.pendingLegalReview).toBe(true);
    expect(PRIVACY_INTRO.join(" ")).toContain(PENDING_LEGAL_REVIEW);
  });
  it("grievance: 5 business days stated; no address invented", () => {
    expect(GRIEVANCE.text).toMatch(/5 business days/);
    expect(GRIEVANCE.address).toBeNull();
  });
});

/** S18b items 1, 2, 3, 8, 10 — role-6 findings 1a/1b, 2a–2d, 3a, 7a, 8a, 10a. */
describe("/privacy and /terms say what the system does (S18b)", () => {
  const privacy = all(PRIVACY_SECTIONS);
  const section = (id: string) =>
    PRIVACY_SECTIONS.find((s) => s.id === id)?.paragraphs.join("\n") ?? "";
  const everything = [
    privacy,
    all(TERMS_SECTIONS),
    ...SUB_PROCESSORS.map((s) => `${s.role} ${s.holds}`),
    GRIEVANCE.text,
    GRIEVANCE.addressPending,
  ].join("\n");

  it("1a/1b: /terms hedges the fiduciary line; account data names IMS Desk as fiduciary", () => {
    const yourSide = TERMS_SECTIONS.find((s) => s.id === "your-side");
    expect(yourSide?.pendingLegalReview).toBe(true);
    expect(yourSide?.paragraphs.join(" ")).toMatch(/We treat your firm as the Data Fiduciary/);
    expect(yourSide?.paragraphs.join(" ")).toMatch(/pending legal review/i);
    expect(everything).not.toMatch(/Your firm is the Data Fiduciary/);
    expect(section("roles")).toMatch(
      /For your own account details, IMS Desk is the Data Fiduciary/,
    );
  });

  it("8a: the backup job runs outside India and handles the dump unencrypted in memory", () => {
    const where = section("where");
    expect(where).toMatch(/GitHub outside India/);
    expect(where).toMatch(/unencrypted/);
    expect(where).toMatch(/before it is written anywhere/);
    expect(everything).not.toMatch(/encrypted before they leave/);
    expect(everything).not.toMatch(/ciphertext only/i);
  });

  it("7a: no 'no personal data' claim for error reports", () => {
    expect(everything).not.toMatch(/no personal data/i);
    expect(everything).not.toMatch(/stripped of [^.]*personal data/i);
  });

  it("2a–2d: pending/halted, the scheduled job, sign-in accounts, 30-day backup expiry", () => {
    const retention = section("retention");
    expect(retention).toMatch(/pending or halted/);
    expect(retention).toMatch(/scheduled job permanently deletes/);
    expect(retention).toMatch(/sign-in accounts/);
    expect(retention).toMatch(/within 30 days/);
  });

  it("3a: the surviving record is described as built — an id, no name or email", () => {
    const retention = section("retention");
    expect(retention).toMatch(/account id/);
    expect(retention).toMatch(/never a name or email address/);
    expect(retention).toMatch(/no firm name/);
    expect(retention).not.toMatch(/by whom/);
  });

  it("10a: the early-deletion contact reads 'published before launch', never a dead address", () => {
    expect(section("retention")).toMatch(/published before launch/);
    expect(GRIEVANCE.addressPending).toMatch(/^Published before launch/);
    expect(everything).not.toMatch(/grievance address below/);
  });
});
