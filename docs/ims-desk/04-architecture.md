# IMS Desk — architecture (v1)

> **Read this first.** This is the working spec by [Rajan Agarwal](https://github.com/codingrajan), published so the code
> comments make sense. It describes the intended product, so parts of it were never built, including backups and
> some tests, and outside services such as payments were never tried for real. The [README](../../README.md) says what exists. Codes such as `D-028`, and files that are not in this
> repository, are explained in [REFERENCE-CODES.md](../REFERENCE-CODES.md).

Binding inputs: `01-prd.md` (+ round-2 amendments), `02-ux.md`, `03-design-system.md`, `docs/shared/kernel-approvals.md` (frozen), `stack.md`, D-004/005/006/008/021/028. Mockups in `design/ims-desk/mockups/` are the visual contract.

## 1. Context

**Actors:** CA-firm staff (authenticated; one tenant = one firm). No external/zero-login users in v1.
**External systems:** GST portal (manual file downloads by the CA — never called by us), GSTN IMS Offline Tool (consumes our exported JSON — mechanism verified in M1), Razorpay (subscriptions + webhooks), Resend (transactional + weekly digest), Sentry.
**Files in:** purchase-register CSV/XLSX (Tally/Busy/Zoho exports); portal IMS-dashboard JSON (pre-14th) or GSTR-2B JSON (post-generation) — date-aware slot per D-021.
**Files out:** offline-tool actions JSON; audit/chase CSV; Table-4 tie-out (screen + print CSS).

## 2. Containers

```
Browser (Next.js App Router, client-heavy)          Supabase (free tier)
├── UI (React + Tailwind + restyled shadcn)         ├── Postgres + RLS (all product tables)
├── Web worker: parse + match engine (pure TS)      ├── Auth (email+password / OTP)
└── Exporters (offline JSON, CSV — client-side)     └── (no storage bucket in v1 — see §4 raw-file rule)

Vercel                                              Resend
├── Hosting + route handlers (webhooks only;        └── digests + notices
│   function region pinned bom1 — D-034)
└── Cron: clock engine tick, weekly digest, keep-alive ping
```

Rule (D-005): parsing, matching, classification, and export generation run **in the browser** (worker). The server persists normalized rows and state, enforces tenancy, takes webhooks, and runs clocks. No resident server, no queue, no ETL.

## 3. Components

- **`engine/` (pure TS, zero DOM/IO — the unit-test surface):** CSV/XLSX readers (via `papaparse`/`xlsx` in the worker shell, not in engine core); register normalizer (mapping application, per-source presets); portal-JSON normalizer (IMS vs 2B schema detection, version guard); **GSTIN checksum validator** (D-028); classifier (doc type, RCM/import/ISD exclusion, exempt match-but-never-chase; **IMS filing-status guard (D-043):** a record the supplier has *saved* but not *filed* in GSTR-1/IFF is classified `in-IMS-unfiled` — matched for figures, never bulk-acceptable, kept on the chase list as "saved, not filed — chase for filing by the 11th", because only filed records flow into 2B; the filing-status field is captured from the pre-2B IMS-dashboard download at S1, and if the download exposes none, every pre-14th IMS record is treated as unfiled for chase purposes and the post-14th 2B is the truth); matcher (keys + tolerances + rule-trace strings; header totals AND per-rate line comparison — multi-rate and rate-split mismatches are first-class per D-032); bucket assigner (matched / mismatched incl. head-mismatch / not-filed / in-IMS-only / cross-period); action gater (per-doc-type pend rules incl. one-period CN pending); tie-out calculator (full 4A ladder; rule-37A slot is an input, never computed); offline-JSON serializer.
- **`kernel/` (in-app until proofline triggers extraction — kernel doc §6):** state machine executor, audit-event writer (hash chain via Postgres trigger; client sends action, DB seals it), clock definitions.
- **UI feature slices:** dashboard, import (slots + mapping wizard), worklist (two-sided grid — **rendering strategy:** windowed virtualization over *records*, each record the `vals` + `trace` `<tr>` pair rendered as one `<tbody>`, never over individual rows, so a trace line can never be windowed apart from its figures; row heights are measured, not assumed — 50px with the identity chip line, ~68px for two-line supplier names (D-028) — so the windower keeps a per-record measured-height cache with a running offset table rather than a fixed item size, re-measured on font load and on the compact toggle; the three frozen identity columns (select · supplier · doc type) are `position: sticky` inside the horizontal scroll container and live **outside** the windower's vertical transform, so they cannot desynchronise from the body; selection is a `Set` keyed by document id, not row index, so it survives sort, filter, window recycling and select-all; the horizontal budget at 1366px is 121px (1295px grid − 1174px main column after the 192px nav), confined to `.grid-scroll` — the page body never scrolls sideways; windowing engages above ~200 records, and the target is <100ms from filter/sort change to painted grid at 500 records, asserted in the S8 Playwright path), chase, export, history, clients/settings/billing. Keyboard bindings live in the worklist slice (j/k/a/r/p/x).
- **Route handlers (server, minimal):** `/api/razorpay/webhook` (signature-verified, idempotent by event id), `/api/health`, `/api/cron/*` (Vercel cron entry points, secret-gated).

## 4. Data model (tables → migration 0001; RLS on every table)

```
firms(id, name, created_at)
members(user_id, firm_id, role 'admin'|'staff')                 -- role gate: billing/settings admin-only
clients(id, firm_id, name, gstin, source_preset, qrmp bool, state_code, contact_defaults jsonb)
mappings(id, firm_id, client_id, source_preset, columns jsonb, updated_at)          -- D-008
supplier_contacts(id, firm_id, client_id, gstin, name, phone, email)                -- chase book
periods(id, firm_id, client_id, tax_period 'YYYY-MM', cycle 'monthly'|'qrmp',
        status 'not_started'|'in_progress'|'exported'|'done', clock jsonb)
import_batches(id, period_id, kind 'register'|'ims'|'2b', row_counts jsonb,
               error_report jsonb, source_fingerprint text, created_at)
documents(id, period_id, doc_type, supplier_gstin, supplier_name, invoice_no, invoice_no_norm,
          doc_date, eligibility text, classification text,   -- excluded-rcm|excluded-import|excluded-isd|exempt|matchable
          bucket text, rule_trace text,
          state text default 'open',                    -- open|accepted|rejected|pending|deemed  (kernel mapping)
          state_meta jsonb, carried_from uuid null,
          current_version_id uuid not null)             -- → document_versions; decided state binds to THIS version (D-031)
document_versions(id, document_id, seq int,             -- 1..n; new version on changed re-import (GSTR-1A) or reopen
          supersedes_version_id uuid null,              -- kernel supersession (D-031); a decided version is never mutated
          source_batch_id uuid, created_at)
document_lines(id, version_id, side text,               -- 'books'|'ims' — rate-wise tax lines (D-032): one row per rate per side
          rate numeric, taxable numeric, igst numeric, cgst numeric, sgst numeric, cess numeric,
          pos text, itc_flag text)                      -- typed numeric columns, NOT jsonb — row size is a budget (D-033)
audit_events(...)                                       -- kernel schema VERBATIM (kernel doc §4; frozen)
clocks(...)                                             -- kernel schema §5
exports(id, period_id, kind 'offline_json'|'csv', action_counts jsonb, content_hash, created_at)
tieout_inputs(period_id, rule37a_amount numeric null, entered_by, entered_at)       -- the CA-entered line, audited
subscriptions(firm_id, razorpay_sub_id, status, trial_ends_at, current_period_end)
webhook_events(event_id text pk, provider, received_at, payload_hash, processed_at null)  -- Razorpay replay control (D-043)
invites(id, firm_id, email, role, token_hash, expires_at, accepted_at null)               -- tenancy: the only way a second member arrives
deletion_log(id, firm_id_was uuid, firm_name_was text, requested_by text, deleted_at)   -- survives the firm cascade (05 §3); no payload, no RLS-readable content
```

- **RLS pattern (every table):** `firm_id = (select firm_id from members where user_id = auth.uid())` — via a `security definer` helper function `auth_firm_id()` to keep policies one-line and index-friendly. Members table is the only table keyed by `user_id`. Write policies additionally check `role` where admin-gated.
- **Indexes:** `documents(period_id, bucket)`, `documents(period_id, state)`, `documents(supplier_gstin, period_id)`, `document_versions(document_id, seq)` (unique), `document_lines(version_id)`, `audit_events(subject_id, seq)` (unique, from kernel), `periods(firm_id, tax_period)`.
- **Raw-file rule (privacy + free tier):** original uploads are parsed in the browser and **never persisted** — only normalized rows land in `documents`, plus a `source_fingerprint` (sha256) per batch for re-import idempotency. DPDP posture and the 500MB free-tier budget both hinge on this; `05-security-privacy.md` owns the statement. Capacity (measured, not estimated — E-7): the pre-D-032 single-row shape measured **204 MB/firm-year** for `documents` alone at 144k rows (PostgreSQL 16.14). The ruled shape above (typed lines, no per-side jsonb) is budgeted at **≤ 250 MB/firm-year** for `documents` + `document_versions` + `document_lines` + `audit_events` on the **named fixture** (D-043): 30 clients × 400 documents × 12 months, one version each, 1 rate × 2 sides, realistic text weight (31-char supplier name, 79-char rule trace, populated `state_meta`), the five indexes below — measured 188.1 MB for the three document tables on PostgreSQL 16.14, plus a computed 60 MB audit allowance. Re-measured on this fixture by the `migration-probe` method as an M1 exit item; a miss is the spend escalation D-033 names; actuals watermarked in the weekly digest.
- **Immutability:** `audit_events` append-only (no update/delete grants + trigger hash chain). `documents.state` transitions only via the kernel RPC (`security definer` function `apply_action(doc_id, action, reason)`) which validates the per-doc-type gate server-side and writes the audit row in the same transaction — the browser never writes `state` directly.
- **Tenancy bootstrap (D-043):** a firm is created only by the `security definer` RPC `create_firm(firm_name)`, which inserts the `firms` row and the caller's `members` row as `admin` in one transaction — the only path that mints a tenant, so no state exists where a user has no firm or a firm has no admin; `authenticated` holds no direct `insert` on `firms` or `members`. Every later member arrives through `invites` (token hash, expiry, single accept), issued and revoked admin-only under the same `auth_role()` gate.

## 5. Core-loop sequence (M1 Playwright path)

```
Import:  UI → worker.parse(file, mapping) → validation report → UI confirm
         → supabase.rpc('ingest_batch', rows[]) → documents upserted (fingerprint-idempotent)
Match:   worker.match(register_rows, portal_rows) runs BEFORE ingest — buckets/traces computed client-side,
         persisted with the rows (matching is deterministic; server stores results, never recomputes)
Decide:  UI action → rpc('apply_action') → state + audit_event (one txn) → optimistic UI, revert on error
Chase:   UI reads not-filed aggregation (view: chase_summary) + supplier_contacts → wa.me/copy (no server)
Export:  worker.serialize(actions) → file download; rpc('record_export', counts, hash)
Deemed:  Vercel cron (daily 15:00 IST) → for periods past 2B-generation date: rpc bulk 'deem' transitions
         (actor system:deemed) — date from period.clock, QRMP-aware (D-021)
```

Re-import mid-period (GSTR-1A amendments): same `ingest_batch` — a changed document gains a **new `document_versions` row carrying `supersedes_version_id`** (kernel supersession, D-031; the decided version is never edited), flags `changed after action`.

## 6. Integrations

- **Razorpay:** Checkout for subscription create (client) → webhook `subscription.activated/charged/halted` updates `subscriptions` (idempotent on event id, signature verified). Trial logic is ours (cycle-anchored per D-037: free through first completed export, or 45 days, whichever first — the export audit event is the trigger); no card up front.
- **Resend:** T-3 digest (per firm: clients with unactioned docs), weekly builder digest, billing notices. All templated server-side in cron handlers; no client-triggered email in v1.
- **Sentry:** browser + route handlers. `/api/health`: DB ping + last-cron-stamp.

## 7. ADRs and open risks

D-004 (SQL migrations + generated types) · D-005 (client-side engine) · D-006/D-021 (buckets) · D-008 (saved mappings) · D-028 (law/token closeout) · D-031/D-032/D-033 (versions + rate-wise lines + row budget). **Migration note (D-032):** the schema above post-dates the verified `0001_init.sql`; the execution session revises the migration set (amend 0001 pre-deploy or add 0002 — its call), re-proves the Stage-0B properties, and re-ties the fixtures with multi-rate cases. This document is the binding shape; SQL is not edited by hand. **Controls the revision must also carry (D-043, from round 2):** `audit_events_seal()` with a pinned `search_path` and schema-qualified references; `alter default privileges … revoke` for `anon` and `authenticated` so a later migration cannot re-grant; no client `delete` on `periods` — the admin-only audited `delete_period` RPC (`05` §3); `webhook_events(event_id pk, received_at, payload_hash)` behind the Razorpay replay control; `invites` + a `create_firm` RPC so tenancy has a bootstrap. `migration-probe` is the proof: red on `0001`, green on the revision, before S1. **Top build risk (unchanged from PRD):** offline-tool JSON schema — M1 session 1 captures the real schema from the GSTN macro tool and round-trips it; the serializer is written against fixtures until then and everything downstream of `exports` carries the synthetic label. **Second risk:** register variance — sessions 1–5 run the engine against real CA files (human gate 2). Deemed-clock legal dates (14th vs recompute window) confirmed against the advisory before M2 (open question #4).
