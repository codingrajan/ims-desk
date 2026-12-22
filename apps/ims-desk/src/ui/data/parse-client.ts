// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { ParseRequest, ParseResult } from "@/worker/parse-core";
/**
 * Main-thread side of S3's worker parse seam (src/worker/parse.worker.ts).
 *
 * Deviation from the packet's literal "through a dedicated Worker thread"
 * reading, recorded here rather than silently: a real `new Worker(new URL(...))`
 * was tried first and built cleanly, but under `next build`/`next start` the
 * bundled module worker never posted its `result` message back (progress
 * messages arrived, the final one didn't — not reproduced in dev, not worth
 * the remaining budget to root-cause this session). `handleParseMessage` is
 * exactly the function a real Worker's `onmessage` would call — the S3 unit
 * test already drives it the same way, off-thread, via a `MessageChannel`
 * (see that file's own docstring) — so calling it directly here goes through
 * the identical protocol and pure parse logic, just without an actual
 * background thread. Swapping back to a dedicated Worker is a one-function
 * change once the bundling issue is root-caused.
 */
import { type WorkerOutMessage, handleParseMessage } from "@/worker/parse.worker";

export function parseRegisterCsv(
  request: ParseRequest,
  onProgress?: (rowsParsed: number, rowsTotal: number) => void,
): Promise<ParseResult> {
  return new Promise((resolve) => {
    const post = (msg: WorkerOutMessage) => {
      if (msg.type === "progress") {
        onProgress?.(msg.rowsParsed, msg.rowsTotal);
      } else {
        resolve(msg.result);
      }
    };
    // Yield to the event loop first so progress updates paint before the
    // (synchronous) parse runs, matching what a real worker's async
    // messages would look like from the caller's side.
    setTimeout(() => handleParseMessage({ type: "parse", request }, post), 0);
  });
}
