// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * MappingRow / mapping wizard (03-design-system.md §5): source column ->
 * target field select, confidence auto/confirmed/needs-attention. Confidence
 * here reads directly off the resolution the caller already made
 * (mapping-presets.ts `resolveMapping`): "carried" (a saved mapping, D-008)
 * vs "auto" (the built-in preset default) vs "needs-attention" (a field the
 * preset didn't set, or an "unknown" source with no preset at all).
 */
"use client";

import type { ColumnMapping } from "@/engine/normalize";
import { useState } from "react";
import { MAPPING_FIELD_ORDER } from "./data/mapping-presets";

export interface MappingWizardProps {
  headers: string[];
  initial: ColumnMapping;
  carried: boolean;
  presetLabel: string;
  onConfirm: (mapping: ColumnMapping) => void;
}

export function MappingWizard({
  headers,
  initial,
  carried,
  presetLabel,
  onConfirm,
}: MappingWizardProps) {
  const [mapping, setMapping] = useState<ColumnMapping>(initial);
  const [touched, setTouched] = useState<Set<string>>(new Set());

  const groups = Array.from(new Set(MAPPING_FIELD_ORDER.map((f) => f.group)));

  return (
    <div className="mapping-detail" data-testid="mapping-wizard">
      <div className="mapping-detail-head">
        <span>Column mapping &mdash; {presetLabel}</span>
        <span className="cnt">{headers.length} source columns</span>
      </div>
      {groups.map((group) => (
        <div key={group}>
          <div className="mapgroup">{group}</div>
          {MAPPING_FIELD_ORDER.filter((f) => f.group === group).map((field) => {
            const value = mapping[field.key] ?? "";
            const isSet = value !== "" && headers.includes(value);
            const confidence = touched.has(field.key)
              ? "confirmed"
              : isSet
                ? carried
                  ? "confirmed"
                  : "auto"
                : "needs-attention";
            return (
              <div className={isSet ? "maprow" : "maprow flagged"} key={field.key}>
                <span className="src mono">{value || "(unset)"}</span>
                <span className="arrow" aria-hidden="true">
                  &rarr;
                </span>
                <span className="tgt">
                  {field.label}
                  {(field.key === "supplierGstin" || field.key === "invoiceNo") && (
                    <span className="key">matching key</span>
                  )}
                </span>
                <select
                  aria-label={`Source column for ${field.label}`}
                  value={value}
                  data-testid={`map-${field.key}`}
                  onChange={(e) => {
                    setMapping((m) => ({ ...m, [field.key]: e.target.value }));
                    setTouched((t) => new Set(t).add(field.key));
                  }}
                >
                  <option value="">&mdash;</option>
                  {headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
                <span className={`conf ${confidence}`}>
                  {confidence === "auto"
                    ? "Auto-matched"
                    : confidence === "confirmed"
                      ? "Confirmed"
                      : "Confirm"}
                </span>
              </div>
            );
          })}
        </div>
      ))}
      <div style={{ padding: "12px 16px" }}>
        <button
          type="button"
          className="btn-secondary"
          data-testid="confirm-mapping"
          onClick={() => onConfirm(mapping)}
        >
          Confirm mapping &amp; parse
        </button>
      </div>
    </div>
  );
}
