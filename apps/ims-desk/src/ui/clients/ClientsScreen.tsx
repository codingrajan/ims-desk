// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * /clients (S14 packet): the client roster — add/edit form with inline GSTIN
 * validation, and each client's period switcher (its periods with the
 * clock's own two-date windows, F3/04 §4). Reads/writes through the Store's
 * `ClientStore` (S14: `store/types.ts`), so a client created here is the same
 * record the dashboard/chase screens' clock math reads (`qrmp`/`stateCode`
 * replace S10's `clientRhythm.ts` override map).
 */
"use client";

import { accountStore } from "@/auth/store";
import { computeClock } from "@/engine/clock";
import type { Client, ClientInput, Period } from "@/store/types";
import { Field } from "@/ui/account/Field";
import { DEFAULT_PERIOD_ID } from "@/ui/data/clients";
import { useCallback, useEffect, useState } from "react";

function readClientInput(f: FormData): ClientInput {
  return {
    name: String(f.get("client-name") ?? "").trim(),
    gstin: String(f.get("client-gstin") ?? "").trim() || null,
    qrmp: f.get("client-cycle") === "qrmp",
    stateCode: String(f.get("client-state") ?? "").trim() || null,
  };
}

function ClientFields({ defaults, idPrefix }: { defaults?: Client; idPrefix: string }) {
  return (
    <div className="form-row">
      <Field
        id={`${idPrefix}-name`}
        name="client-name"
        label="Client name"
        defaultValue={defaults?.name}
        required
      />
      <Field
        id={`${idPrefix}-gstin`}
        name="client-gstin"
        label="GSTIN (optional)"
        defaultValue={defaults?.gstin ?? ""}
      />
      <div className="field">
        <label htmlFor={`${idPrefix}-cycle`}>Filing rhythm</label>
        <select
          id={`${idPrefix}-cycle`}
          name="client-cycle"
          defaultValue={defaults?.qrmp ? "qrmp" : "monthly"}
        >
          <option value="monthly">Monthly</option>
          <option value="qrmp">QRMP (quarterly)</option>
        </select>
      </div>
      <Field
        id={`${idPrefix}-state`}
        name="client-state"
        label="State code (optional)"
        hint="Two digits. Derived from the GSTIN when left blank."
        defaultValue={defaults?.stateCode ?? ""}
      />
    </div>
  );
}

function PeriodSwitcher({ client, periods }: { client: Client; periods: Period[] }) {
  const now = new Date();
  if (periods.length === 0) return <span className="hint">no period yet</span>;
  return (
    <ul className="period-switcher" data-testid={`client-periods-${client.id}`}>
      {periods.map((p) => {
        const clock = computeClock(
          {
            taxPeriod: p.taxPeriod,
            qrmp: client.qrmp,
            stateCode: client.stateCode ?? p.taxPeriod.slice(0, 2),
          },
          now,
        );
        return (
          <li key={p.id} data-testid={`period-${client.id}-${p.taxPeriod}`}>
            <span className="mono">{p.taxPeriod}</span>
            {clock.quarterLabel && <span> ({clock.quarterLabel})</span>} &middot; {p.status}{" "}
            &middot; 2B <b data-testid={`gen2b-${client.id}`}>{clock.gen2bDate}</b> &middot; 3B/IFF{" "}
            <b data-testid={`due-${client.id}`}>{clock.dueDate}</b> &middot;{" "}
            <span data-testid={`stage-${client.id}`}>{clock.stage}</span> &middot; T&minus;
            <span data-testid={`days-${client.id}`}>{clock.daysToGen2b}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function ClientsScreen() {
  const [clients, setClients] = useState<Client[]>([]);
  const [periods, setPeriods] = useState<Record<string, Period[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const store = accountStore();
    const r = await store.listClients();
    if (!r.ok) {
      setError(r.message);
      return;
    }
    setClients(r.value);
    const entries = await Promise.all(
      r.value.map(async (c) => {
        // Every client has a window on the current tax period; mint it the
        // first time this client is seen (idempotent, `ensurePeriod`).
        await store.ensurePeriod(c.id, DEFAULT_PERIOD_ID);
        const p = await store.listPeriods(c.id);
        return [c.id, p.ok ? p.value : []] as const;
      }),
    );
    setPeriods(Object.fromEntries(entries));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function addClient(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const r = await accountStore().createClient(readClientInput(new FormData(form)));
    if (!r.ok) {
      setError(r.message);
      return;
    }
    setError(null);
    form.reset();
    await load();
  }

  async function saveEdit(e: React.FormEvent<HTMLFormElement>, id: string) {
    e.preventDefault();
    const r = await accountStore().updateClient(id, readClientInput(new FormData(e.currentTarget)));
    if (!r.ok) {
      setError(r.message);
      return;
    }
    setError(null);
    setEditingId(null);
    await load();
  }

  return (
    <>
      <h1 className="section-title">Clients</h1>
      <p className="section-sub">
        {clients.length} {clients.length === 1 ? "client" : "clients"}.
      </p>

      {error && (
        <p className="form-error" role="alert" data-testid="clients-error">
          {error}
        </p>
      )}

      <table className="roster" data-testid="clients-roster">
        <thead>
          <tr>
            <th scope="col">Client</th>
            <th scope="col">GSTIN</th>
            <th scope="col">Rhythm</th>
            <th scope="col">Periods</th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {clients.map((c) =>
            editingId === c.id ? (
              <tr key={c.id} data-testid={`client-edit-${c.id}`}>
                <td colSpan={5}>
                  <form
                    onSubmit={(e) => saveEdit(e, c.id)}
                    noValidate
                    data-testid={`edit-form-${c.id}`}
                  >
                    <ClientFields defaults={c} idPrefix={`edit-${c.id}`} />
                    <button type="submit" className="btn-secondary">
                      Save
                    </button>{" "}
                    <button type="button" className="btn-ghost" onClick={() => setEditingId(null)}>
                      Cancel
                    </button>
                  </form>
                </td>
              </tr>
            ) : (
              <tr key={c.id} data-testid={`client-row-${c.id}`}>
                <td>{c.name}</td>
                <td className="mono">{c.gstin ?? "—"}</td>
                <td>
                  {c.qrmp ? "QRMP" : "Monthly"}
                  {c.stateCode ? ` · ${c.stateCode}` : ""}
                </td>
                <td>
                  <PeriodSwitcher client={c} periods={periods[c.id] ?? []} />
                </td>
                <td className="actions">
                  <button type="button" className="btn-ghost" onClick={() => setEditingId(c.id)}>
                    Edit
                  </button>
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>

      <h2 className="subhead">Add a client</h2>
      <form onSubmit={addClient} noValidate data-testid="add-client-form">
        <ClientFields idPrefix="client" />
        <button type="submit" className="btn-secondary">
          Add client
        </button>
      </form>
    </>
  );
}
