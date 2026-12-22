// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * FileDropSlot (03-design-system.md §5): empty/hover/parsing/parsed/error.
 * Drag-and-drop and a plain file input both land on the same `onFile`
 * handler — Playwright drives the input directly (`setInputFiles`), same as
 * a CA choosing a file rather than dragging one.
 */
"use client";

import { useRef, useState } from "react";

export interface FileDropSlotProps {
  label: string;
  stateLabel: string;
  stateClass?: "ok" | "busy" | "bad" | "";
  expect: React.ReactNode;
  accept: string;
  onFile: (file: File) => void;
  children?: React.ReactNode;
  testId: string;
}

export function FileDropSlot({
  label,
  stateLabel,
  stateClass = "",
  expect,
  accept,
  onFile,
  children,
  testId,
}: FileDropSlotProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  return (
    <div
      className="slot"
      data-testid={testId}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const file = e.dataTransfer.files?.[0];
        if (file) onFile(file);
      }}
      style={dragging ? { outline: "2px solid var(--focus-ring)" } : undefined}
    >
      <div className="slot-head">
        <span className="label">{label}</span>
        <span className={`state ${stateClass}`.trim()}>{stateLabel}</span>
      </div>
      <div className="slot-expect">{expect}</div>
      <div className="slot-body">
        {children ?? (
          <div className="dropzone">
            <p className="dz-main">
              Drop the file here, or{" "}
              <label>
                choose one
                <input
                  ref={inputRef}
                  type="file"
                  accept={accept}
                  className="sr-only"
                  data-testid={`${testId}-input`}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onFile(file);
                    e.target.value = "";
                  }}
                />
              </label>
            </p>
            <p className="dz-note">Parsed in your browser. Nothing is uploaded.</p>
          </div>
        )}
      </div>
    </div>
  );
}
