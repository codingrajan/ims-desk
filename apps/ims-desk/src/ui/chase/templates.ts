// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Chase message templates (01-prd.md §2 F4, design/ims-desk/mockups/04-chase.html).
 * Two templates ship: formal English (the localisation default) and Hinglish
 * — "a narrow exception to the localisation non-goal, chase templates only"
 * (01-prd.md §3). Both share one variable set and the same generated
 * deadline sentence: the CA's own two-date truth (2B generation date, that
 * client's own GSTR-3B due date) — never "locks after the 14th"
 * (04-chase.html's `.lawnote`).
 *
 * Pure string builders: no clipboard/DOM access here (ChaseScreen owns
 * copy-to-clipboard and the wa.me href).
 */
import { formatInr } from "@/engine/trace";
import type { MatchResult } from "@/engine/types";

export type ChaseTemplateKind = "formal_en" | "hinglish";
export type ChaseSender = "client" | "firm";

export interface ChaseMessageContext {
  firmName: string;
  clientName: string;
  clientGstin: string;
  periodLabel: string;
  gen2bDateLabel: string;
  dueDateLabel: string;
}

/**
 * The slim, serializable shape a client component needs to build a message —
 * no engine types cross the server/client boundary (App Router props must be
 * plain data). `invoiceLines` are pre-rendered by `invoiceLinesOf` server-side.
 */
export interface ChaseMessageCard {
  supplierName: string;
  invoiceCount: number;
  invoiceValue: number;
  itcAtStake: number;
  invoiceLines: string[];
}

/** One "INV/1699/26-27 · 03 Aug 26 · ₹1,08,324" line per result (04-chase.html body). Server-side only. */
export function invoiceLinesOf(results: MatchResult[]): string[] {
  return results.map(invoiceLine);
}

function invoiceLine(result: MatchResult): string {
  const invoiceNo = result.books?.invoiceNo ?? result.ims?.invoiceNo ?? "—";
  const rawDate = result.books?.docDate ?? result.ims?.docDate ?? "";
  const date = rawDate ? formatShortDate(rawDate) : "—";
  const line = result.books
    ? result.books.books.reduce((s, l) => s + l.taxableValue + l.igst + l.cgst + l.sgst + l.cess, 0)
    : (result.ims?.ims.reduce(
        (s, l) => s + l.taxableValue + l.igst + l.cgst + l.sgst + l.cess,
        0,
      ) ?? 0);
  return `${invoiceNo}  ·  ${date}  ·  ₹${formatInr(line)}`;
}

function formatShortDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return `${d} ${months[Number(m) - 1]} ${y.slice(2)}`;
}

function senderLine(ctx: ChaseMessageContext, sender: ChaseSender): string {
  return sender === "client" ? ctx.clientName : ctx.firmName;
}

export function buildChaseMessage(
  kind: ChaseTemplateKind,
  card: ChaseMessageCard,
  ctx: ChaseMessageContext,
  sender: ChaseSender = "client",
): string {
  const lines = card.invoiceLines.join("\n");
  const invoiceValue = formatInr(card.invoiceValue);
  const itc = formatInr(card.itcAtStake);
  const who = senderLine(ctx, sender);

  if (kind === "hinglish") {
    return [
      `Namaste ${card.supplierName} team,`,
      "",
      `${who} (GSTIN ${ctx.clientGstin}) ki taraf se — ${ctx.periodLabel} ke ${card.invoiceCount} bill abhi tak hamare IMS / GSTR-2B mein nahi dikh rahe:`,
      "",
      lines,
      "",
      `Invoice value total ₹${invoiceValue}, aur ITC ₹${itc} ka hai.`,
      "",
      `Hamara GSTR-2B ${ctx.gen2bDateLabel} ko generate hoga. Uske baad bhi Recompute 2B se action ho jata hai, lekin ${ctx.dueDateLabel} ko GSTR-3B/IFF file karne se pehle sab settle hona chahiye. Please GSTR-1 file kar dijiye.`,
      "",
      "Agar koi bill alag number ya alag period mein file hua hai to reference bhej dijiye — hum apni taraf se match kar lenge.",
      "",
      "Dhanyavaad,",
      `Accounts — ${who}`,
    ].join("\n");
  }

  return [
    `Namaste. Writing from the accounts desk of ${who} (GSTIN ${ctx.clientGstin}).`,
    "",
    `For the ${ctx.periodLabel} tax period, ${card.invoiceCount} of your invoices are not yet appearing in our IMS / GSTR-2B:`,
    "",
    lines,
    "",
    `Invoice value ₹${invoiceValue} in total; the input tax credit involved is ₹${itc}.`,
    "",
    `Our GSTR-2B for ${ctx.periodLabel} generates on ${ctx.gen2bDateLabel}. Actions taken after that still count once we run Recompute 2B, but everything has to be settled before we file our GSTR-3B/IFF on ${ctx.dueDateLabel}. Please file your GSTR-1 so these invoices reach our IMS.`,
    "",
    "If any of them are already filed under a different invoice number or in a different period, send us the reference and we will match it at our end.",
    "",
    "Regards,",
    `Accounts — ${who}`,
  ].join("\n");
}

/** wa.me needs digits only, country code first, no leading '+' or spaces (04-chase.html: `wa.me/919820041xxx`). */
export function waMeLink(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return `https://wa.me/${digits}`;
}
