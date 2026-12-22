// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S9 packet point 2: the optimistic/revert reducer, tested without a DOM.
 * The React wrapper (`use-worklist-actions.ts`) only sequences these events
 * around a `Store.applyAction` call; the state machine itself lives here.
 */
import { describe, expect, it } from "vitest";
import { ROW_ACTION_INITIAL, actionOf, rowActionsReducer, targetStateOf, viewOf } from "./actions";

describe("actionOf", () => {
  it("hides the action that would re-request the current state", () => {
    expect(actionOf("accepted")).toBe("accept");
    expect(actionOf("rejected")).toBe("reject");
    expect(actionOf("pending")).toBe("pend");
  });

  it("hides nothing for an open row, and everything for a deemed one", () => {
    expect(actionOf("open")).toBeNull();
    expect(actionOf("deemed")).toBeNull(); // deemed hides all three by other means (D-031)
  });
});

describe("targetStateOf", () => {
  it("maps each ImsAction to the DocState it requests", () => {
    expect(targetStateOf("accept")).toBe("accepted");
    expect(targetStateOf("reject")).toBe("rejected");
    expect(targetStateOf("pend")).toBe("pending");
  });
});

describe("rowActionsReducer", () => {
  const empty = new Map();

  it("seeds a row's initial state once, and never overwrites a touched row", () => {
    let s = rowActionsReducer(empty, { type: "seed", docId: "d1", state: "open" });
    expect(viewOf(s, "d1")).toEqual({ state: "open", gateMessage: null, changedBack: false });

    s = rowActionsReducer(s, { type: "optimistic", docId: "d1", to: "accepted" });
    // A late seed read racing the optimistic update must not clobber it.
    s = rowActionsReducer(s, { type: "seed", docId: "d1", state: "open" });
    expect(viewOf(s, "d1").state).toBe("accepted");
  });

  it("optimistic then confirmed leaves the row on the confirmed state, reason cleared", () => {
    let s = rowActionsReducer(empty, { type: "seed", docId: "d1", state: "open" });
    s = rowActionsReducer(s, { type: "optimistic", docId: "d1", to: "rejected" });
    expect(viewOf(s, "d1").state).toBe("rejected");
    s = rowActionsReducer(s, { type: "confirmed", docId: "d1", to: "rejected" });
    expect(viewOf(s, "d1")).toEqual({ state: "rejected", gateMessage: null, changedBack: false });
  });

  it("a gate refusal reverts to the prior state and carries the kernel's message", () => {
    let s = rowActionsReducer(empty, { type: "seed", docId: "cn1", state: "open" });
    s = rowActionsReducer(s, { type: "optimistic", docId: "cn1", to: "pending" });
    s = rowActionsReducer(s, {
      type: "refused",
      docId: "cn1",
      from: "open",
      message: "a credit note may be kept pending for 1 tax period only",
    });
    expect(viewOf(s, "cn1")).toEqual({
      state: "open",
      gateMessage: "a credit note may be kept pending for 1 tax period only",
      changedBack: false,
    });
  });

  it("a forced write failure reverts and flags changedBack, with no gate message", () => {
    let s = rowActionsReducer(empty, { type: "seed", docId: "d2", state: "open" });
    s = rowActionsReducer(s, { type: "optimistic", docId: "d2", to: "accepted" });
    s = rowActionsReducer(s, { type: "reverted", docId: "d2", from: "open" });
    expect(viewOf(s, "d2")).toEqual({ state: "open", gateMessage: null, changedBack: true });
  });

  it("a later successful action clears a stale changedBack/gateMessage flag", () => {
    let s = rowActionsReducer(empty, { type: "seed", docId: "d3", state: "open" });
    s = rowActionsReducer(s, { type: "reverted", docId: "d3", from: "open" });
    s = rowActionsReducer(s, { type: "optimistic", docId: "d3", to: "accepted" });
    s = rowActionsReducer(s, { type: "confirmed", docId: "d3", to: "accepted" });
    expect(viewOf(s, "d3")).toEqual({ state: "accepted", gateMessage: null, changedBack: false });
  });
});

describe("viewOf", () => {
  it("returns the initial view for an unknown or null doc id", () => {
    expect(viewOf(new Map(), null)).toBe(ROW_ACTION_INITIAL);
    expect(viewOf(new Map(), "missing")).toBe(ROW_ACTION_INITIAL);
  });
});
