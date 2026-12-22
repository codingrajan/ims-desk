// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Copy for `/privacy` and `/terms` (S18 packet point 4; 05-security-privacy.md
 * §3, §4, §5, §7). Plain language, not template legalese (05 §4).
 *
 * Nothing here answers a legal question as fact. Where 05 depends on the
 * open CA/legal consult (05 §Judgment 1–2, D-052), the page states the more
 * protective position and marks it PENDING_LEGAL_REVIEW. The sub-processor
 * rows are 05 §4's table; `legal.test.ts` reads that table from the doc and
 * fails if the two drift.
 *
 * The grievance address is not published yet: 05 §4 names "the builder's"
 * email, and no address has been supplied to this repo. The page says it is
 * "published before launch" rather than inventing one or pointing at a dead
 * address (verification.md §9: PARKED, human input; S18b item 2).
 *
 * S18b (role-6 consultation, docs/ims-desk/evidence/m2/role6-consultation.md):
 * the backup path is described as built (a GitHub-hosted runner outside
 * India streams the dump through memory and encrypts it before writing,
 * findings 8a/8b); retention covers pending/halted subscriptions, the
 * scheduled purge, members' sign-in accounts and backup expiry (2a–2d); the
 * surviving deletion record is described as it is (3a); Sentry copy claims
 * only what `src/obs/sentry.ts` does (7a); the fiduciary lines carry the
 * pending marker on both pages, and account data names its fiduciary (1a/1b).
 */

export const PENDING_LEGAL_REVIEW = "Pending legal review";

/** Shown first on /privacy and /terms: this repository does not run a service. */
export const TEMPLATE_NOTICE =
  "Template text, not a live policy. It describes one planned hosted setup, including backups that this repository does not contain. Whoever runs a deployment must replace it with their own reviewed text and contact address.";

export interface LegalSection {
  id: string;
  heading: string;
  paragraphs: string[];
  /** True when the section's position depends on the open CA/legal consult. */
  pendingLegalReview?: boolean;
}

export interface SubProcessor {
  name: string;
  role: string;
  holds: string;
  region: string;
}

/** 05 §4 "Sub-processors", row for row (seven rows since S18b). */
export const SUB_PROCESSORS: SubProcessor[] = [
  {
    name: "Supabase",
    role: "Database and sign-in",
    holds: "All product data",
    region: "ap-south-1 (Mumbai)",
  },
  {
    name: "Vercel",
    role: "Hosting, server functions, scheduled jobs",
    holds: "Request metadata in transit; no invoice rows at rest",
    region: "Functions pinned to bom1 (Mumbai)",
  },
  {
    name: "Razorpay",
    role: "Subscriptions",
    holds: "Billing identity; no product data",
    region: "India",
  },
  {
    name: "Resend",
    role: "Email",
    holds: "Recipient addresses; digest contents (client names and counts)",
    region: "International",
  },
  {
    name: "Sentry",
    role: "Error monitoring",
    holds:
      "Stripped error events: no request bodies or invoice rows; quoted values, GSTINs, email addresses and numbers in error text and page addresses are redacted",
    region: "International",
  },
  {
    name: "GitHub",
    role: "Build pipeline; runs the nightly backup job",
    holds:
      "The nightly database copy passes through its job's memory unencrypted and is encrypted there before it is written anywhere; it keeps no copy and never holds the key to decrypt one",
    region: "International",
  },
  {
    name: "Cloudflare (R2)",
    role: "Stores the encrypted backups (30 days)",
    holds: "Encrypted database backups only; it does not hold the key to decrypt them",
    region: "International",
  },
];

/**
 * Rows beyond 05 §4's table, each with its source. Empty since S18b: 05 §4
 * gained the Cloudflare (R2) row (D-043 backup target; D-058 doc sync).
 */
export const SUB_PROCESSORS_BEYOND_SPEC: Record<string, string> = {};

export const PRIVACY_INTRO = [
  "This page explains what IMS Desk does with the data your firm puts into it, who is responsible for what, and where that data goes.",
  `It is a working draft. Where the right answer depends on legal advice we have not yet received, we say which way we have leaned (always the more protective way for you and your clients) and mark it "${PENDING_LEGAL_REVIEW}".`,
];

