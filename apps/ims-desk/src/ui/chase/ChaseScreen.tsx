// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Chase list (F4, design/ims-desk/mockups/04-chase.html): per-supplier
 * aggregation, contact book (in-browser KV, `contacts.ts`), wa.me link +
 * copy-email-text templates (client-sender default, Hinglish variant). No
 * message is ever sent by the app — wa.me opens WhatsApp Web/app for the CA
 * to send themselves; "copy" only puts text on the clipboard.
 */
"use client";

import { appKv } from "@/ui/data/kv-instance";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { SupplierContact } from "./contacts";
import { getContact, listContacts, upsertContact } from "./contacts";
import type { ChaseMessageCard, ChaseSender, ChaseTemplateKind } from "./templates";
import { buildChaseMessage, waMeLink } from "./templates";

export interface ChaseCardData {
  supplierGstin: string;
  supplierName: string;
  invoiceCount: number;
  invoiceValue: number;
  taxableValue: number;
  itcAtStake: number;
  firstDate: string;
  lastDate: string;
  invoiceLines: string[];
}

export interface ChaseScreenProps {
  clientId: string;
  clientName: string;
  clientGstin: string;
  firmName: string;
  periodLabel: string;
  gen2bDateLabel: string;
  dueDateLabel: string;
  cards: ChaseCardData[];
  totals: { invoices: number; suppliers: number; itc: number; invoiceValue: number };
}

function toMessageCard(c: ChaseCardData): ChaseMessageCard {
  return {
    supplierName: c.supplierName,
    invoiceCount: c.invoiceCount,
    invoiceValue: c.invoiceValue,
    itcAtStake: c.itcAtStake,
    invoiceLines: c.invoiceLines,
  };
}

