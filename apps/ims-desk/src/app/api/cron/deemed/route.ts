// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Deemed-transition cron (S11, 04 §5: daily 15:00 IST). Secret-gated
 * (`cronAuth.ts`, fail closed). The logic is `run.ts`, through the Store.
 *
 * M1 is the LocalStore path (D-051): on the server both `kernelKv()` (the
 * document store) and `localAccounts()`'s `appKv()` (the client roster,
 * S19b/D-059: read through the Store's `ClientStore` here too, never the
 * fixture array) are in-memory KVs that hold no CA data, so this route
 * deems nothing until a server-side store exists (SupabaseStore refuses
 * `deemDocuments` until the migration carries a deem RPC). It is
 * deliberately NOT run in the browser: the fixture month's 2B date has
 * passed, so a client-side sweep would lock every open row on load. Not yet
 * scheduled in `vercel.json` (outside S11's touch list) — an open item, not
 * an oversight.
 */
import { localAccounts } from "@/auth/store";
import { verifyCronSecret } from "@/email/cronAuth";
import { DEEMED_ACTOR, LocalStore } from "@/store/local";
import { DEFAULT_PERIOD_ID } from "@/ui/data/clients";
import { kernelKv } from "@/ui/data/kv-instance";
import { runDeemedCron } from "./run";

export async function GET(request: Request) {
  const auth = verifyCronSecret(request.headers.get("authorization"));
  if (!auth.ok) {
    return Response.json({ ok: false, reason: auth.reason }, { status: 401 });
  }
  const clientsResult = await localAccounts().listClients();
  const result = await runDeemedCron({
    now: new Date(),
    clients: clientsResult.ok ? clientsResult.value : [],
    periodsFor: () => [DEFAULT_PERIOD_ID],
    storeFor: (c) => new LocalStore(kernelKv(), { tenantId: c.id, actor: DEEMED_ACTOR }),
  });
  return Response.json({ ok: true, ...result });
}