export const PRIVACY_SECTIONS: LegalSection[] = [
  {
    id: "roles",
    heading: "Who is responsible for what",
    pendingLegalReview: true,
    paragraphs: [
      "Your firm decides to collect and work with your clients' GST data: their GSTINs, their suppliers' names and invoices. You did that before IMS Desk existed, and you decide what goes into it. Under India's Digital Personal Data Protection Act, 2023, we treat your firm as the Data Fiduciary for that data.",
      "IMS Desk is the Data Processor. We process your clients' data only on your firm's instructions and only to reconcile it. We have no relationship with your clients and do not contact them.",
      "Your own account details (your name and email address) are something you give us so that we can run your account. We use them for that and for the emails the product sends you. For your own account details, IMS Desk is the Data Fiduciary.",
      "This split of roles, and the legal basis we rely on for your account details, are our reading of the Act. They are to be confirmed by a CA/legal consult.",
    ],
  },
  {
    id: "what-we-hold",
    heading: "What we hold, and what we never hold",
    paragraphs: [
      "We never receive your raw files. The purchase register and the portal JSON you import are read inside your browser and then discarded. Only the normalised rows we need (supplier GSTIN and name, invoice number, dates, amounts, match state) and a fingerprint of the file, used to spot a re-import, reach our database. There is no file storage in the product at all.",
      "A supplier's GSTIN can identify a natural person when the supplier is a proprietorship or partnership, so we treat supplier names, GSTINs, contacts and your client list as personal data.",
      "Every accept, reject, pend and deemed-acceptance is written to an audit log that is hash-chained inside our database. That makes tampering detectable within our database. It is not notarised: there is no outside timestamp authority behind it.",
    ],
  },
  {
    id: "no-secondary-use",
    heading: "What we do not do",
    paragraphs: [
      "No secondary use: we do not analyse the content of your clients' invoices for any purpose other than your reconciliation, and we do not sell or share it.",
      "No card data: payments go through Razorpay's own checkout. Your card, UPI or net-banking details never reach IMS Desk.",
    ],
  },
  {
    id: "where",
    heading: "Where your data lives, and what leaves India",
    pendingLegalReview: true,
    paragraphs: [
      "The database is in Supabase's Mumbai region and our server functions run in Mumbai, so invoice rows travel only between your browser and that database.",
      "Three things do leave India. Nightly database backups: a job run by GitHub outside India copies the database over an encrypted connection and encrypts the copy in the job's memory before it is written anywhere, so GitHub's job briefly processes your data unencrypted, and only the encrypted copy is stored (in Cloudflare R2). The decryption key is held offline and never by GitHub or Cloudflare. Email metadata: the addresses we send to, and the client names and counts in summary emails, never invoice rows. And error reports, stripped of request bodies and row data before they are sent; quoted values, GSTINs, email addresses and numbers in the error text and the page address are redacted, but a name that appears unquoted in an error message may not be.",
      "Whether the backup transfer, including the job's brief unencrypted handling outside India, needs anything more under the Act is to be confirmed by the same consult.",
    ],
  },
  {
    id: "whatsapp",
    heading: "WhatsApp chase links",
    paragraphs: [
      "The chase screen's WhatsApp button opens a wa.me link, which is a redirect run by Meta (WhatsApp's owner). Today that link carries only the supplier's phone number: you copy the chase message and paste it yourself, and IMS Desk never sends a message.",
      "If we add a one-click link with the message already filled in, the message text (supplier name, invoice count, your client's GSTIN, the dates) would travel inside that link and could be kept in your browser history or in the logs of services it passes through. The same text reaches WhatsApp anyway when you send it. We will update this page before that change ships, and the copy-text button will remain as the path that puts nothing in a link.",
    ],
  },
  {
    id: "retention",
    heading: "How long we keep it",
    pendingLegalReview: true,
    paragraphs: [
      "For as long as your firm has an active subscription or trial.",
      "When a subscription is cancelled, or a trial ends without converting, your firm gets 90 days of read-only access to export its data (documents, chase log, audit trail) or to reactivate. A subscription whose payments fail and are not recovered (Razorpay marks it pending or halted) is treated as cancelled from its last payment event, so the same 90 days apply.",
      "After those 90 days a scheduled job permanently deletes the firm and everything in it, including the sign-in accounts (email address and password) of its members who belong to no other firm. Encrypted backups made before the deletion still contain the deleted data, unreadable without our offline key, until they expire, within 30 days.",
      "Your firm's admin can have the firm's data deleted sooner. Deletion is admin-only and confirmed by typing the firm name; until the settings control for it ships, write to the grievance contact below, which is published before launch. One record survives any deletion: that it happened, when, how many rows of each kind were removed, and who asked, kept as an account id (or \"the retention job\"), never a name or email address. It holds no firm name and none of the deleted content. How long that record is kept is to be confirmed by the consult.",
      "We do not keep your data for eight years. GST record-keeping is your firm's and your clients' duty for their own books, and our copy is a working copy. The 90-day window and this reading are to be confirmed by the consult.",
    ],
  },
  {
    id: "breach",
    heading: "If something goes wrong",
    paragraphs: [
      "Our own target is 72 hours from detecting a breach to working out which firms and rows are affected and emailing every affected firm's admins with what leaked, when, and what we are doing, so your firm can meet its own obligations to its clients.",
      "That is our operational target. We do not claim it satisfies any regulator's deadline; the Data Protection Board's rules were still being settled when this was written.",
    ],
  },
];

