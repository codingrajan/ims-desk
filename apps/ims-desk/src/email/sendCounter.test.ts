// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { memoryKV } from "@/store/kv";
import { beforeEach, describe, expect, it } from "vitest";
import { DAILY_SEND_CAP, makeSendCounter } from "./sendCounter";

const DAY1 = new Date("2026-09-11T04:00:00Z"); // 09:30 IST
const DAY1_LATER = new Date("2026-09-11T15:00:00Z"); // 20:30 IST, same IST day
const DAY2 = new Date("2026-09-12T04:00:00Z"); // next IST day

let kv: ReturnType<typeof memoryKV>;

beforeEach(() => {
  kv = memoryKV();
});

describe("makeSendCounter", () => {
  it("increments within the same IST day", async () => {
    const counter = makeSendCounter(kv);
    expect(await counter.increment(DAY1)).toEqual({ ok: true, count: 1 });
    expect(await counter.increment(DAY1_LATER)).toEqual({ ok: true, count: 2 });
    expect(await counter.countFor(DAY1)).toBe(2);
  });

  it("resets on a new IST day", async () => {
    const counter = makeSendCounter(kv);
    await counter.increment(DAY1);
    expect(await counter.increment(DAY2)).toEqual({ ok: true, count: 1 });
  });

  it("refuses the (cap+1)th send of the day — the T4 tripwire", async () => {
    const counter = makeSendCounter(kv, 3);
    await counter.increment(DAY1);
    await counter.increment(DAY1);
    await counter.increment(DAY1);
    expect(await counter.increment(DAY1)).toEqual({ ok: false, count: 3 });
  });

  it("default cap is 60 (D-043 T4)", () => {
    expect(DAILY_SEND_CAP).toBe(60);
  });
});
