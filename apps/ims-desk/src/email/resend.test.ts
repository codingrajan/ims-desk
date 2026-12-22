// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { memoryKV } from "@/store/kv";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sendEmail } from "./resend";
import { makeSendCounter } from "./sendCounter";

const NOW = new Date("2026-09-11T04:00:00Z");

/** D-052: no test may reach the network. Any call proves a wiring bug. */
const throwingFetchMock = vi.fn(() => {
  throw new Error("network call attempted in a test — never allowed (D-052)");
});
const throwingFetch = throwingFetchMock as unknown as typeof fetch;

let kv: ReturnType<typeof memoryKV>;

beforeEach(() => {
  kv = memoryKV();
  throwingFetchMock.mockClear();
});

describe("sendEmail", () => {
  it("without RESEND_API_KEY: NotConfigured, never touches fetch", async () => {
    const counter = makeSendCounter(kv);
    const result = await sendEmail(
      { to: ["ops@firm.invalid"], subject: "s", text: "t" },
      { now: NOW, counter, fetchImpl: throwingFetch, apiKey: undefined },
    );
    expect(result).toEqual({
      ok: false,
      code: "not_configured",
      message: "RESEND_API_KEY is not set",
    });
    expect(throwingFetchMock).not.toHaveBeenCalled();
  });

  it("with a key but the day's cap already spent: refuses before touching fetch", async () => {
    const counter = makeSendCounter(kv, 1);
    await counter.increment(NOW); // spend the only slot
    const result = await sendEmail(
      { to: ["ops@firm.invalid"], subject: "s", text: "t" },
      { now: NOW, counter, fetchImpl: throwingFetch, apiKey: "re_test_key" },
    );
    expect(result).toMatchObject({ ok: false, code: "cap_reached" });
    expect(throwingFetchMock).not.toHaveBeenCalled();
  });

  it("with a key and headroom: calls the Resend REST endpoint once", async () => {
    const counter = makeSendCounter(kv);
    const okFetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    const okFetch = okFetchMock as unknown as typeof fetch;
    const result = await sendEmail(
      { to: ["ops@firm.invalid"], subject: "s", text: "t" },
      { now: NOW, counter, fetchImpl: okFetch, apiKey: "re_test_key" },
    );
    expect(result).toEqual({ ok: true });
    expect(okFetchMock).toHaveBeenCalledTimes(1);
    expect(okFetchMock).toHaveBeenCalledWith(
      "https://api.resend.com/emails",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("a non-2xx Resend response is a typed send_failed, not a throw", async () => {
    const counter = makeSendCounter(kv);
    const badFetchMock = vi.fn(async () => new Response(null, { status: 500 }));
    const badFetch = badFetchMock as unknown as typeof fetch;
    const result = await sendEmail(
      { to: ["ops@firm.invalid"], subject: "s", text: "t" },
      { now: NOW, counter, fetchImpl: badFetch, apiKey: "re_test_key" },
    );
    expect(result).toMatchObject({ ok: false, code: "send_failed" });
  });
});
