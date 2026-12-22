// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/** A labelled text input on --field-border (D-028), with an optional hint line. */
export function Field({
  id,
  label,
  hint,
  ...input
}: { id: string; label: string; hint?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} name={id} {...input} />
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}
