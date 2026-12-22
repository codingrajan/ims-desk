// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Worker parse seam (D-043, role 4; S3 packet): wires `parse-core.ts`'s
 * pure logic to a postMessage protocol. `handleParseMessage` is the unit
 * of test — feed it an inbound message and a `post` callback, no real
 * Worker thread needed (the S3 unit test drives it through a
 * `MessageChannel`, both ports live in the same Vitest process). The
 * bottom guard wires the same handler to `self` when this module is
 * actually instantiated as a dedicated Worker; it is a no-op in every
 * other context (Vitest's "node" environment included).
 */
import { type ParseRequest, type ParseResult, parseAndValidate } from "./parse-core";

export interface ParseInMessage {
  type: "parse";
  request: ParseRequest;
}

export interface ProgressOutMessage {
  type: "progress";
  rowsParsed: number;
  rowsTotal: number;
}

export interface ResultOutMessage {
  type: "result";
  result: ParseResult;
}

export type WorkerOutMessage = ProgressOutMessage | ResultOutMessage;

/**
 * Handle one inbound `parse` message: runs `parseAndValidate`, posting a
 * `progress` message per row (in order) and one final `result` message.
 * `post` is whatever the caller wants "postMessage" to mean — a real
 * `MessagePort.postMessage`, or a plain array-collecting function in a test.
 */
export function handleParseMessage(
  message: ParseInMessage,
  post: (msg: WorkerOutMessage) => void,
): void {
  if (message.type !== "parse") return;
  const result = parseAndValidate(message.request, (rowsParsed, rowsTotal) => {
    post({ type: "progress", rowsParsed, rowsTotal });
  });
  post({ type: "result", result });
}

interface InboundEvent {
  data: ParseInMessage;
}

interface WorkerGlobalScope {
  postMessage: (msg: WorkerOutMessage) => void;
  onmessage: ((event: InboundEvent) => void) | null;
}

function getWorkerScope(): WorkerGlobalScope | undefined {
  if (typeof self === "undefined") return undefined;
  const candidate = self as unknown as Partial<WorkerGlobalScope>;
  if (typeof candidate.postMessage !== "function") return undefined;
  return candidate as WorkerGlobalScope;
}

const workerScope = getWorkerScope();
if (workerScope) {
  workerScope.onmessage = (event) => {
    handleParseMessage(event.data, (msg) => workerScope.postMessage(msg));
  };
}
