// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Per-client supplier contact book (01-prd.md §2 F4: "per-client supplier
 * contact book (bulk paste + a mapping target when the register export
 * carries phone numbers)"). `Store` (D-051) has no contacts concept — like
 * `src/ui/data/clients.ts`'s clients and `mapping-presets.ts`'s mappings,
 * this is an app-level record kept in the sibling app KV object store
 * (`kv-instance.ts`), keyed per (clientId, supplierGstin).
 *
 * The checked-in register fixtures carry no phone/mobile column
 * (fixtures/ims-desk/registers/*.csv headers), so every supplier starts with
 * no phone — the honest "no phone captured" affordance
 * (04-chase.html `.nophone`) is the real first-run state, not a demo prop.
 * `bulkPasteContacts` is the "Bulk-paste numbers" affordance's data path:
 * one GSTIN-and-phone (and optional email) per line.
 */
import type { KV } from "@/store/kv";

export interface SupplierContact {
  gstin: string;
  phone?: string;
  email?: string;
}

function key(clientId: string): string {
  return `supplier-contacts:${clientId}`;
}

export async function listContacts(kv: KV, clientId: string): Promise<SupplierContact[]> {
  return (await kv.get<SupplierContact[]>(key(clientId))) ?? [];
}

export async function getContact(
  kv: KV,
  clientId: string,
  gstin: string,
): Promise<SupplierContact | null> {
  const all = await listContacts(kv, clientId);
  return all.find((c) => c.gstin === gstin) ?? null;
}

export async function upsertContact(
  kv: KV,
  clientId: string,
  contact: SupplierContact,
): Promise<SupplierContact[]> {
  const all = await listContacts(kv, clientId);
  const next = [...all.filter((c) => c.gstin !== contact.gstin), contact];
  await kv.set(key(clientId), next);
  return next;
}

/** One "GSTIN, phone[, email]" pair per line — the bulk-paste affordance's input shape. */
export function parseBulkPaste(text: string): SupplierContact[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const [gstin, phone, email] = line.split(",").map((s) => s.trim());
      const contact: SupplierContact = { gstin };
      if (phone) contact.phone = phone;
      if (email) contact.email = email;
      return contact;
    })
    .filter((c) => c.gstin.length > 0);
}

export async function bulkPasteContacts(
  kv: KV,
  clientId: string,
  text: string,
): Promise<SupplierContact[]> {
  const parsed = parseBulkPaste(text);
  const existing = await listContacts(kv, clientId);
  const byGstin = new Map(existing.map((c) => [c.gstin, c]));
  for (const c of parsed) byGstin.set(c.gstin, { ...byGstin.get(c.gstin), ...c });
  const next = [...byGstin.values()];
  await kv.set(key(clientId), next);
  return next;
}
