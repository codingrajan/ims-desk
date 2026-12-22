# fixtures/ims-desk

**SYNTHETIC DATA.** Every file in this directory is generated, not real
taxpayer data. All names and GSTINs are invented, including client "Shakti
Polymers Pvt Ltd" and firm "Mehra & Associates". Any match with a real business
or registration is a coincidence.

This is the **small class-coverage set** built for the scaffold phase (M1
session 0): 40-60 register rows chosen so every engine class the classifier
and matcher will eventually need to handle is represented at least once. It
is **not** the 311-row / 243-document reconciliation ledger from the
mockups — see "M1 tie-out target" below for that, and note it is recorded
here only as a target, not reproduced.

## Regenerating

```
pnpm --filter ims-desk run fixtures
```

which runs `node --experimental-strip-types generate.ts` from this
directory. `generate.ts` is the single source of truth for every number
below — it is deterministic (no randomness, no clock reads) and re-running
it reproduces byte-identical output. It adds no dependency: Node 22.6+
strips TypeScript types natively, so no `tsx`/`ts-node` install was needed
and the lockfile is untouched.

Every GSTIN in every file is produced by `withCheckDigit()` from
`apps/ims-desk/src/engine/gstin.ts` — imported, never hand-typed or
copied — with exactly one deliberate exception (below).

## Files

```
registers/shakti-purchase-register-aug2026-tally.csv   -- Tally preset, 21 cols (A..U)
registers/shakti-purchase-register-aug2026-busy.csv    -- Busy preset, own headers/order
registers/shakti-purchase-register-aug2026-zoho.csv    -- Zoho preset, own headers/order
portal/ims-dashboard-07AABCS1234F1ZT-082026.json        -- IMS dashboard export (pre-14th), schema v2.1
portal/gstr2b-07AABCS1234F1ZT-082026.json               -- GSTR-2B export (post-generation)
portal/gstr2a-07AABCS1234F1ZT-082026.json               -- GSTR-2A (S7): the wrong-file rejection fixture
```

`gstr2a-*.json` (added S7) exists only to drive the import screen's §S2 rejection: dropped into the
portal slot, `detectPortalSchema` (engine/portal.ts) must throw `PortalSchemaMismatchError` before
reading a single record, because 2A is the supplier-side view and carries no IMS action state. Its
`records` block is shaped like the other two for honesty but is never read by that code path.

All three register files carry the **same 53 rows** (49 invoices — four of
them rate-wise multi-row, see "Multi-rate documents" below) — that is their
whole purpose: they exercise the import wizard's column-mapping and
format-normalization path, not three different datasets. Each carries its
own formatting quirks:

- **Tally** — dates mostly `DD-MM-YY`, but two rows (`VMI/0334`, `LEC/0345`)
  are deliberately `DD/MM/YYYY` instead, and the `Rate` column cycles through
  bare (`18`), percent (`18%`) and fractional (`0.18`) forms row-to-row, plus
  blanks for exempt rows — reproducing the mockup's "needs confirmation"
  states in the import wizard.
- **Busy** — dates `DD/MM/YYYY` throughout; rate always `18%`-style.
- **Zoho** — dates `DD-MM-YYYY`; rate always a fraction (`0.18`); amounts
  use Indian thousands-grouping (`"1,76,000"`), which is why they're quoted.

The portal JSON schema (both `b2b`/`cdnr`/`isd`/`impg`/`eco` sections, `ctin`,
`inum`, `idt`, `val`, `itms[].{txval,rt,iamt,camt,samt,csamt}`) mirrors the
real GSTN 2B/IMS JSON conventions as described in
`docs/ims-desk/04-architecture.md` §1/§3, but **the exact offline-tool/2B
schema is a documented best guess, not a verified capture** — that document
names it the top build risk, and M1 session 1 is where the real schema gets
captured from the GSTN macro tool and round-tripped. Both portal files carry
`"_synthetic": true` and a `"_note"` saying so explicitly, and are
distinguished from each other by a `"schema"` discriminator
(`"ims_dashboard_v2.1"` vs `"gstr2b_v1"`) rather than by guesswork, per
`detectPortalSchema`'s contract.

Design choice, documented here rather than silently: RCM rows are
register-only (the recipient self-invoices; no vendor-side portal record
exists in practice). Import (`impg`) and ISD (`isd`) rows appear in both
register and portal, since real 2B does carry those sections from ICEGATE
and the ISD's GSTR-6 respectively.

## The 11 named documents

Reproduced verbatim (not recomputed) from
`design/ims-desk/mockups/02-worklist.html`. Each exists to exercise a
specific engine behaviour once Phase B implements `match.ts`/`buckets.ts`:

