// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The M1 core loop's golden (S11): the sha256 of the offline-JSON file the
 * fixture month exports after import Tally + GSTR-2B → bulk-accept the
 * Matched tab → reject `CORE_LOOP_REJECT_INVOICE` with a reason. Asserted by
 * `serialize.test.ts` (Store path) and `e2e/core-loop.spec.ts` (browser
 * download). A regression pin on THIS build's provisional schema (D-050),
 * not a captured Offline Tool file.
 */
export const GOLDEN_EXPORT_SHA256 =
  "471ed01f6c1d78e827963ad999ae68d61a038a3d7054d489440d9fed8a9023e6";
export const CORE_LOOP_REJECT_INVOICE = "CN/0142/26-27";
