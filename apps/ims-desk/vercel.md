# `vercel.json` notes (JSON has no comments)

- `/api/cron/deemed` `30 9 * * *` — deemed-acceptance sweep, daily 15:00 IST = 09:30 UTC (`04-architecture.md`
  §5 "Vercel cron (daily 15:00 IST)"). Periods past their 2B-generation date only, pending rows skipped (D-057);
  refuses without `CRON_SECRET`. On the M1 LocalStore path it deems nothing server-side (see the route header).
- `regions: ["bom1"]` — functions run in Mumbai, next to the ap-south-1 database (D-034; `05` §9 checks it in the
  project settings too, once keys row 2 exists).
- `/api/cron/digest` `30 2 * * *` — T-3 digest, daily 08:00 IST = 02:30 UTC (`06-ops-runbook.md` §4).
- `/api/cron/builder-digest` `30 3 * * 1` — builder weekly digest, Monday 09:00 IST = 03:30 UTC.
- `/api/cron/purge` `0 21 * * *` — retention purge (S18b, `05` §3), daily 02:30 IST = 21:00 UTC, off-peak. Hard-deletes
  firms whose 90-day post-cancellation window has elapsed (pending legal review); needs `SUPABASE_SERVICE_ROLE_KEY`,
  answers 503 not configured without it.
- Every cron route refuses without `CRON_SECRET` (fail closed). Nothing sends without `RESEND_API_KEY` (D-052).
