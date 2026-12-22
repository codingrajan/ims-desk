// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Import screen (S7 packet point 2): two FileDropSlots (register; portal
 * JSON, date-aware per 02-ux.md §S2/S3), mapping wizard with presets
 * persisted per client (D-008), ValidationReport of the worker's structured
 * errors, ingest via the D-051 Store (fingerprint-idempotent).
 */
"use client";

import { type ColumnMapping, type SourcePreset, detectSourcePreset } from "@/engine/normalize";
import type { ValidationIssue } from "@/engine/normalize";
import {
  type PortalParseResult,
  PortalSchemaMismatchError,
  UnknownPortalSchemaError,
  parsePortalJson,
} from "@/engine/portal";
import { parseCsvText } from "@/worker/parse-core";
import type { ParseResult } from "@/worker/parse-core";
import { useState } from "react";
import { AppShell } from "./AppShell";
import { FileDropSlot } from "./FileDropSlot";
import { InlineAlert } from "./InlineAlert";
import { MappingWizard } from "./MappingWizard";
import { ValidationReport } from "./ValidationReport";
import type { Client } from "./data/clients";
import { DEFAULT_PERIOD_ID, DEFAULT_PERIOD_LABEL } from "./data/clients";
import { ingestPortal, ingestRegister } from "./data/ingest";
import { appKv } from "./data/kv-instance";
import { resolveMapping, saveMapping } from "./data/mapping-presets";
import { parseRegisterCsv } from "./data/parse-client";

type RegisterSlotState =
  | { kind: "empty" }
  | {
      kind: "mapping";
      fileName: string;
      text: string;
      headers: string[];
      preset: SourcePreset;
      mapping: ColumnMapping;
      carried: boolean;
    }
  | { kind: "parsing"; fileName: string; rowsParsed: number; rowsTotal: number }
  | {
      kind: "parsed";
      fileName: string;
      preset: SourcePreset;
      rowCount: number;
      documentsImported: number;
      issues: ValidationIssue[];
      duplicate: boolean;
    }
  | { kind: "error"; fileName: string; message: string };

type PortalSlotState =
  | { kind: "empty" }
  | { kind: "parsing"; fileName: string }
  | {
      kind: "parsed";
      fileName: string;
      schemaLabel: string;
      documentCount: number;
      duplicate: boolean;
    }
  | { kind: "rejected"; fileName: string; title: string; message: string };

async function readText(file: File): Promise<string> {
  return file.text();
}

