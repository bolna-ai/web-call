import { describe, expect, it } from "vitest";

import { phaseForError, widgetText } from "../src/widget";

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
