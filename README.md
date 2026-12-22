# IMS Desk

A monthly worklist for matching purchase invoices against India's GST Invoice Management System (IMS). It is meant for
accounting firms that do this for many clients. Created by [Rajan Agarwal](https://github.com/codingrajan).

> **Do not use this for a live filing.** The portal and offline-tool file formats in the code are a best guess, so **a
> real GST portal download is expected to be refused**. The exported file has never been tried in GSTN's offline tool. This is not tax advice.

## What works

| Step | What it does |
|---|---|
| Import | Reads a purchase register as CSV, with column presets for Tally, Busy and Zoho, and IMS or GSTR-2B JSON in this project's own guessed layout |
| Match | Compares invoices by supplier, number, date and tax, one tax rate at a time, with a ₹1 tolerance |
| Decide | Accept, reject or keep pending, with reasons, one by one or in bulk |
| Chase | Writes WhatsApp and email text for suppliers who have not filed. It never sends anything itself. |
| Export | Writes a JSON file of the decisions, labelled UNVERIFIED |
| History | Keeps every action in an audit log and exports it as CSV |

The files are read inside your browser. Without a database configured, everything also stays in that browser, and
clearing the site's data deletes it.

## What is not built or not proven

- The import and export JSON formats are **unverified**. The sample files in `fixtures/ims-desk` were written by this
  project, and the reader accepts only files with their made-up `schema` value. To support real files, start with
  `apps/ims-desk/src/engine/portal.ts`.
- The code cannot tell from an IMS download whether a supplier has filed or only saved an invoice, so it treats all of
  them as not filed.
- **The dashboard's date is fixed at 11 September 2026**, to suit the sample data. Its countdown is not today's, though the header shows today. The date
  is `DASHBOARD_NOW` in `apps/ims-desk/src/ui/dashboard/clientRhythm.ts`.
- Excel (`.xlsx`) files are not read. Save as CSV first.
- Supabase, Razorpay, Resend and Sentry support was tested only with fakes and a temporary local database. With Supabase
  switched on, some screens still answer "not available in Supabase mode yet".
- The `/privacy` and `/terms` pages are templates. They mention nightly backups that this repository does not contain.
  Replace both before you run this for anyone else.
- A trial and subscription lock exists but is off. Building with `NEXT_PUBLIC_IMS_TRIAL=1` turns it on.
- The column presets come from made-up files, not from real Tally, Busy or Zoho exports.

## Run it

You need [Node.js](https://nodejs.org) 22.13 or newer and [pnpm](https://pnpm.io) 11.

```bash
git clone https://github.com/codingrajan/ims-desk.git
cd ims-desk
pnpm install
pnpm dev
```

Open <http://localhost:3000>, or the address the terminal prints if that port is busy. Choose **Open the demo**, then:

1. Open **Shakti Polymers Pvt Ltd**.
2. Drop in one CSV from `fixtures/ims-desk/registers/`, then press **Confirm mapping & parse**. Two rows show errors on
   purpose.
3. Drop in `fixtures/ims-desk/portal/gstr2b-07AABCS1234F1ZT-082026.json`, then press **Run matching**.
4. Open **02 Worklist** and accept an invoice.
5. Open **04 Export** to download the decisions.

No keys are needed. To connect real services, copy `apps/ims-desk/.env.example` to `apps/ims-desk/.env.local`; each key is explained there. Create the
Supabase project in the Mumbai region (`ap-south-1`) if you want the data to stay in India.

## Test it

```bash
pnpm test         # unit tests
pnpm --filter ims-desk exec playwright install chromium   # once
pnpm test:e2e     # browser tests
pnpm test:db      # database rules; needs PostgreSQL 16
```

[docs/VERIFICATION.md](docs/VERIFICATION.md) lists what was tested before release and what was not.

## Where things are

| Folder | Contents |
|---|---|
| `apps/ims-desk/src/engine` | Matching, GSTIN check, portal reader, export writer. Plain TypeScript with no user interface. |
| `apps/ims-desk/src/store` | Storage: the browser version and the Supabase version |
| `apps/ims-desk/src/ui`, `apps/ims-desk/src/app` | Screens, pages and server routes |
| `apps/ims-desk/src/billing`, `apps/ims-desk/src/email`, `apps/ims-desk/src/obs` | Razorpay, Resend and Sentry |
| `apps/ims-desk/supabase/migrations` | Database tables, access rules and functions |

## Documentation

- [Architecture](docs/ims-desk/04-architecture.md) and [security and privacy](docs/ims-desk/05-security-privacy.md): the working
  specs, including parts that were never built
- [GST rules](docs/ims-desk/GST-RULES.md): the rules the code assumes, with sources
- [Approvals package](packages/kernel-approvals/README.md): the shared approval rules and audit log, usable alone
- [What was tested](docs/VERIFICATION.md)
- [Codes in the comments](docs/REFERENCE-CODES.md), such as `D-050` and `04 §4`
- [Contributing](CONTRIBUTING.md) and [security](SECURITY.md)

## Licence and credit

Copyright 2026 Rajan Agarwal. Licensed under the [Apache License 2.0](LICENSE). You may use, change and sell it, including in
closed-source products. The software comes with no warranty.

**If you distribute this code or something built from it, you must** include the [LICENSE](LICENSE), keep the copyright lines
in the source files, include the attribution in [NOTICE](NOTICE), and say which files you changed.

**If you only run it as a hosted service, please credit it anyway:**

> Built with [IMS Desk](https://github.com/codingrajan/ims-desk) by [Rajan Agarwal](https://github.com/codingrajan).

[CREDITS.md](CREDITS.md) explains this in full. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists what belongs to
others. Not affiliated with GSTN or any government body.

## Related projects

- [Proofline](https://github.com/codingrajan/proofline): design proofs through private links
- [Motionchart](https://github.com/codingrajan/motionchart): animated charts exported as video
- [Approvals](https://github.com/codingrajan/approvals): groundwork for approval chains in Slack
- [WholesaleLists](https://github.com/codingrajan/wholesalelists): wholesale price lists for Shopify
