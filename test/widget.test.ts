import { describe, expect, it, vi } from "vitest";

const { calls, FakeCall } = vi.hoisted(() => {
  const calls: InstanceType<typeof FakeCall>[] = [];
  class FakeCall {
    handlers: Record<string, (...args: unknown[]) => void> = {};
    lines: unknown[] = [];
    constructor(public options: Record<string, unknown>) {
      calls.push(this);
    }
    on(event: string, handler: (...args: unknown[]) => void) {
      this.handlers[event] = handler;
    }
    async start() {}
    getTranscript() {
      return this.lines;
    }
    emit(event: string, ...args: unknown[]) {
      this.handlers[event]?.(...args);
    }
  }
  return { calls, FakeCall };
});
vi.mock("../src/call", () => ({ BolnaWebCall: FakeCall }));

import { BolnaWidget, phaseForError, widgetText } from "../src/widget";

describe("widget wording", () => {
  it("shows the subheading until a call starts", () => {
    expect(widgetText("idle", "Say in any language you speak")).toEqual({
      status: "Say in any language you speak",
      action: "Start a voice call",
    });
  });

  it.each([
    ["connecting", "Connecting…", "Cancel call"],
    ["active", "Listening, tap to end", "End call"],
    ["busy", "All lines are busy, try again shortly", "Try the call again"],
    ["mic-blocked", "Allow the microphone to talk", "Try the call again"],
    ["failed", "Couldn't connect, try again", "Try the call again"],
    ["unavailable", "Unavailable right now", "Try the call again"],
  ] as const)("%s", (phase, status, action) => {
    expect(widgetText(phase, "unused")).toEqual({ status, action });
  });
});

describe("what a failed call leaves on screen", () => {
  it.each([
    ["at_capacity", "busy"],
    ["microphone_denied", "mic-blocked"],
    ["mint_failed", "unavailable"],
    ["connect_failed", "failed"],
    ["call_rejected", "failed"],
    ["autoplay_blocked", "failed"],
  ] as const)("%s -> %s", (code, phase) => {
    expect(phaseForError({ code, message: "" })).toBe(phase);
  });
});

describe("<bolna-widget> live transcript", () => {
  // the constructor needs a shadow root, which Node has not got; toggleCall reads only these fields
  function widgetWith(attributes: Record<string, string>) {
    const widget = Object.assign(Object.create(BolnaWidget.prototype), { phase: "idle", call: null });
    const dispatched: CustomEvent[] = [];
    widget.getAttribute = (name: string) => attributes[name] ?? null;
    widget.dispatchEvent = (event: CustomEvent) => dispatched.push(event) > 0;
    widget.showPhase = () => {};
    widget.style = { setProperty() {} };
    return { widget, dispatched };
  }

  it("passes the transcript attribute to the call, re-sends each transcript event and returns the call's lines", async () => {
    const { widget, dispatched } = widgetWith({ "public-key": "pk_test", "agent-id": "agent-1", transcript: "interim" });
    await widget.toggleCall();
    const call = calls.at(-1)!;
    const event = { type: "transcript", seq: 1, id: 1, role: "user", text: "Hello", interim: true, ts: 1 };
    call.lines = [{ id: 1, role: "user", text: "Hello", interim: true }];

    call.emit("transcript", event);

    expect(call.options.transcript).toBe("interim");
    expect(dispatched.filter((e) => e.type === "transcript").map((e) => e.detail)).toEqual([event]);
    expect(widget.getTranscript()).toEqual(call.lines);
  });

  it("ignores an unknown transcript attribute with a warning and still starts the call", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { widget } = widgetWith({ "public-key": "pk_test", "agent-id": "agent-1", transcript: "Final" });

    await widget.toggleCall();

    expect(calls.at(-1)!.options.transcript).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"Final"'));
    warn.mockRestore();
  });
});