export function ImportScreen({ client }: { client: Client }) {
  const [registerState, setRegisterState] = useState<RegisterSlotState>({ kind: "empty" });
  const [portalState, setPortalState] = useState<PortalSlotState>({ kind: "empty" });
  const [matchMessage, setMatchMessage] = useState<string | null>(null);
  const kv = appKv();
  const periodId = DEFAULT_PERIOD_ID;

  async function handleRegisterFile(file: File) {
    const text = await readText(file);
    let headers: string[] = [];
    try {
      const rows = parseCsvText(text);
      headers = rows.length > 0 ? Object.keys(rows[0]) : [];
    } catch {
      setRegisterState({
        kind: "error",
        fileName: file.name,
        message: "Could not read this file as CSV.",
      });
      return;
    }
    const preset = detectSourcePreset(headers);
    const { mapping, carried } = await resolveMapping(kv, client.id, preset, headers);
    setRegisterState({
      kind: "mapping",
      fileName: file.name,
      text,
      headers,
      preset,
      mapping,
      carried,
    });
  }

  async function confirmMapping(
    state: Extract<RegisterSlotState, { kind: "mapping" }>,
    mapping: ColumnMapping,
  ) {
    setRegisterState({ kind: "parsing", fileName: state.fileName, rowsParsed: 0, rowsTotal: 0 });
    await saveMapping(kv, client.id, state.preset, mapping);
    let result: ParseResult;
    try {
      result = await parseRegisterCsv({ text: state.text, mapping }, (rowsParsed, rowsTotal) =>
        setRegisterState({ kind: "parsing", fileName: state.fileName, rowsParsed, rowsTotal }),
      );
    } catch (err) {
      setRegisterState({
        kind: "error",
        fileName: state.fileName,
        message: err instanceof Error ? err.message : "Parsing failed.",
      });
      return;
    }
    const summary = await ingestRegister(client.id, periodId, state.text, result.documents);
    setRegisterState({
      kind: "parsed",
      fileName: state.fileName,
      preset: state.preset,
      rowCount: result.rowCount,
      documentsImported: result.documents.length,
      issues: result.issues,
      duplicate: summary.duplicate,
    });
  }

  async function handlePortalFile(file: File) {
    setPortalState({ kind: "parsing", fileName: file.name });
    const text = await readText(file);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      setPortalState({
        kind: "rejected",
        fileName: file.name,
        title: "Not valid JSON",
        message: "This file could not be read as JSON. Nothing was imported.",
      });
      return;
    }

    let parsed: PortalParseResult;
    try {
      parsed = parsePortalJson(json);
    } catch (err) {
      if (err instanceof PortalSchemaMismatchError) {
        setPortalState({
          kind: "rejected",
          fileName: file.name,
          title: err.title,
          message: err.message,
        });
      } else if (err instanceof UnknownPortalSchemaError) {
        setPortalState({
          kind: "rejected",
          fileName: file.name,
          title: "Unrecognised schema",
          message: err.message,
        });
      } else {
        setPortalState({
          kind: "rejected",
          fileName: file.name,
          title: "Could not read this file",
          message: err instanceof Error ? err.message : "Unknown error.",
        });
      }
      return;
    }

    const summary = await ingestPortal(client.id, periodId, text, parsed.documents, parsed.kind);
    setPortalState({
      kind: "parsed",
      fileName: file.name,
      schemaLabel: parsed.kind === "gstr2b" ? "GSTR-2B" : "IMS dashboard",
      documentCount: parsed.documents.length,
      duplicate: summary.duplicate,
    });
  }

  const registerReady = registerState.kind === "parsed";
  const portalReady = portalState.kind === "parsed";
  const canRunMatching = registerReady && portalReady;

  let disabledReason = "";
  if (!registerReady && !portalReady) {
    disabledReason =
      "Both files are needed. Drop the register first — the mapping wizard runs on it, then the portal file slots straight in.";
  } else if (!registerReady) {
    disabledReason = "Waiting for the purchase register to finish parsing.";
  } else if (!portalReady) {
    disabledReason =
      "Waiting for the portal download (IMS dashboard or GSTR-2B) to finish parsing.";
  }

  return (
    <AppShell
      clientId={client.id}
      clientName={client.name}
      clientGstin={client.gstin ?? ""}
      periodLabel={DEFAULT_PERIOD_LABEL}
      activeStep="import"
      client={client}
    >
      <div className="content">
        <h1 className="section-title">Import &mdash; {DEFAULT_PERIOD_LABEL}</h1>
        <p className="section-sub">
          Drop the purchase register and today&rsquo;s portal download. Matching runs once both
          parse clean.
        </p>

        <div className="slots">
          <FileDropSlot
            label="Purchase register"
            stateLabel={
              registerState.kind === "empty"
                ? "Empty"
                : registerState.kind === "mapping"
                  ? "Mapping"
                  : registerState.kind === "parsing"
                    ? "Parsing"
                    : registerState.kind === "parsed"
                      ? "Parsed"
                      : "Error"
            }
            stateClass={
              registerState.kind === "parsed"
                ? "ok"
                : registerState.kind === "error"
                  ? "bad"
                  : registerState.kind === "parsing"
                    ? "busy"
                    : ""
            }
            expect={
              <>
                Expecting <b>CSV</b> from Tally, Busy or Zoho
              </>
            }
            accept=".csv,text/csv"
            onFile={handleRegisterFile}
            testId="slot-register"
          >
            {registerState.kind === "empty" ? undefined : (
              <div>
                <div className="parsed-summary">
                  <span className="fname mono">{registerState.fileName}</span>
                </div>
                {registerState.kind === "mapping" && (
                  <>
                    <p className="detected">
                      Detected:{" "}
                      <b>
                        {registerState.preset === "unknown"
                          ? "Unrecognised source"
                          : `${registerState.preset[0].toUpperCase()}${registerState.preset.slice(1)}`}
                      </b>{" "}
                      &middot; {registerState.headers.length} columns
                    </p>
                    <MappingWizard
                      headers={registerState.headers}
                      initial={registerState.mapping}
                      carried={registerState.carried}
                      presetLabel={
                        registerState.carried
                          ? "carried from a saved mapping"
                          : registerState.preset === "unknown"
                            ? "unrecognised source — map manually"
                            : `${registerState.preset} preset`
                      }
                      onConfirm={(mapping) => confirmMapping(registerState, mapping)}
                    />
                  </>
                )}
                {registerState.kind === "parsing" && (
                  <div className="parsing">
                    <div
                      className="progress-track"
                      role="progressbar"
                      tabIndex={-1}
                      aria-valuenow={
                        registerState.rowsTotal
                          ? Math.round((registerState.rowsParsed / registerState.rowsTotal) * 100)
                          : 0
                      }
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        className="progress-fill"
                        style={{
                          width: `${registerState.rowsTotal ? Math.round((registerState.rowsParsed / registerState.rowsTotal) * 100) : 0}%`,
                        }}
                      />
                    </div>
                    <p className="progress-label">
                      Reading&hellip; <b>{registerState.rowsParsed}</b> of{" "}
                      {registerState.rowsTotal || "?"} rows
                    </p>
                  </div>
                )}
                {registerState.kind === "parsed" && (
                  <>
                    <span className="rows">{registerState.rowCount} rows</span>
                    <p className="detected">
                      <b>{registerState.documentsImported}</b> document
                      {registerState.documentsImported === 1 ? "" : "s"} imported
                      {registerState.duplicate && " — same file as last time, no new batch"}
                    </p>
                    <ValidationReport
                      issues={registerState.issues}
                      rowCount={registerState.rowCount}
                      importedCount={registerState.documentsImported}
                    />
                  </>
                )}
                {registerState.kind === "error" && (
                  <InlineAlert
                    variant="danger"
                    title="Could not parse this file"
                    body={registerState.message}
                  />
                )}
              </div>
            )}
          </FileDropSlot>

          <FileDropSlot
            label="Portal download"
            stateLabel={
              portalState.kind === "empty"
                ? "Empty"
                : portalState.kind === "parsing"
                  ? "Parsing"
                  : portalState.kind === "parsed"
                    ? "Parsed"
                    : "Rejected"
            }
            stateClass={
              portalState.kind === "parsed"
                ? "ok"
                : portalState.kind === "rejected"
                  ? "bad"
                  : portalState.kind === "parsing"
                    ? "busy"
                    : ""
            }
            expect={
              <>
                We expect the <b>IMS dashboard JSON</b> before the 14th, or <b>GSTR-2B JSON</b> from
                the 14th
                <span className="why">This slot accepts either and names what it found.</span>
              </>
            }
            accept=".json,application/json"
            onFile={handlePortalFile}
            testId="slot-portal"
          >
            {portalState.kind === "empty" ? undefined : (
              <div>
                <div className="parsed-summary">
                  <span className="fname mono">{portalState.fileName}</span>
                </div>
                {portalState.kind === "parsing" && <p className="detected">Reading&hellip;</p>}
                {portalState.kind === "parsed" && (
                  <p className="detected">
                    Detected: <b>{portalState.schemaLabel}</b> export &middot;{" "}
                    {portalState.documentCount} documents
                    {portalState.duplicate && " — same file as last time, no new batch"}
                  </p>
                )}
                {portalState.kind === "rejected" && (
                  <InlineAlert
                    variant="danger"
                    title={portalState.title}
                    body={portalState.message}
                  />
                )}
              </div>
            )}
          </FileDropSlot>
        </div>

        <div className="action-row">
          <button
            type="button"
            className="btn-primary"
            disabled={!canRunMatching}
            aria-describedby="why-disabled"
            data-testid="run-matching"
            onClick={() =>
              setMatchMessage(
                "Import complete — documents are in the store, ready for the worklist's matching pass.",
              )
            }
          >
            Run matching
          </button>
          {!canRunMatching && (
            <span className="disabled-reason" id="why-disabled">
              {disabledReason}
            </span>
          )}
        </div>

        {matchMessage && (
          <div style={{ marginTop: "16px" }}>
            <InlineAlert variant="success" title="Ready" body={matchMessage} />
          </div>
        )}
      </div>
    </AppShell>
  );
}
