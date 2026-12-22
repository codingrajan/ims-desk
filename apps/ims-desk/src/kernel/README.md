# kernel/ — ims-desk's face of the approval-state engine

The kernel designed in
[`docs/shared/kernel-approvals.md`](../../../../docs/shared/kernel-approvals.md)
was extracted to [`packages/kernel-approvals`](../../../../packages/kernel-approvals).
Change shared behaviour there, not here.

- `machine.ts` — the ims-desk override: its state labels mapped onto the base
  machine, and its own refusals (excluded rows, the credit-note one-period
  pend, the D-043 bulk-unfiled gate), plus the `ims:supersede` wrapper over
  the package's D-031 amendment writer. Product code (kernel §3, §6).
- `audit.ts` — a re-export shim over the package's `core` (audit builder,
  canonical seal) and `/export` (`verifyChain`), so `@/kernel/audit` imports
  stay as they were.

The database side is SQL: the frozen `audit_events` schema and seal trigger
in [`0001_init.sql`](../../supabase/migrations/0001_init.sql) — the same text
the package ships as `@newideas/kernel-approvals/sql`, byte-pinned by the
package's `sql.test.ts` — and the `apply_action` RPC in
[`0002_apply_action.sql`](../../supabase/migrations/0002_apply_action.sql),
proven by [`supabase/tests/kernel.test.sql`](../../supabase/tests/kernel.test.sql)
(`scripts/migration-probe/sql-tests.sh`). A golden vector asserted on both
sides pins the JS seal to the SQL one.
