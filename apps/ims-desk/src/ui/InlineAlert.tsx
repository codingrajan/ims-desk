// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Inline-alert (03-design-system.md §5: info/success/warning/danger). The
 * danger instance is the §S2 rejection drawn in 03-import.html: a GSTR-2A
 * file into the portal slot names what was expected against what was found,
 * and nothing is imported.
 */
export interface InlineAlertProps {
  variant: "danger" | "info" | "success";
  title: string;
  body: React.ReactNode;
  action?: React.ReactNode;
}

export function InlineAlert({ variant, title, body, action }: InlineAlertProps) {
  const icon = variant === "danger" ? "✗" : variant === "success" ? "✓" : "i";
  return (
    <div className={`alert alert-${variant}`} role="alert" data-testid={`alert-${variant}`}>
      <span className="ico" aria-hidden="true">
        {icon}
      </span>
      <div>
        <div className="a-title">{title}</div>
        <div className="a-body">{body}</div>
        {action && (
          <button type="button" className="a-act">
            {action}
          </button>
        )}
      </div>
    </div>
  );
}
