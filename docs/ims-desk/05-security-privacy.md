# IMS Desk — security & privacy (v1)

> **Read this first.** This is the working spec by [Rajan Agarwal](https://github.com/codingrajan), published so the code
> comments make sense. It describes the intended product, so parts of it were never built, including backups and
> some tests, and outside services such as payments were never tried for real. The [README](../../README.md) says what exists. Codes such as `D-028`, and files that are not in this
> repository, are explained in [REFERENCE-CODES.md](../REFERENCE-CODES.md).

Binding inputs: `04-architecture.md` §4 (RLS pattern, raw-file rule, immutability — restated here, not re-derived), `01-prd.md`, `docs/shared/kernel-approvals.md` §4 (audit integrity, frozen), `docs/shared/stack.md`, `docs/shared/payments-and-mor.md`.

## 1. Auth model

- Supabase Auth, **email+password + email OTP only**. No OAuth/social login in v1 — one less consent surface, one less token to scope, and the buyer (a CA firm) has no expectation of "sign in with Google."
- Tenant = firm. A user's `firm_id` comes from `members`, never from a client-supplied header or claim.
- Session: Supabase's default httpOnly cookie session (SSR-aware via `@supabase/ssr`); no custom JWT handling. Refresh handled by the client library, not hand-rolled.
- Roles: `admin` | `staff`, both firm-scoped in `members.role`. **Billing and firm settings (Razorpay portal links, member invites, firm name/GSTIN) are admin-only**; reconciliation work (import/match/decide/chase/export) is unrestricted between admin and staff — F7 states no per-client permissions in v1, and this doc does not add any.
- Password reset and OTP delivery ride **Resend through Supabase Auth custom SMTP** (Supabase's built-in mailer is rate-limited and dev-only) — the Resend API key already held is the one SMTP secret (D-043). Sessions are **30-day rolling with refresh-token rotation**, so an OTP is a new-device or idle-expiry event, not a daily one; `06` §2 counts the volume.

## 2. Tenancy + RLS proofs

Pattern (04 §4, restated as the load-bearing control): a `security definer` helper resolves the caller's tenant once, so every policy is a one-line, index-friendly equality check.

```sql
create function auth_firm_id() returns uuid
language sql security definer stable
set search_path = ''          -- mandatory, see below
as $$
  select firm_id from public.members where user_id = (select auth.uid())
$$;
```

**`search_path` is part of the control, not a style detail.** Every policy in the
table below is a one-line equality against `auth_firm_id()`. A `security definer`
function with a mutable `search_path` resolves object names with the *caller's*
rules under the *owner's* privileges, so anyone able to create a `members` relation
in an earlier-resolving schema could choose the firm_id this function returns and
defeat all fourteen policies at once. Pin it empty and schema-qualify every object.
The same rule binds `apply_action`, `ingest_batch`, `record_export` and any other
`security definer` function added later.

**Table privileges must be revoked before they are granted.** Supabase projects ship
with `alter default privileges in schema public grant all on tables to postgres, anon,
authenticated, service_role`, so every table arrives with full insert/update/delete for
`authenticated` *before* the migration's own grant section runs — which would make the
"no `UPDATE` grant on `documents.state`" claim below simply false. Migration `0001`
therefore issues `revoke all on all tables in schema public from anon, authenticated;`
ahead of its grants. Verified by applying the migration with and without that line
against PostgreSQL 16: without it, `authenticated` holds writes on all 14 tables
including `audit_events`; with it, on exactly the six intended tables, and `anon` holds
nothing anywhere (`docs/ims-desk/evidence/stage-0b/scaffold-verification.md` §3).

Every table in `04-architecture.md` §4 carries a policy against `auth_firm_id()`. One table per row, no exceptions:

| Table | Policy | Notes |
|---|---|---|
| `firms` | `id = auth_firm_id()` | select only; no client insert/update |
| `members` | `firm_id = auth_firm_id()` | the one table keyed by `user_id`; write restricted to admin role |
| `clients` | `firm_id = auth_firm_id()` | |
| `mappings` | `firm_id = auth_firm_id()` | |
| `supplier_contacts` | `firm_id = auth_firm_id()` | |
| `periods` | `firm_id = auth_firm_id()` | |
| `import_batches` | `firm_id = (select firm_id from periods where periods.id = period_id)` | scoped via parent `periods` row, same helper underneath |
| `documents` | `firm_id = (select firm_id from periods where periods.id = period_id)` | write path is RPC-only (see below), not raw table grants |
| `document_versions` | via parent `documents` → `periods`, same helper underneath | D-031/D-032; writes only via `ingest_batch`/kernel RPC |
| `document_lines` | via parent `document_versions` → `documents` → `periods` | D-032; writes only via `ingest_batch` |
| `audit_events` | `tenant_id = auth_firm_id()` for select; **no insert/update/delete policy** — writes only via the kernel trigger | kernel schema verbatim, frozen |
| `clocks` | `tenant_id = auth_firm_id()` | select only; writes via cron service role |
| `exports` | `firm_id = (select firm_id from periods where periods.id = period_id)` | |
| `tieout_inputs` | `firm_id = (select firm_id from periods where periods.id = period_id)` | write path audited (CA-entered rule-37A figure): `0006` triggers stamp the caller and chain an `ims:tieout_input` audit event on every insert/update/delete (D-058) |
| `subscriptions` | `firm_id = auth_firm_id()` | select only; writes via webhook route (service role, never browser) |

**Written test contract (M2 exit requires this green, not just written):** for every table above, a pgTAP or Vitest-against-local-supabase test that:
1. Seeds two firms (A, B), one member each, one row of that table per firm.
2. Authenticates as firm A's member.
3. Asserts a `select *` returns only firm A's row — firm B's row is absent, not merely unreadable-by-error.
4. Where the table has a write path, asserts an `insert`/`update` targeting firm B's `firm_id` (or parent) is rejected.

File: `apps/ims-desk/tests/rls/*.test.ts`, one file per table, named `<table>.rls.test.ts`, run against a local `supabase start` instance in CI. "Tenant A cannot read tenant B" is not a design claim until this suite is green — it is the M2 gate item, not a nice-to-have (see §9).

**State transitions only via security-definer RPC.** The browser has no `UPDATE` grant on `documents.state`. `apply_action(doc_id, action, reason)` is `security definer`, validates the per-doc-type gate (F3) and tenancy (the doc's period must resolve to the caller's firm) inside the function body, and writes the audit row in the same transaction. Same pattern for `ingest_batch` (import) and `record_export`. This closes the obvious IDOR: even a client that forges a `doc_id` from another firm gets a tenancy check inside the RPC, not just an RLS row filter it might one day misconfigure around.

## 3. Data classification + retention

- **Classification:** invoice metadata (supplier GSTIN, name, invoice number, amounts, dates) is the client's business/financial data — not personal-sensitive data about an individual in the ordinary sense, but DPDP-relevant in one respect: a proprietorship or partnership GSTIN maps back to an identifiable natural person. Treat `documents`, `supplier_contacts`, and `clients` as containing personal data for DPDP purposes; treat amounts/buckets/state as business data with no independent personal-data status.
- **Raw uploads are never persisted — restated as the load-bearing privacy control (04 §4).** The purchase-register file and the portal JSON are parsed client-side in the worker and discarded; only normalized rows land in `documents`, plus a `source_fingerprint` (sha256) for re-import idempotency. This is not an optimization detail — it is the reason the DPDP posture in §4 is defensible (we never hold the CA's raw export, which may carry columns beyond what our schema captures) and the reason the 500MB Supabase free-tier budget survives a firm's first year. No code path may write the original file bytes to Postgres or any bucket. v1 ships with no storage bucket at all (04 §2) — there is nothing to accidentally retain. **Error monitoring sits inside this control (D-034):** browser Sentry runs with `sendDefaultPii: false`, Session Replay disabled, and a `beforeSend` that strips request/response bodies, breadcrumb data, and any parsed-row payload — a crash inside the parser must not carry register rows off-device. Engine/worker errors report message + stack only.
- **Retention: life of account + 90-day post-cancellation export window, then hard delete.** (The "retain 8 years to match GST record-keeping" instinct is wrong for us and is explicitly rejected: s.36 CGST Act's record-keeping duty is the *CA's/taxpayer's own books* obligation, not a duty IMS Desk inherits. Our copy is a working copy of already-filed, already-CA-held data — we are a processor, not the system of record — so 8-year retention would be pure liability with no corresponding legal duty.) Concretely:
  - Active subscription: data lives as long as the firm is a paying/trialing tenant.
  - **Payment failure (D-058, pending legal review):** a subscription Razorpay leaves `pending` or `halted` is treated as cancelled from its last event, so the same 90-day window opens (`0006` `retention_purge_due_at`); a later event on it pushes the window back.
  - **Trial lapse without conversion = cancellation for retention purposes (D-033):** the same 90-day read-only export window, then the same hard delete — a lapsed trial must not hold free-tier storage indefinitely. (Covered by the same CA/legal retention consult as the stance below.)
  - Cancellation: a 90-day window during which the firm can export (CSV: documents, chase log, audit trail per period) and reactivate. Read-only after day 0 of cancellation — no new imports/actions.
  - Day 90: hard delete, cascading `firms → members, clients, mappings, supplier_contacts, periods → import_batches, documents, exports, tieout_inputs; audit_events; clocks; subscriptions`, then the members' `auth.users` rows (email, password hash) for every member who belongs to no other firm (`0006`, D-058). The job is `/api/cron/purge` (daily `vercel.json` cron, `CRON_SECRET`-gated, service role) calling `purge_expired_firm` for each firm `purge_due_firms()` lists; the database re-checks the window.
  - Encrypted backups taken before the deletion still hold the deleted firm, as ciphertext, until they expire (30 days — an R2 lifecycle rule, a human step recorded in `docs/ims-desk/evidence/m2/backup-setup.md`). `/privacy` says so.
- **Deletion path:** firm-initiated (settings → "delete firm data"), admin-only, double-confirmed (type firm name). Full cascade per above. **Period deletion is the same class (D-043):** no client role holds `delete` on `periods`; the only path is an admin-only, double-confirmed `delete_period` security-definer RPC (`auth_role() = 'admin'`) that writes a `deletion_log` row and an audit event *before* the cascade — round 2 found `0001` granting `staff` an unaudited cascade delete, which the migration revision removes. **One `audit_events`-style row survives the deletion, deliberately outside the cascade**: `{action: 'firm:deleted', tenant_id, actor, timestamp, row_counts}` with no payload — built as `deletion_log(id, firm_id_was, actor, deleted_at, row_counts)`, where `firm_id_was` is the tenant id, `actor` is the requesting user's id or `system:retention` (never an email; a check constraint refuses `@`), and the action is `row_counts.scope` (`firm:admin`, `firm:retention`, `period`); no firm name (`0006`, D-058; how long the row is kept is for the CA/legal consult) — proves *that* a deletion happened and roughly what was in it, without retaining any of the deleted content. This row lives in a separate `deletion_log` table (not `audit_events`, since `audit_events` itself is cascaded away with the firm) so the fact of deletion outlives the firm.

## 4. DPDP posture

- **Lawful ground (D-043 — reworded; "contract performance" is a GDPR reflex with no DPDP equivalent):** for the firm's clients' data, the ground is the firm's to hold as Data Fiduciary and IMS Desk processes on its instructions; for the firm's own users' account data (email, name), the ground is DPDP s.7(a) — personal data voluntarily provided for a specified purpose — which carries no s.5 notice duty (that attaches to consent under s.6); the `/privacy` notice is kept because it is honest, not because s.5 requires it. To be confirmed at the CA/legal consult. **The firm is the data fiduciary for its clients' data** (the CA firm decided to collect and process its clients' GSTINs/invoices long before IMS Desk existed); **IMS Desk is a data processor** acting on the firm's instructions. State this honestly rather than claiming fiduciary status we don't have and shouldn't want — it would put statutory notice/consent obligations to end clients on us, which we cannot discharge (we have no relationship with the CA's clients).
- **Processor obligations we actually carry:** process only for the stated purpose (reconciliation), no secondary use (no analytics on client invoice content, no data resale — genuinely none exists), delete on the firm's instruction (§3), notify the firm of a breach without undue delay so the firm can meet its own fiduciary obligations downstream.
- **Notice text:** privacy policy + terms live at `/privacy` and `/terms` (static pages, linked from signup and footer); the privacy policy states the processor/fiduciary split above in plain language, not legalese lifted from a template.
- **Grievance contact:** a named email address published on `/privacy`, response target stated as 5 business days.
- **Breach notification plan:** internal target of 72 hours from detection to (a) scoping the affected firms/rows and (b) emailing every affected firm admin with what leaked, when, and what we're doing. No regulator-facing SLA is promised here (DPDP Board rules were still settling as of this writing) — 72h is our own operational target, stated as such.
- **Data locality (posture ruled in D-034):** the primary database is **mandated `ap-south-1` (Mumbai)** at scaffold time, and Vercel function regions are **pinned to `bom1`** — invoice rows move only between the CA's browser and the Mumbai database. What leaves India, stated plainly: database backups (`06` §3; D-043, D-058) — the nightly `pg_dump` streams over TLS to a GitHub-hosted runner outside India, where it exists **unencrypted in the job's memory** and is encrypted by `age` before it is written anywhere; only ciphertext is written to the runner's disk and stored (Cloudflare R2), and the decryption key is held offline by the builder; transactional email metadata (Resend — recipient addresses, client names and counts, never invoice rows), and stripped error events (Sentry, per §3/§8). Marketing copy carries the honest form of this claim (`07` §2), never "your data stays in India" unqualified. The DPDP cross-border analysis of the backup transfer — including the runner's brief plaintext handling outside India — is flagged to the same CA/legal consult as the retention stance — **interim posture until it returns (D-065): the transfer proceeds** (DPDP 2023 s.16 restricts transfers only to countries the Central Government notifies, and none was notified as of this writing), the R2 bucket carries the `apac` location hint, the ciphertext-only nature and the India-held key are stated in `/privacy`, and the consult can only tighten this, never loosen it.
- **Sub-processors (named — `/privacy` publishes this table; D-034):**

  | Sub-processor | Role | Data it can hold | Region |
  |---|---|---|---|
  | Supabase | database, auth | all product data | ap-south-1 (Mumbai) |
  | Vercel | hosting, functions, cron | request metadata in transit; no invoice rows at rest | functions pinned `bom1` |
  | Razorpay | subscriptions | billing identity; no product data | India |
  | Resend | email | recipient addresses; digest contents (client names/counts) | international |
  | Sentry | error monitoring | stripped error events: no bodies or rows; quoted values, GSTINs, emails, digit runs, UUIDs redacted in messages and URL paths (§3/§8; an unquoted name is a stated residual) | international |
  | GitHub | CI + runs the nightly backup job | the dump passes through the runner's memory in plaintext and is encrypted there before any write; stores nothing; no decryption key (§6) | international |
  | Cloudflare (R2) | stores the encrypted backups (30 days) | ciphertext dumps only; no decryption key (§6) | international |

- **Backups as a privacy control (restating `06` §3; D-034, D-058):** nightly `pg_dump`, encrypted **asymmetrically** (`age` recipient public key) in CI, in the same pipe as the dump (`set -euo pipefail`, minimum-size check) — CI can produce backups it cannot read back, though the plaintext stream passes through the runner's memory; the private key lives offline with the builder, in a different trust boundary from the ciphertext. 30-day retention; restore drill (with the offline key) before M3.
- **WhatsApp chase disclosure (D-034; as built, D-058):** the `wa.me` link carries **only the supplier's phone number** (digits only) through a Meta-operated redirect; there is **no prefilled message** — the CA copies the chase text and pastes it. `/privacy` names the mechanism and says what prefill would change. Preconditions for any future prefill: the `/privacy` update ships first, and an `encodeURIComponent` test with a hostile supplier name lands with it.

## 5. Audit / e-sign integrity

- Every state transition (`accept`/`reject`/`pending`/`deem`) is an `audit_events` row per the kernel schema (kernel doc §4, frozen): per-subject hash chain (`prev_hash`/`this_hash`, computed in a Postgres trigger — no client can write an unchained row), actor snapshot (`actor_name`, `actor_id`, never a join), server-side `created_at`.
- ims-desk has no `named_external` actor (kernel §2) — every actor is `authenticated` (a firm member) or `system` (the deemed-acceptance cron). No e-signature ceremony beyond "an authenticated user's action, timestamped and hash-chained" — there is no external sign-off flow in this product (that's proofline).
- **Scope honesty, stated plainly (kernel §4, restated per-product as required):** this is **tamper-evident within our database** — a CA or auditor can verify the chain for one invoice and detect any row that was altered or deleted out of sequence. It is **not notarised** — no external timestamp authority, no blockchain anchor, no third-party attestation. If a firm's use case needs court-admissible timestamping, that is out of v1 scope; say so rather than imply more than the hash chain delivers.

## 6. Secrets & keys

`.env.example` (apps/ims-desk), one line per key with a "where to get it" comment:

| Key | Scope | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | public | safe client-side |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | public | safe client-side, RLS is the actual boundary |
| `SUPABASE_SERVICE_ROLE_KEY` | server-only | **never shipped to the browser bundle; used only in `/api/cron/*` and `/api/webhooks/razorpay` (named files: `serviceClient.test.ts` ALLOWED), never in `/api/health` (anon key, `health_heartbeat()`), any RSC or client component path** |
| `RAZORPAY_KEY_ID` | server + public checkout widget | Checkout needs the key id client-side; this is expected, not a leak |
| `RAZORPAY_KEY_SECRET` | server-only | signs subscription creation; never in a client bundle |
| `RAZORPAY_WEBHOOK_SECRET` | server-only | HMAC verification of inbound webhooks |
| `RESEND_API_KEY` | server-only | cron/route handlers only |
| `SENTRY_DSN` | public (client) + server DSN | Sentry DSNs are not secrets by design. The browser reads `NEXT_PUBLIC_SENTRY_DSN` (the only form Next.js inlines); the server falls back to `SENTRY_DSN`; both absent → no-op (`src/obs/sentry.ts`, D-058) |
| `CRON_SECRET` | server-only | shared secret checked on every `/api/cron/*` request so the endpoint can't be triggered by a stray GET |

- **Service-role key never in browser code.** Enforced by two checks, both by named file rather than "anything under `app/api/`" (D-058): `serviceClient.test.ts` fails on any importer of the service-role constructor or store outside its allowlist (the cron routes that need it, the Razorpay webhook route), and `scripts/secrets-audit/run.sh` fails on the key's name anywhere under `apps/ims-desk/src/` except `serviceClient.ts` and `app/api/**/*.test.ts`.
- **Webhook signature verification:** every Razorpay webhook call verifies `X-Razorpay-Signature` against `RAZORPAY_WEBHOOK_SECRET` before touching the DB and before the rate limiter — only failed verifications count toward the per-IP limit, so Razorpay's shared source IPs never throttle a signed delivery (D-058); unverified requests get a 400 and are not logged with payload contents (avoid logging webhook bodies verbatim — they can carry subscription/customer identifiers).
- **CI least-privilege (corrected per D-034, D-058 — the old "no production secrets at all" claim contradicted `06` §3):** GitHub Actions holds the backup job's secrets only, in a GitHub Environment `backup` restricted to `main` (a workflow on any other branch cannot read them; `backup.yml` sets `permissions: contents: read` — `ci.yml` does not yet, an open item outside S18b's touch list): `SUPABASE_DB_URL`, the connection string of a read-only `backup_reader` role (SELECT + BYPASSRLS, no write), and the R2 token `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY`, scoped to object read/write on the one backup bucket, no account scope. Plus the **public** backup encryption key (`BACKUP_AGE_RECIPIENT`, not a secret). Setup is a human step: `docs/ims-desk/evidence/m2/backup-setup.md`. It never holds a decryption secret: backups are encrypted asymmetrically and the private key stays offline with the builder. The RLS suite runs against local `supabase start` with throwaway keys. All other production secrets live only in Vercel's encrypted env store and Supabase's own secret manager.

## 7. PCI scope

**None.** Card data never touches IMS Desk code, logs, or database, anywhere, ever. Razorpay Checkout (hosted, client-side widget) collects card/UPI/netbanking details directly against Razorpay's PCI-compliant frontend; IMS Desk receives only a subscription id and webhook events. **The never-build rule:** no custom card entry form, ever, under any feature request ("just a quick manual charge for this one client" included) — that is the one change in this product that converts PCI scope from none to something, and it is not a Phase B decision (payments doc §4: billing model changes are an escalation).

## 8. Threat notes

| Threat | Mitigation |
|---|---|
| IDOR via RLS bypass or misconfigured policy | No service-role key in any app-server code path that handles user requests; all writes to `documents.state` go through `apply_action` (security-definer RPC re-checks tenancy inside the function, doesn't rely on RLS alone); RLS test suite (§2) is a CI gate, not a one-time check |
| CSV formula injection on exports | Every exported cell starting with `=`, `+`, `-`, `@`, or tab/CR is prefix-quoted (leading `'`) before write — chase CSV, audit CSV, offline-tool export all pass through one shared sanitizer, not three separate ones |
| `wa.me` link injection via supplier name/contact data | Chase message text is URL-encoded (`encodeURIComponent`) before insertion into the `wa.me/` link and the copy-text field; no raw string concatenation into a link a CA will click |
| Webhook replay | Razorpay events are idempotent on `event.id` (unique constraint on the id column backing `subscriptions` updates); a replayed event is a no-op, not a double-provision |
| GSTIN enumeration / credential stuffing on auth | Supabase Auth's built-in rate limiting on password/OTP attempts; no custom "check if a GSTIN exists" endpoint is ever exposed (client lookups are firm-scoped by RLS, so there's no way to probe another firm's client list even authenticated) |
| Browser Sentry exfiltrating parsed register rows (bypassing §3's raw-file control) | `sendDefaultPii: false`, Session Replay disabled, `beforeSend` strips bodies/breadcrumbs/row-shaped payloads; a unit test asserts a synthetic parser crash reports message + stack with no row data (D-034) |
| Backup ciphertext + decryption secret in one trust boundary | Asymmetric `age` encryption: CI holds the public key only; the private key is offline with the builder (D-034) — compromise of the stored backups (R2) or of the GitHub account's stored secrets yields unreadable dumps. **Not** covered: whoever can change and run the backup workflow on `main` can read the plaintext stream, since the dump passes through the runner's memory before `age` (D-058); narrowed by the main-only `backup` environment and the read-only `backup_reader` role |

## 9. M2 checklist (tickable, evidence-pointing)

- [ ] RLS test suite green: `apps/ims-desk/tests/rls/*.test.ts`, one file per table in §2's table, run in CI against local `supabase start`.
- [ ] `apply_action`, `ingest_batch`, `record_export` are `security definer`, tenancy-checked inside the function body, and have their own test asserting a cross-firm `doc_id`/`period_id` is rejected.
- [ ] Retention implemented: cancellation → 90-day read-only export window → hard-delete cascade job, with the `deletion_log` row surviving the cascade (§3).
- [ ] Supabase project region confirmed `ap-south-1` in project settings (not just intended — verified in the dashboard).
- [ ] `/privacy` and `/terms` live, stating the processor/fiduciary split (§4) in plain language; grievance contact address resolves.
- [ ] `.env.example` matches §6 exactly; a CI or pre-commit check confirms `SUPABASE_SERVICE_ROLE_KEY` does not appear in any file under `app/` outside `app/api/`.
- [ ] CSV export sanitizer (formula-injection prefix-quoting) has a unit test with a `=cmd|...` style payload asserted as quoted in output.
- [ ] Razorpay webhook signature verification has a unit test for a tampered-signature request returning 400.
- [ ] Sentry hardening in place and tested: `sendDefaultPii:false`, Replay off, `beforeSend` strip — unit test proves a synthetic parser crash carries no row payload (D-034).
- [ ] `/privacy` publishes the §4 sub-processor table and the WhatsApp-prefill disclosure; backup encryption is asymmetric with the private key offline (D-034).
- [ ] Vercel function region confirmed `bom1` in project settings (D-034), alongside the existing ap-south-1 check above.

## Judgment calls

1. **Retention default rejected the "8 years" instinct** — treated s.36 as the CA's own-books duty, not ours, and set life-of-account + 90-day export as the default. This is a genuine risk-vs-liability tradeoff, not a settled legal answer; flag it for a CA/legal consult before M2 ships, same spirit as OQ#4 in the PRD.
2. **DPDP fiduciary/processor framing** is stated as the honest, defensible position (we have no relationship with the CA's clients), but DPDP Board rules were still settling at architecture time — the 72h breach target and grievance-contact model are our own operational choices, not a claim of regulatory compliance certainty.
3. **Deletion audit trail survives in a separate `deletion_log` table**, not `audit_events` — because `audit_events` itself is part of the firm's cascade and can't outlive it. This table **is** in `04-architecture.md` §4's data model and in migration `0001_init.sql`, where it carries RLS with no policy at all and no grant to `anon`/`authenticated` — unreadable through the API by construction (verified against a live PostgreSQL 16 instance, `docs/ims-desk/evidence/stage-0b/scaffold-verification.md` §3).