export const GRIEVANCE = {
  heading: "Grievances and questions",
  text: "Write to the named address below and you will get a reply within 5 business days. IMS Desk is run by one person, so it is a person's inbox, not a ticketing system.",
  address: null as string | null,
  addressPending:
    "Published before launch: the address has not been published yet, and it will appear here before the service opens to firms.",
};

export const TERMS_INTRO = [
  "These terms cover your firm's use of IMS Desk. They are a working draft.",
  `The parts that need a lawyer (liability, governing law, disputes) are not written yet and are marked "${PENDING_LEGAL_REVIEW}". Until they are, we make no promise on those points that is not stated below.`,
];

export const TERMS_SECTIONS: LegalSection[] = [
  {
    id: "service",
    heading: "What IMS Desk is",
    paragraphs: [
      "A worklist for reconciling your clients' purchase registers against the GST portal's IMS data: match, decide accept, reject or pend, chase suppliers, and export a file meant for the GST offline tool (format unverified).",
      "IMS Desk does not file anything or upload anything to the GST portal for you. You review the export and upload it yourself, and the filing stays your firm's professional responsibility.",
    ],
  },
  {
    id: "your-side",
    heading: "Your side",
    pendingLegalReview: true,
    paragraphs: [
      "You confirm your firm is entitled to put its clients' data into IMS Desk for reconciliation. We treat your firm as the Data Fiduciary for that data, and IMS Desk as its Data Processor; for your own account details, IMS Desk is the Data Fiduciary (see the privacy page). This reading is pending legal review.",
      "Keep your sign-in details to yourself. Admins control who is a member of the firm and can remove members.",
    ],
  },
  {
    id: "our-side",
    heading: "Our side",
    paragraphs: [
      "We process your clients' data only to run the reconciliation you ask for, never for anything else. We delete it when you tell us to, or on the schedule on the privacy page. We tell your firm's admins about a breach as the privacy page describes.",
      "The audit trail is tamper-evident within our database, not notarised. If you need court-grade timestamping, IMS Desk does not provide it.",
    ],
  },
  {
    id: "payment",
    heading: "Payment and cancellation",
    paragraphs: [
      "Subscriptions are billed through Razorpay, which handles all card, UPI and net-banking details.",
      "You can cancel at any time. After cancelling, your firm has 90 days of read-only access to export its data, then the firm's data is deleted, as the privacy page describes.",
    ],
  },
  {
    id: "pending",
    heading: "Liability, governing law and disputes",
    pendingLegalReview: true,
    paragraphs: [
      "Not yet written. These clauses need legal advice that has not been taken yet; they will be published on this page when they are.",
    ],
  },
];