function ChaseCard({
  card,
  ctx,
}: {
  card: ChaseCardData;
  ctx: Omit<ChaseScreenProps, "cards" | "totals">;
}) {
  const [contact, setContact] = useState<SupplierContact | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [sender, setSender] = useState<ChaseSender>("client");
  const [template, setTemplate] = useState<ChaseTemplateKind>("formal_en");
  const [chasedAt, setChasedAt] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showAddPhone, setShowAddPhone] = useState(false);
  const [phoneInput, setPhoneInput] = useState("");

  useEffect(() => {
    let cancelled = false;
    getContact(appKv(), ctx.clientId, card.supplierGstin).then((c) => {
      if (!cancelled) {
        setContact(c);
        setLoaded(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [ctx.clientId, card.supplierGstin]);

  const message = buildChaseMessage(
    template,
    toMessageCard(card),
    {
      firmName: ctx.firmName,
      clientName: ctx.clientName,
      clientGstin: ctx.clientGstin,
      periodLabel: ctx.periodLabel,
      gen2bDateLabel: ctx.gen2bDateLabel,
      dueDateLabel: ctx.dueDateLabel,
    },
    sender,
  );

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard API unavailable (e.g. insecure context) — text remains
      // selectable in the <pre> below; no silent failure story needed here.
    }
  }

  async function handleSavePhone(e: React.FormEvent) {
    e.preventDefault();
    const next = await upsertContact(appKv(), ctx.clientId, {
      gstin: card.supplierGstin,
      phone: phoneInput,
    });
    setContact(next.find((c) => c.gstin === card.supplierGstin) ?? null);
    setShowAddPhone(false);
  }

  return (
    <div className="chase-card expanded" data-testid={`chase-card-${card.supplierGstin}`}>
      <div className="cc-top">
        <div>
          <span className="cc-name">{card.supplierName}</span>
          <span className="cc-gstin mono">
            {card.supplierGstin}
            {contact?.phone ? ` · ${contact.phone}` : ""}
          </span>
        </div>
        {chasedAt && <span className="cc-stamp">Chased {chasedAt}</span>}
      </div>
      <div className="cc-figs">
        <div className="f">
          <span className="k">Invoices</span>
          <span className="v">{card.invoiceCount}</span>
          <span className="sub">
            {card.firstDate}&ndash;{card.lastDate}
          </span>
        </div>
        <div className="f">
          <span className="k">Invoice value</span>
          <span className="v">&#8377;{card.invoiceValue.toLocaleString("en-IN")}</span>
          <span className="sub">taxable &#8377;{card.taxableValue.toLocaleString("en-IN")}</span>
        </div>
        <div className="f itc">
          <span className="k">ITC at stake</span>
          <span className="v">&#8377;{card.itcAtStake.toLocaleString("en-IN")}</span>
          <span className="sub">the credit, not the bill value</span>
        </div>
      </div>
      {loaded && !contact?.phone ? (
        <div className="cc-actions">
          <div className="nophone">
            <span>No phone in this client&rsquo;s supplier contact book.</span>
            {showAddPhone ? (
              <form onSubmit={handleSavePhone} style={{ display: "flex", gap: 8 }}>
                <input
                  aria-label="Phone number"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="+91 …"
                />
                <button className="btn-ghost" type="submit">
                  Save
                </button>
              </form>
            ) : (
              <button className="btn-add" type="button" onClick={() => setShowAddPhone(true)}>
                Add number to contact book
              </button>
            )}
            <button className="btn-ghost" type="button" onClick={handleCopy}>
              {copied ? "Copied" : "Copy email text"}
            </button>
          </div>
        </div>
      ) : (
        <div className="cc-actions">
          {contact?.phone && (
            <a className="btn-wa" href={waMeLink(contact.phone)} target="_blank" rel="noreferrer">
              WhatsApp &mdash; {waMeLink(contact.phone).replace("https://", "")}
            </a>
          )}
          <button className="btn-ghost" type="button" onClick={handleCopy}>
            {copied ? "Copied" : "Copy email text"}
          </button>
          <button
            className="btn-ghost"
            type="button"
            onClick={() => setChasedAt(new Date().toISOString().slice(0, 10))}
          >
            Mark chased
          </button>
        </div>
      )}
      <div className="cc-msg-wrap">
        <div className="msg-controls">
          <span className="k">Send as</span>
          <select
            aria-label="Sender"
            value={sender}
            onChange={(e) => setSender(e.target.value as ChaseSender)}
          >
            <option value="client">{ctx.clientName} &mdash; the client</option>
            <option value="firm">{ctx.firmName} &mdash; your firm (fallback)</option>
          </select>
          <span className="k">Template</span>
          <select
            aria-label="Template"
            value={template}
            onChange={(e) => setTemplate(e.target.value as ChaseTemplateKind)}
            data-testid={`template-select-${card.supplierGstin}`}
          >
            <option value="formal_en">Formal &mdash; English</option>
            <option value="hinglish">Informal &mdash; Hinglish</option>
          </select>
          <span style={{ color: "var(--text-tertiary)" }}>
            Editable before you copy. Nothing sends automatically.
          </span>
        </div>
        <pre className="cc-msg" data-testid={`chase-message-${card.supplierGstin}`}>
          {message}
        </pre>
        <p className="lawnote">
          The deadline sentence names both the 2B generation date and the GSTR-3B/IFF due date
          &mdash; never a single locking date.
        </p>
      </div>
    </div>
  );
}

export function ChaseScreen(props: ChaseScreenProps) {
  const { cards, totals } = props;
  const [phoneCoverage, setPhoneCoverage] = useState<{ have: number; total: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    listContacts(appKv(), props.clientId).then((contacts) => {
      if (cancelled) return;
      const byGstin = new Map(contacts.map((c) => [c.gstin, c]));
      const have = cards.filter((c) => byGstin.get(c.supplierGstin)?.phone).length;
      setPhoneCoverage({ have, total: cards.length });
    });
    return () => {
      cancelled = true;
    };
  }, [props.clientId, cards]);

  if (cards.length === 0) {
    return (
      <div className="content">
        <div className="emptystate" data-testid="chase-empty">
          <h2>Every supplier has filed</h2>
          <p className="count">
            Nothing to chase this month &mdash; <b>0</b> invoices from <b>0</b> suppliers are
            missing from IMS, and <b>&#8377;0</b> of ITC is waiting on somebody else.
          </p>
          <a className="next" href={`/clients/${props.clientId}/export`}>
            Export offline-tool JSON
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="content">
      <div className="chase-header">
        <h1>
          <b>{totals.invoices}</b> invoices from <b>{totals.suppliers}</b> suppliers are not in IMS
        </h1>
        <p className="chase-sub">
          Cross-period arrivals are excluded &mdash; those suppliers filed, just in a later GSTR-1.
        </p>
        <p className="chase-crosslink">
          The same {totals.invoices} that the{" "}
          <Link href={`/clients/${props.clientId}/worklist?tab=not_filed`}>Supplier-not-filed</Link>{" "}
          bucket on the worklist shows.
        </p>
        {phoneCoverage && (
          <span className="phonesrc">
            Phone numbers:{" "}
            <b>
              {phoneCoverage.have} of {phoneCoverage.total}
            </b>{" "}
            in this client&rsquo;s supplier contact book &mdash; bulk-pasted once, reused every
            month. A register column is mapped only when the export carries one.
          </span>
        )}
      </div>

      <div className="totals" data-testid="chase-totals">
        <div className="t">
          <span className="k">Invoice value</span>
          <span className="v">&#8377;{totals.invoiceValue.toLocaleString("en-IN")}</span>
        </div>
        <div className="vr" aria-hidden="true" />
        <div className="t itc">
          <span className="k">ITC at stake</span>
          <span className="v" data-testid="chase-itc-total">
            &#8377;{totals.itc.toLocaleString("en-IN")}
          </span>
          <span className="n">the credit, not the bill value</span>
        </div>
        <div className="vr" aria-hidden="true" />
        <div className="t">
          <span className="k">Invoices</span>
          <span className="v" data-testid="chase-invoice-total">
            {totals.invoices}
          </span>
          <span className="n">across {totals.suppliers} suppliers &middot; all shown below</span>
        </div>
        <p className="tie">
          Both totals are the sum of the cards below &mdash; no supplier is hidden.
        </p>
      </div>

      <div className="cards">
        {cards.map((card) => (
          <ChaseCard key={card.supplierGstin} card={card} ctx={props} />
        ))}
      </div>
    </div>
  );
}
