// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * GENERATED — do not hand-edit.
 *
 * Produced by `node scripts/db-types/gen.mjs` from a throwaway Postgres
 * cluster's information_schema, after applying every migration in
 * apps/ims-desk/supabase/migrations/ in lexical order (D-051: no Docker on
 * this host, so no `supabase gen types`). Re-run the generator after any
 * migration change; a stale copy is caught by db/types.test.ts, which fails
 * if a table the migration defines is missing here.
 */

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export interface Database {
  public: {
    Tables: {
      audit_events: {
        Row: {
          id: string;
          tenant_id: string;
          subject_id: string;
          version_id: string | null;
          seq: number;
          action: string;
          from_state: string | null;
          to_state: string | null;
          actor_kind: string;
          actor_id: string | null;
          actor_name: string;
          actor_email: string | null;
          actor_ip: unknown | null;
          actor_ua: string | null;
          reason: string | null;
          content_hash: string | null;
          meta: Json;
          prev_hash: string;
          this_hash: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          tenant_id: string;
          subject_id: string;
          version_id?: string | null;
          seq: number;
          action: string;
          from_state?: string | null;
          to_state?: string | null;
          actor_kind: string;
          actor_id?: string | null;
          actor_name: string;
          actor_email?: string | null;
          actor_ip?: unknown | null;
          actor_ua?: string | null;
          reason?: string | null;
          content_hash?: string | null;
          meta?: Json;
          prev_hash: string;
          this_hash: string;
          created_at?: string;
        };
      };
      clients: {
        Row: {
          id: string;
          firm_id: string;
          name: string;
          gstin: string | null;
          source_preset: string | null;
          qrmp: boolean;
          state_code: string | null;
          contact_defaults: Json;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          firm_id: string;
          name: string;
          gstin?: string | null;
          source_preset?: string | null;
          qrmp?: boolean;
          state_code?: string | null;
          contact_defaults?: Json;
          created_at?: string;
          updated_at?: string;
        };
      };
      clocks: {
        Row: {
          id: string;
          tenant_id: string;
          subject_id: string;
          kind: string;
          fire_at: string;
          fired_at: string | null;
          recurrence: string | null;
          payload: Json;
          created_at: string;
        };
        Insert: {
          id?: string;
          tenant_id: string;
          subject_id: string;
          kind: string;
          fire_at: string;
          fired_at?: string | null;
          recurrence?: string | null;
          payload?: Json;
          created_at?: string;
        };
      };
      deletion_log: {
        Row: {
          id: string;
          firm_id_was: string;
          actor: string;
          row_counts: Json;
          deleted_at: string;
        };
        Insert: {
          id?: string;
          firm_id_was: string;
          actor: string;
          row_counts?: Json;
          deleted_at?: string;
        };
      };
      document_lines: {
        Row: {
          id: string;
          version_id: string;
          side: string;
          rate: number | null;
          taxable: number;
          igst: number;
          cgst: number;
          sgst: number;
          cess: number;
          pos: string | null;
          itc_flag: string | null;
        };
        Insert: {
          id?: string;
          version_id: string;
          side: string;
          rate?: number | null;
          taxable: number;
          igst?: number;
          cgst?: number;
          sgst?: number;
          cess?: number;
          pos?: string | null;
          itc_flag?: string | null;
        };
      };
      document_versions: {
        Row: {
          id: string;
          document_id: string;
          seq: number;
          supersedes_version_id: string | null;
          source_batch_id: string | null;
          created_at: string;
          content_hash: string | null;
        };
        Insert: {
          id?: string;
          document_id: string;
          seq: number;
          supersedes_version_id?: string | null;
          source_batch_id?: string | null;
          created_at?: string;
          content_hash?: string | null;
        };
      };
      documents: {
        Row: {
          id: string;
          period_id: string;
          doc_type: string;
          supplier_gstin: string | null;
          supplier_name: string | null;
          invoice_no: string | null;
          invoice_no_norm: string | null;
          doc_date: string | null;
          eligibility: string | null;
          classification: string | null;
          bucket: string | null;
          rule_trace: string | null;
          state: string;
          state_meta: Json;
          carried_from: string | null;
          current_version_id: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          period_id: string;
          doc_type: string;
          supplier_gstin?: string | null;
          supplier_name?: string | null;
          invoice_no?: string | null;
          invoice_no_norm?: string | null;
          doc_date?: string | null;
          eligibility?: string | null;
          classification?: string | null;
          bucket?: string | null;
          rule_trace?: string | null;
          state?: string;
          state_meta?: Json;
          carried_from?: string | null;
          current_version_id: string;
          created_at?: string;
          updated_at?: string;
        };
      };
      exports: {
        Row: {
          id: string;
          period_id: string;
          kind: string;
          action_counts: Json;
          content_hash: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          period_id: string;
          kind: string;
          action_counts?: Json;
          content_hash: string;
          created_at?: string;
        };
      };
      firms: {
        Row: {
          id: string;
          name: string;
          created_at: string;
          gstin: string | null;
        };
        Insert: {
          id?: string;
          name: string;
          created_at?: string;
          gstin?: string | null;
        };
      };
      import_batches: {
        Row: {
          id: string;
          period_id: string;
          kind: string;
          row_counts: Json;
          error_report: Json;
          source_fingerprint: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          period_id: string;
          kind: string;
          row_counts?: Json;
          error_report?: Json;
          source_fingerprint: string;
          created_at?: string;
        };
      };
      invites: {
        Row: {
          id: string;
          firm_id: string;
          email: string;
          role: string;
          token_hash: string;
          expires_at: string;
          accepted_at: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          firm_id: string;
          email: string;
          role: string;
          token_hash: string;
          expires_at: string;
          accepted_at?: string | null;
          created_at?: string;
        };
      };
      mappings: {
        Row: {
          id: string;
          firm_id: string;
          client_id: string;
          source_preset: string;
          columns: Json;
          updated_at: string;
        };
        Insert: {
          id?: string;
          firm_id: string;
          client_id: string;
          source_preset: string;
          columns: Json;
          updated_at?: string;
        };
      };
      members: {
        Row: {
          user_id: string;
          firm_id: string;
          role: string;
        };
        Insert: {
          user_id: string;
          firm_id: string;
          role: string;
        };
      };
      periods: {
        Row: {
          id: string;
          firm_id: string;
          client_id: string;
          tax_period: string;
          cycle: string;
          status: string;
          clock: Json;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          firm_id: string;
          client_id: string;
          tax_period: string;
          cycle: string;
          status?: string;
          clock?: Json;
          created_at?: string;
          updated_at?: string;
        };
      };
      subscriptions: {
        Row: {
          firm_id: string;
          razorpay_sub_id: string | null;
          status: string;
          trial_ends_at: string | null;
          current_period_end: string | null;
          created_at: string;
          updated_at: string;
          last_event_at: string | null;
        };
        Insert: {
          firm_id: string;
          razorpay_sub_id?: string | null;
          status?: string;
          trial_ends_at?: string | null;
          current_period_end?: string | null;
          created_at?: string;
          updated_at?: string;
          last_event_at?: string | null;
        };
      };
      supplier_contacts: {
        Row: {
          id: string;
          firm_id: string;
          client_id: string;
          gstin: string | null;
          name: string | null;
          phone: string | null;
          email: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          firm_id: string;
          client_id: string;
          gstin?: string | null;
          name?: string | null;
          phone?: string | null;
          email?: string | null;
          created_at?: string;
        };
      };
      tieout_inputs: {
        Row: {
          period_id: string;
          rule37a_amount: number | null;
          entered_by: string | null;
          entered_at: string | null;
        };
        Insert: {
          period_id: string;
          rule37a_amount?: number | null;
          entered_by?: string | null;
          entered_at?: string | null;
        };
      };
      webhook_events: {
        Row: {
          event_id: string;
          provider: string;
          received_at: string;
          payload_hash: string;
          processed_at: string | null;
        };
        Insert: {
          event_id: string;
          provider: string;
          received_at?: string;
          payload_hash: string;
          processed_at?: string | null;
        };
      };
    };
    Functions: {
      accept_invite: {
        Args: { invite_token: string };
        Returns: string;
      };
      apply_action: {
        Args: { doc_id: string; action: string; reason: string };
        Returns: string;
      };
      apply_subscription_event: {
        Args: {
          evt_id: string;
          evt_hash: string;
          evt_firm: string;
          evt_sub_id: string;
          evt_status: string;
          evt_at: string;
          evt_period_end: string;
        };
        Returns: string;
      };
      audit_events_seal: {
        Args: Record<string, never>;
        Returns: unknown;
      };
      auth_firm_id: {
        Args: Record<string, never>;
        Returns: string;
      };
      auth_role: {
        Args: Record<string, never>;
        Returns: string;
      };
      create_firm: {
        Args: { firm_name: string };
        Returns: string;
      };
      delete_firm: {
        Args: { target_firm_id: string; confirm_firm_name: string };
        Returns: string;
      };
      delete_firm_cascade: {
        Args: { target_firm_id: string; requested_by: string; scope: string };
        Returns: string;
      };
      delete_period: {
        Args: { target_period_id: string; confirm_tax_period: string };
        Returns: unknown;
      };
      health_heartbeat: {
        Args: Record<string, never>;
        Returns: string;
      };
      ingest_batch: {
        Args: { period_id: string; kind: string; source_fingerprint: string; records: Json };
        Returns: Json;
      };
      invite_member: {
        Args: { invite_email: string; invite_role: string };
        Returns: string;
      };
      list_members: {
        Args: Record<string, never>;
        Returns: unknown;
      };
      members_keep_an_admin: {
        Args: Record<string, never>;
        Returns: unknown;
      };
      purge_due_firms: {
        Args: Record<string, never>;
        Returns: string;
      };
      purge_expired_firm: {
        Args: { target_firm_id: string };
        Returns: string;
      };
      record_export: {
        Args: { period_id: string; kind: string; action_counts: Json; content_hash: string };
        Returns: Json;
      };
      remove_member: {
        Args: { target_user: string };
        Returns: unknown;
      };
      retention_purge_due_at: {
        Args: { target_firm_id: string };
        Returns: string;
      };
      set_firm_gstin: {
        Args: { firm_gstin: string };
        Returns: unknown;
      };
      tieout_inputs_audit: {
        Args: Record<string, never>;
        Returns: unknown;
      };
      tieout_inputs_stamp: {
        Args: Record<string, never>;
        Returns: unknown;
      };
    };
  };
}