| # | Supplier | Invoice | Exercises |
|---|---|---|---|
| 1 | Varnika Cotton Mills | INV/1765/26-27 | **head_mismatch** — same total tax, IGST booked vs CGST+SGST filed (supplier's POS is wrong; inter-state is correct) |
| 2 | Kwality Packaging Industries | CN/0142/26-27 | **mismatched** credit note — taxable/tax both understate vs. books, one-tax-period pend rule (Oct-2025 IMS enhancement) applies |
| 3 | Deccan Chemicals Pvt Ltd | CN/0088/26-27 | **mismatched** credit note, same pend-window rule |
| 4 | Nandivara Steel Traders | INV/0334/26-27 | **not matched — GSTIN key fails.** The one deliberately invalid GSTIN in the set (below); arithmetic is identical on both sides, proving the failure is the key, not the numbers |
| 5 | Ekta Enterprises | INV/0456/26-27 | **mismatched**, "rejected with reason" in the mockup |
| 6 | Bharat Rubber Works | INV/0620/26-27 | **cross_period** — a July-dated invoice arriving in the Aug IMS |
| 7 | Om Sai Traders | GST-0764 | **mismatched** — GSTR-1A amendment, "changed after action" |
| 8 | Kwality Packaging Industries | INV/0998/26-27 | **mismatched** on rate (18% booked vs 5% filed), not just amount; ageing pend carried from July, s.16(4) warning |
| 9 | Ganesh Poly Bags | INV/0212/26-27 | **in_ims_only** — no books entry, 2B-eligible |
| 10 | Ramesh Traders | INV/0987/26-27 | **mismatched** — booked exempt (wrong), actually 18% intra-state (CGST+SGST, since supplier state 07 == recipient 07) |
| 11 | Suryoday Coal Depot | INV/0455/26-27 | **in_ims_only**; coal at 18% with no compensation cess (post-Sept-2025 rationalisation) |

## Multi-rate documents (D-032)

A document is a header + rate-wise lines per side: register rows sharing
(GSTIN, invoice no, FY, doc type) aggregate into one document; the portal
record carries one `itms[]` entry per rate. Four documents, appended after the
filler so every earlier row keeps its bytes, exercise
`normalize.ts groupRegisterLines` and `match.ts compareLines`:

| Supplier | Invoice | Register rows | Portal items | Exercises |
|---|---|---|---|---|
| Sahyadri Plastics Pvt Ltd | SPL/0311 | 5% 120000 + 18% 45000 (CGST+SGST) | same two | **two-rate invoice, matched** rate by rate |
| Konark Packaging Co | KPC/0527 | 5% 33000 + 18% 7000 (IGST 1650 + 1260) | 5% 27000 + 12% 13000 (IGST 1350 + 1560) | **rate-split mismatch** — header taxable 40000 and tax 2910 agree exactly on both sides; only per-rate comparison sees it |
| Malwa Industrial Supplies | MIS/0640 | two rows at 18%: 52000 and 25000 | 18% 52000 | **conflicting duplicate** — both rows land in the validation report as errors, the document is withheld, neither row is "kept" |
| Tapti Fasteners | TF/0218 | the same **12% 38900** row twice | 12% 38900 | **identical duplicate** — idempotent: one document, one line. "Identical" is after mapping: the Tally file's inert `Sl No.` and its rotating `Rate` format still differ between the two rows |

## Further mockup worklist rows (S5)

The S5 matcher test (`apps/ims-desk/src/engine/match.test.ts`) reproduces
every worklist row drawn in `02-worklist.html` from these files. Four drawn
rows had no fixture behind them; they are appended last (every earlier row
keeps its bytes), figures verbatim from the mockup:

| Supplier | Invoice | Books | IMS | Exercises |
|---|---|---|---|---|
| Trimurti Polymers Pvt Ltd | INV/1120/26-27 | 84200 / IGST 15156 | 84200.40 / IGST 15156.07 | **tolerance match** — inside ±₹1, matched clean ("books 84,200.00 against IMS 84,200.40") |
| Deccan Chemicals Pvt Ltd | DCP/0451/26-27 | 30000 / IGST 5400 | same | **matched**, beside the same supplier's mismatched CN/0088 (a separate key) |
| Ganesh Flour Mills | GFM/0263/26-27 | 48750, exempt (no rate) | 48750 at 0% | **exempt on both sides** — matched, never chased |
| Metro Auto Components Pvt Ltd | DN/0031/26-27 (19 Jul) | 88000 / IGST 15840 | 92400 / IGST 16632 | **mismatched** debit note (+4,400 / +792); the mockup's deemed-locked state is the kernel's, not the engine's |

The blocked-u/s-17(5) filler row was also re-keyed to the identity the
mockup draws for it: Rajdhani Interiors & Works, `07AAGFR8890P1Z6`,
`RIW/0212/26-27`, 22 Aug, intra-state CGST 24300 + SGST 24300 (still 48600
of 4B(1)).

## The deliberate invalid GSTIN

`36AAGFN2245M1ZZ` is the **one** GSTIN in this entire fixture set that fails
its check digit — deliberately. It is used only as Nandivara Steel Traders'
**IMS-side** key (`portal/*.json`); the register carries the corrected
`36AAGFN2245M1Z2`. Its correct check digit is `2`
(`computeCheckDigit("36AAGFN2245M1Z" .slice(0,14))` returns `"2"`). The row
exists so the import validator's diagnosis reads "fails the GSTIN check
digit", not "different taxpayer" (D-028). The tie-out test
(`apps/ims-desk/src/engine/fixtures.test.ts`) asserts every other GSTIN in
the fixture set validates, and asserts this one specifically fails with
reason `checksum_mismatch` and correct digit `2`.

## Law facts encoded here (binding, post-Sept-2025 — D-028)

- **Coal is 18% with no compensation cess** (Sept-2025 GST rationalisation).
  Suryoday Coal Depot (#11 above) is this rule's fixture row — its cess
  column is empty.
- **Credit notes and ECO documents may be pended for one tax period only**
  (Oct-2025 IMS enhancement). Kwality's and Deccan's credit notes (#2, #3)
  are in the Aug 2026 period and must be actioned by Sep 2026.
- **Exempt/nil-rated rows are matched like any other row but never
  chased** ("match-but-never-chase") — the 6 filler exempt rows and Ramesh
  Traders' books-side exempt entry (#10) exist for this.
- **Excluded-by-rule before matching:** reverse charge (RCM, 4 filler rows),
  imports (IMPG, 3 filler rows, no supplier GSTIN), ISD credits (3 filler
  rows).

## Class-coverage minimums (all met — see the tie-out test)

| Class | Minimum | Present |
|---|---|---|
| Exempt / nil-rated | >= 6 | 8 (6 filler + Ramesh's books-side entry + Ganesh Flour Mills) |
| RCM | >= 4 | 4 |
| Import (IMPG) | >= 3 | 3 |
| ISD credit | >= 3 | 3 |
| Debit notes | >= 2 | 3 (2 filler + Metro Auto Components) |
| Credit notes | >= 1 further (3 total) | 3 (2 named mismatched + 1 matched filler) |
| Supplier-not-filed | >= 5 | 5 |
| Blocked u/s 17(5) | >= 1 | 1 — Rajdhani Interiors & Works, `RIW/0212/26-27`, works contract, taxable 270000 at 18%, CGST 24300 + SGST 24300 (the mockup's 4B(1) row) |
| ECO document | >= 1 | 1 |
| Plain matched B2B | a handful | 6 |
| Two-rate invoice, matched (D-032) | >= 1 | 1 — `SPL/0311` |
| Rate-split mismatch (D-032) | >= 1 | 1 — `KPC/0527` |
| Conflicting duplicate (D-032) | >= 1 | 1 — `MIS/0640` |
| Identical duplicate row (D-032) | >= 1 | 1 — `TF/0218` |

Total register rows: **53** (9 named + 32 filler + 8 multi-rate rows over 4
invoices + 4 S5 mockup rows), inside the 40-60 target and nowhere near the
311-row real ledger.

## M1 tie-out target (not yet met by this fixture set)

The full control totals below come from `design/ims-desk/mockups/05-export.html`
and are recorded here **only as the target M1 session 3 must reproduce** —
this fixture set is the small class-coverage set for the scaffold phase and
does not attempt to hit these numbers. Do not "improve" this fixture set
toward them; that is a separate, later task against real or session-3-built
data.

- 243 IMS documents decided = 236 accept / 4 reject / 3 pend
- By doc type: B2B 233 (226/4/3), DN 8 (8/0/0), CN 2 (2/0/0), ISD 0, ECO 0
- Plus 1 deemed document outside the file: Metro Auto Components
  DN/0031/26-27, deemed 14 Aug 2026, Rs 792 excess credit
- Register: 311 rows -> 305 imported (6 errors) -> 25 excluded by rule
  (RCM 14, IMPG 5, ISD 6) -> 280 to matching, of which 232 matched (18
  exempt rows sit inside that 232)
- Table 4: 4A(1) 184500, 4A(2) 0, 4A(3) 64800 (14 rows, taxable 360000 at
  18%), 4A(4) 42300 (6 ISD), 4A(5) 2560000, **4A total 2851600**
- Books ITC 2913696, difference 353696 = not-filed 300400 (41 invoices, 9
  suppliers) + rejected 101482 (4 docs) + pended 15120 (3 docs) − CN
  differences 1206 (2 docs) − in-2B-not-in-register 62100 (1 cross-period
  26100 + 1 in-IMS-only 36000)
- 4B(1) −48600 (Rajdhani Interiors RIW/0212, works contract), 4B(2) −22800
  (CA-entered, rule 37A), **4C 2780200**

## Tie-out test

`apps/ims-desk/src/engine/fixtures.test.ts` reads these five files from
disk and re-derives every number independently of `generate.ts`'s internal
document list (the expected values in the test are copied from this brief,
not imported from the generator) — so a bug in the generator has somewhere
to be caught. Beyond `gstin.ts` it calls only the two real D-032 functions
(`groupRegisterLines`, `compareLines`) for the multi-rate block; the rest of
`engine/` remains deliberate "not implemented" stubs.
