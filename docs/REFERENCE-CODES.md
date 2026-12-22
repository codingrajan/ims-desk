# Codes in the comments and specs

The code was written against a private design log shared by five projects, and comments still cite it. You do not need the log to use the code.

| Looks like | Means | Where to look |
|---|---|---|
| `04 §4`, `05 §6` | A section of the app's spec | [04-architecture.md](ims-desk/04-architecture.md), [05-security-privacy.md](ims-desk/05-security-privacy.md) |
| `kernel §3` | A section of the approvals spec | [docs/shared/kernel-approvals.md](shared/kernel-approvals.md) |
| `00`, `01`, `02`, `03`, `06`, `07`, `08` with a `§` | Brief, requirements, UX, design, operations, marketing or build plan | Not published |
| `D-050` | A project-wide decision | Not published; the common ones are below |
| `KN-D-…` | A decision for the approvals package | Not published |
| The same with `-E-` | A question that was sent for a ruling | Not published |
| `M-…` | A deliberate bug used to prove that a test can fail | Not published |
| `S5`, `S11b`, `M1`, `M2`, `M3` | A build session or a milestone | Not published |
| `F1`, `W2`, `C1`, `Z4` | A feature or a screen | Not published |
| "role 5", "consult" | A design review from one point of view, such as security | Not published |

## Decisions cited most often in IMS Desk

| Code | Decision |
|---|---|
| D-005 | Parsing and matching run in the browser. The raw file is never uploaded. |
| D-028 | The GST facts the matching rules assume. See [the GST rules page](ims-desk/GST-RULES.md). |
| D-031 | A decided invoice is never reopened in place. A new version replaces it. |
| D-032 | Invoices are compared one tax rate at a time, not only by total. |
| D-034 | Data and server functions stay in the Mumbai region, with named exceptions. |
| D-043 | An invoice the supplier has saved but not filed is never accepted in bulk. |
| D-050 | The portal and offline-tool formats are unverified, and the app must say so. |
| D-051 | Without Supabase keys, the app stores its data in the browser. |
| D-052 | Tests never call a real outside service. |
