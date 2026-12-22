# What was tested

These checks ran on 22 December 2026 in a fresh copy of this repository, on one Apple Silicon Mac with no service keys. They
show that the code does what its own tests expect, not that it works with real files, accounts or users.

| Check | Result |
|---|---|
| Unit tests (`pnpm test`) | 699 passed, plus 121 for the approvals package |
| Browser tests (`pnpm test:e2e`) | 51 passed, 1 skipped (it only takes screenshots) |
| Database checks (`pnpm test:db`, PostgreSQL 16) | 670 passed |
| Install, lint and build | Passed |
| `gitleaks` scan for secrets | None found |

## Not tested

- Any real file from the GST portal, or GSTN's offline tool
- A live Supabase, Razorpay, Resend or Sentry account
- Windows, or any browser other than Chromium
- Real users, or an outside security review
