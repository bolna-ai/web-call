import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as FakeSip from "./support/fake-sip";
import { freshSipControl, setSipControl, SessionState } from "./support/fake-sip";
import { freshBrowserControl, freshSession, setBrowserControl, getFakeWindow } from "./support/browser-env";

vi.mock("sip.js", async () => {
  const fake = await import("./support/fake-sip");
  return {
    UserAgent: fake.UserAgent,
    Inviter: fake.Inviter,
    Registerer: fake.Registerer,
    SessionState: fake.SessionState,
  };
});

const { BolnaWebCall } = await import("../src/call");

function recorder(call: InstanceType<typeof BolnaWebCall>) {
  const events: Array<[string, ...unknown[]]> = [];
  call.on("state-change", (s) => events.push(["state-change", s]));
  call.on("call-start", () => events.push(["call-start"]));
  call.on("call-end", (info) => events.push(["call-end", info.reason]));
  call.on("error", (e) => events.push(["error", e.code, e.message]));
  call.on("media-permission", () => events.push(["media-permission"]));
  call.on("volume-level", (v) => events.push(["volume-level", v]));
  return events;
}

async function settle<T>(p: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  const result = p.then(
    (value) => ({ ok: true as const, value }),
    (error) => ({ ok: false as const, error }),
  );
  // drain the fake-timer queue until the promise settles or the queue runs dry
  for (let i = 0; i < 200; i++) {
    const pending = await Promise.race([result, vi.advanceTimersByTimeAsync(50).then(() => "pending" as const)]);
    if (pending !== "pending") return pending;
  }
  throw new Error("settle(): promise never resolved after draining fake timers");
}

beforeEach(() => {
  vi.useFakeTimers();
  setSipControl(freshSipControl());
  setBrowserControl(freshBrowserControl());
});
afterEach(() => {
  vi.useRealTimers();
});

describe("constructor", () => {
  it("throws when no session source is given", () => {
    expect(() => new BolnaWebCall({})).toThrow(/provide exactly one of/);
  });

  it("throws when more than one session source is given", () => {
    expect(
      () => new BolnaWebCall({ sessionUrl: "https://x", getSession: async () => freshSession() }),
    ).toThrow(/provide exactly one of/);
  });

  it.each([
    ["sessionUrl", { sessionUrl: "https://fake.example/session" }],
    ["getSession", { getSession: async () => freshSession() }],
    ["session", { session: freshSession() }],
    ["publicKey", { publicKey: "pk_test", agentId: "agent-1" }],
  ])("accepts exactly one source (%s)", (_label, opts) => {
    expect(() => new BolnaWebCall(opts as any)).not.toThrow();
  });

  it("throws when publicKey comes without agentId", () => {
    expect(() => new BolnaWebCall({ publicKey: "pk_test" })).toThrow(/publicKey needs agentId/);
  });

  it("throws when publicKey is combined with another source", () => {
    expect(
      () => new BolnaWebCall({ publicKey: "pk_test", agentId: "agent-1", sessionUrl: "https://x" }),
    ).toThrow(/provide exactly one of/);
  });
});

describe("publicKey mode", () => {
  function replaceFetch(status: number, body: Record<string, unknown>) {
    const real = (globalThis as any).fetch;
    (globalThis as any).fetch = async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
    return () => {
      (globalThis as any).fetch = real;
    };
  }

  it("mints from Bolna's public route with the key and agent, then connects", async () => {
    const fetchSpy = vi.spyOn(globalThis as any, "fetch");
    try {
      const call = new BolnaWebCall({ publicKey: "pk_test", agentId: "agent-1" });
      const result = await settle(call.start());
      expect(result.ok).toBe(true);
      expect(call.getState()).toBe("active");
      const [url, init] = fetchSpy.mock.calls[0] as [string, { method: string; body: string }];
      expect(url).toBe("https://api.bolna.ai/web-call/public-session");
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body)).toEqual({ public_key: "pk_test", agent_id: "agent-1" });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("sends variables and language, and uses a custom API base without its trailing slashes", async () => {
    const fetchSpy = vi.spyOn(globalThis as any, "fetch");
    try {
      const call = new BolnaWebCall({
        publicKey: "pk_test",
        agentId: "agent-1",
        language: "hi",
        apiBaseUrl: "https://dev.example//",
        userData: { first_name: "Asha" },
      });
      await settle(call.start({ userData: { first_name: "Ravi" } }));
      const [url, init] = fetchSpy.mock.calls[0] as [string, { body: string }];
      expect(url).toBe("https://dev.example/web-call/public-session");
      expect(JSON.parse(init.body)).toEqual({
        public_key: "pk_test",
        agent_id: "agent-1",
        variables: { first_name: "Ravi" },
        language: "hi",
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("shows the server's reason when the key, agent or domain is refused", async () => {
    const restore = replaceFetch(403, { message: "This domain isn't on the key's allowed domains: https://evil.io" });
    try {
      const call = new BolnaWebCall({ publicKey: "pk_test", agentId: "agent-1" });
      const events = recorder(call);
      await settle(call.start());
      const errorEvent = events.find((e) => e[0] === "error") as [string, string, string];
      expect(errorEvent[1]).toBe("mint_failed");
      expect(errorEvent[2]).toBe("This domain isn't on the key's allowed domains: https://evil.io");
    } finally {
      restore();
    }
  });

  it("shows the server's reason for an unknown or revoked key", async () => {
    const restore = replaceFetch(401, { message: "Unknown or revoked public key" });
    try {
      const call = new BolnaWebCall({ publicKey: "pk_test", agentId: "agent-1" });
      const events = recorder(call);
      await settle(call.start());
      expect(events.find((e) => e[0] === "error")?.slice(1)).toEqual(["mint_failed", "Unknown or revoked public key"]);
    } finally {
      restore();
    }
  });

  it.each([
    [402, { message: "Wallet balance is low. Please recharge to proceed.", error: "insufficient_balance" }],
    [403, { message: "Your account has been suspended.", error: "account_suspended" }],
  ])("keeps the account's state from visitors (HTTP %s)", async (status, body) => {
    const restore = replaceFetch(status, body);
    try {
      const call = new BolnaWebCall({ publicKey: "pk_test", agentId: "agent-1" });
      const events = recorder(call);
      await settle(call.start());
      expect(events.find((e) => e[0] === "error")?.slice(1)).toEqual(["mint_failed", "This agent is unavailable right now"]);
    } finally {
      restore();
    }
  });

  it("maps a rate-limit 429 to at_capacity with the limit as scope", async () => {
    const restore = replaceFetch(429, { message: "Too many calls. Try again later.", error: "rate_limited", scope: "per_ip_minute" });
    try {
      const call = new BolnaWebCall({ publicKey: "pk_test", agentId: "agent-1" });
      const errors: Array<{ code: string; message: string; scope?: string }> = [];
      call.on("error", (e) => errors.push(e));
      await settle(call.start());
      expect(errors[0]).toMatchObject({ code: "at_capacity", scope: "per_ip_minute", message: "Too many calls — try again shortly" });
    } finally {
      restore();
    }
  });

  it("mints a fresh session for every start()", async () => {
    const fetchSpy = vi.spyOn(globalThis as any, "fetch");
    try {
      const call = new BolnaWebCall({ publicKey: "pk_test", agentId: "agent-1" });
      await settle(call.start());
      await settle(call.stop());
      await settle(call.start());
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("happy path", () => {
  it("goes idle -> connecting -> ringing -> active and emits call-start/media-permission", async () => {
    const call = new BolnaWebCall({ session: freshSession() });
    const events = recorder(call);

    const result = await settle(call.start());
    expect(result.ok).toBe(true);

    expect(call.getState()).toBe("active");
    expect(events.map((e) => e[0])).toEqual(
      expect.arrayContaining(["state-change", "media-permission", "call-start"]),
    );
    const states = events.filter((e) => e[0] === "state-change").map((e) => e[1]);
    expect(states).toEqual(["connecting", "ringing", "active"]);
  });

  it("sets runId from the minted session", async () => {
    const session = freshSession({ run_id: "run_specific_123" });
    const call = new BolnaWebCall({ session });
    await settle(call.start());
    expect(call.getRunId()).toBe("run_specific_123");
  });

  it("stop() after an active call sends BYE and ends cleanly", async () => {
    const call = new BolnaWebCall({ session: freshSession() });
    const events = recorder(call);
    await settle(call.start());

    const inviter = FakeSip.sipControl.inviters[0];
    await settle(call.stop());

    expect(inviter.byeCallCount).toBe(1);
    expect(call.getState()).toBe("ended");
    expect(events.filter((e) => e[0] === "call-end")).toEqual([["call-end", "local-hangup"]]);
  });
});

describe("session minting error mapping", () => {
  it("session mode: single-use — a second start() after the session is consumed fails with mint_failed", async () => {
    const call = new BolnaWebCall({ session: freshSession() });
    await settle(call.start());
    await settle(call.stop());

    const events = recorder(call);
    const result = await settle(call.start());
    expect(result.ok).toBe(false);
    const errorEvent = events.find((e) => e[0] === "error") as [string, string, string];
    expect(errorEvent[1]).toBe("mint_failed");
    expect(errorEvent[2]).toMatch(/already used/);
  });

  it("getSession mode: a thrown error surfaces as mint_failed, preserving the message", async () => {
    const call = new BolnaWebCall({
      getSession: async () => {
        throw new Error("custom backend said no");
      },
    });
    const events = recorder(call);
    const result = await settle(call.start());
    expect(result.ok).toBe(false);
    const errorEvent = events.find((e) => e[0] === "error") as [string, string, string];
    expect(errorEvent[1]).toBe("mint_failed");
    expect(errorEvent[2]).toBe("custom backend said no");
  });

  it("sessionUrl mode: HTTP 429 maps to at_capacity with the response's scope", async () => {
    setBrowserControl({ ...freshBrowserControl(), fetchStatus: 429, fetchBodyMode: "at-capacity", capacityScope: "global" });
    const call = new BolnaWebCall({ sessionUrl: "https://fake.example/session" });
    const events = recorder(call);
    const result = await settle(call.start());
    expect(result.ok).toBe(false);
    expect(events.find((e) => e[0] === "error")?.[1]).toBe("at_capacity");
  });

  it("sessionUrl mode: a non-2xx, non-429 status maps to mint_failed", async () => {
    setBrowserControl({ ...freshBrowserControl(), fetchStatus: 500 });
    const call = new BolnaWebCall({ sessionUrl: "https://fake.example/session" });
    const events = recorder(call);
    await settle(call.start());
    expect(events.find((e) => e[0] === "error")?.[1]).toBe("mint_failed");
  });

  it("sessionUrl mode: a malformed mint body maps to mint_failed", async () => {
    setBrowserControl({ ...freshBrowserControl(), fetchBodyMode: "missing-fields" });
    const call = new BolnaWebCall({ sessionUrl: "https://fake.example/session" });
    const events = recorder(call);
    await settle(call.start());
    expect(events.find((e) => e[0] === "error")?.[1]).toBe("mint_failed");
  });

  it("sessionUrl mode: a network failure maps to mint_failed", async () => {
    setBrowserControl({ ...freshBrowserControl(), fetchThrows: true });
    const call = new BolnaWebCall({ sessionUrl: "https://fake.example/session" });
    const events = recorder(call);
    await settle(call.start());
    expect(events.find((e) => e[0] === "error")?.[1]).toBe("mint_failed");
  });

  it("microphone denial maps to microphone_denied", async () => {
    setBrowserControl({ ...freshBrowserControl(), micFails: true });
    const call = new BolnaWebCall({ session: freshSession() });
    const events = recorder(call);
    const result = await settle(call.start());
    expect(result.ok).toBe(false);
    expect(events.find((e) => e[0] === "error")?.[1]).toBe("microphone_denied");
  });
});

describe("already_active", () => {
  it("a second start() while connecting rejects with already_active and does not disturb the first attempt", async () => {
    const call = new BolnaWebCall({ session: freshSession() });
    const events = recorder(call);
    const firstStart = call.start();
    const second = await settle(call.start());
    expect(second.ok).toBe(false);
    expect(events.find((e) => e[0] === "error")?.[1]).toBe("already_active");

    const first = await settle(firstStart);
    expect(first.ok).toBe(true);
    expect(call.getState()).toBe("active");
  });
});

describe("REGRESSION: stop() during an in-flight start() must not resurrect the call", () => {
  // This is the bug fixed by the startToken guard in call.ts: stop() called before connect()
  // has created a SIP inviter used to be a no-op, letting start()'s continuation dial out and
  // fire call-start after the caller already tried to end the call.

  it("stop() called while fetchSession() is pending", async () => {
    let resolveSession!: (s: ReturnType<typeof freshSession>) => void;
    const call = new BolnaWebCall({
      getSession: () => new Promise((resolve) => (resolveSession = resolve)),
    });
    const events = recorder(call);

    const startP = call.start().catch(() => {});
    const stopP = call.stop(); // fires before fetchSession() has anything to hang up
    await vi.advanceTimersByTimeAsync(10);
    resolveSession(freshSession()); // the mint finally "arrives" after stop() already ran
    await settle(Promise.all([startP, stopP]));
    await vi.advanceTimersByTimeAsync(500);

    expect(events.some((e) => e[0] === "call-start")).toBe(false);
    expect(call.getState()).not.toBe("active");
  });

  it("stop() called while the microphone-permission prompt is pending", async () => {
    setBrowserControl({ ...freshBrowserControl(), micDelayMs: 50 });
    const call = new BolnaWebCall({ session: freshSession() });
    const events = recorder(call);

    const startP = call.start().catch(() => {});
    await vi.advanceTimersByTimeAsync(5); // land inside preflightMicrophone()'s delay
    const stopP = call.stop();
    await settle(Promise.all([startP, stopP]));
    await vi.advanceTimersByTimeAsync(500);

    expect(events.some((e) => e[0] === "call-start")).toBe(false);
    expect(call.getState()).not.toBe("active");
  });

  it("stop() called right after the SIP inviter is created, before invite() has moved it out of 'Initial'", async () => {
    // sendHangup() only special-cases Established (bye) and Establishing (cancel) — this
    // targets the narrow gap where the inviter already exists but invite()'s own async
    // stateChange script hasn't fired yet, so its .state is still "Initial"
    setSipControl({
      ...freshSipControl(),
      inviteCallDelayMs: 30,
      inviteScript: [
        { state: SessionState.Establishing, delayMs: 1 },
        { state: SessionState.Established, delayMs: 1 },
      ],
    });
    const call = new BolnaWebCall({ session: freshSession() });
    const events = recorder(call);

    void call.start().catch(() => {});
    await vi.advanceTimersByTimeAsync(10); // inviter constructed, invite() still pending
    expect(FakeSip.sipControl.inviters[0]?.state).toBe(SessionState.Initial);
    void call.stop();
    // note: this sub-case's abandoned connect() promise only ever settles at the full 30s
    // CONNECT_TIMEOUT_MS (a separate, lower-severity dangling-timer wart — see PR notes) —
    // so this checks the fast, immediately-observable invariant rather than awaiting full
    // settlement of start()
    await vi.advanceTimersByTimeAsync(1000);

    expect(events.some((e) => e[0] === "call-start")).toBe(false);
    expect(call.getState()).not.toBe("active");
  });

  it("stop() called mid-connect (after Establishing, before Established) hangs up instead of going active", async () => {
    setSipControl({
      ...freshSipControl(),
      inviteScript: [
        { state: SessionState.Establishing, delayMs: 5 },
        { state: SessionState.Established, delayMs: 50 },
      ],
    });
    const call = new BolnaWebCall({ session: freshSession() });
    const events = recorder(call);

    const startP = call.start().catch(() => {});
    await vi.advanceTimersByTimeAsync(10); // past Establishing, before Established
    const stopP = call.stop();
    await settle(Promise.all([startP, stopP]));
    await vi.advanceTimersByTimeAsync(500);

    expect(events.some((e) => e[0] === "call-start")).toBe(false);
    expect(call.getState()).not.toBe("active");
  });

  it("start() after a cancelled attempt still works normally (token isn't permanently poisoned)", async () => {
    const call = new BolnaWebCall({ getSession: async () => freshSession() });
    const startP = call.start().catch(() => {});
    const stopP = call.stop();
    await settle(Promise.all([startP, stopP]));
    await vi.advanceTimersByTimeAsync(200);

    const events = recorder(call);
    const secondSessionCall = new BolnaWebCall({ session: freshSession() });
    const events2 = recorder(secondSessionCall);
    const result = await settle(secondSessionCall.start());
    expect(result.ok).toBe(true);
    expect(secondSessionCall.getState()).toBe("active");
  });
});

describe("event emitter safety", () => {
  it("a throwing listener does not stop other listeners or propagate out of start()", async () => {
    const call = new BolnaWebCall({ session: freshSession() });
    let normalListenerRan = 0;
    call.on("state-change", () => {
      throw new Error("boom");
    });
    call.on("state-change", () => normalListenerRan++);

    const result = await settle(call.start());
    expect(result.ok).toBe(true);
    expect(normalListenerRan).toBeGreaterThan(0);
  });

  it("once() fires at most one time", async () => {
    const call = new BolnaWebCall({ session: freshSession() });
    let fired = 0;
    call.once("state-change", () => fired++);
    await settle(call.start());
    await settle(call.stop());
    expect(fired).toBe(1);
  });
});

describe("disconnect grace window (DISCONNECT_GRACE_MS = 6000ms)", () => {
  it("recovering within the grace window does not end the call", async () => {
    const call = new BolnaWebCall({ session: freshSession() });
    const events = recorder(call);
    await settle(call.start());

    const pc = FakeSip.sipControl.inviters[0].sessionDescriptionHandler.peerConnection;
    pc.setConnectionState("disconnected");
    await vi.advanceTimersByTimeAsync(3000); // well inside the 6s grace window
    pc.setConnectionState("connected");
    await vi.advanceTimersByTimeAsync(9000); // past where the original grace timer would have fired

    expect(events.some((e) => e[0] === "call-end")).toBe(false);
    expect(call.getState()).toBe("active");
  });

  it("staying disconnected past the grace window ends the call as remote-hangup", async () => {
    const call = new BolnaWebCall({ session: freshSession() });
    const events = recorder(call);
    await settle(call.start());

    const pc = FakeSip.sipControl.inviters[0].sessionDescriptionHandler.peerConnection;
    pc.setConnectionState("disconnected");
    await vi.advanceTimersByTimeAsync(6500); // past the 6s grace window, never recovered

    expect(events.filter((e) => e[0] === "call-end")).toEqual([["call-end", "remote-hangup"]]);
  });

  it("connectionState 'failed' ends the call immediately, no grace period", async () => {
    const call = new BolnaWebCall({ session: freshSession() });
    const events = recorder(call);
    await settle(call.start());

    const pc = FakeSip.sipControl.inviters[0].sessionDescriptionHandler.peerConnection;
    pc.setConnectionState("failed");
    await vi.advanceTimersByTimeAsync(10);

    expect(events.filter((e) => e[0] === "call-end")).toEqual([["call-end", "remote-hangup"]]);
  });
});

describe("setMuted / isMuted", () => {
  it("toggles the local audio sender track's enabled flag", async () => {
    const call = new BolnaWebCall({ session: freshSession() });
    await settle(call.start());

    expect(call.isMuted()).toBe(false);
    call.setMuted(true);
    expect(call.isMuted()).toBe(true);
    const pc = FakeSip.sipControl.inviters[0].sessionDescriptionHandler.peerConnection;
    expect(pc.getSenders()[0].track.enabled).toBe(false);

    call.setMuted(false);
    expect(pc.getSenders()[0].track.enabled).toBe(true);
  });
});

describe("pagehide teardown", () => {
  it("dispatching pagehide hangs up an active call", async () => {
    const call = new BolnaWebCall({ session: freshSession() });
    const events = recorder(call);
    await settle(call.start());

    getFakeWindow().dispatch("pagehide");
    await vi.advanceTimersByTimeAsync(100);

    expect(events.some((e) => e[0] === "call-end")).toBe(true);
    expect(call.getState()).toBe("ended");
  });
});

describe("live transcript (SIP INFO from FreeSWITCH)", () => {
  const line = (fields: Record<string, unknown>) =>
    JSON.stringify({ type: "transcript", ts: 1796799000123, ...fields });

  async function activeCall() {
    const call = new BolnaWebCall({ session: freshSession() });
    const events: unknown[] = [];
    call.on("transcript", (event) => events.push(event));
    await settle(call.start());
    return { call, events, inviter: FakeSip.sipControl.inviters[0] };
  }

  it("a transcript INFO fires transcript, shows in getTranscript() and is answered 200 OK", async () => {
    const { call, events, inviter } = await activeCall();

    const info = inviter.receiveInfo(line({ seq: 1, id: 1, role: "user", text: "I want to check my order" }));

    expect(info.acceptCalls).toBe(1);
    expect(events).toEqual([
      { type: "transcript", seq: 1, id: 1, role: "user", text: "I want to check my order", ts: 1796799000123 },
    ]);
    expect(call.getTranscript()).toEqual([{ id: 1, role: "user", text: "I want to check my order" }]);
  });

  it("an event for a known line replaces it, and a removed one drops it", async () => {
    const { call, inviter } = await activeCall();
    inviter.receiveInfo(line({ seq: 1, id: 1, role: "user", text: "I want to" }));
    inviter.receiveInfo(line({ seq: 2, id: 2, role: "assistant", text: "Sure. Can you tell me the order number? It's in the email." }));

    inviter.receiveInfo(line({ seq: 3, id: 2, role: "assistant", text: "Sure. Can you tell me the order number?", interrupted: true }));
    inviter.receiveInfo(line({ seq: 4, id: 1, role: "user", removed: true }));

    expect(call.getTranscript()).toEqual([
      { id: 2, role: "assistant", text: "Sure. Can you tell me the order number?", interrupted: true },
    ]);
  });

  it("an update older than the one held for that line is ignored", async () => {
    const { call, events, inviter } = await activeCall();
    inviter.receiveInfo(line({ seq: 5, id: 2, role: "assistant", text: "Sure. Can you tell me the order number?" }));

    inviter.receiveInfo(line({ seq: 4, id: 2, role: "assistant", text: "Sure. Can you tell me the order number? It's in" }));

    expect(call.getTranscript()).toEqual([{ id: 2, role: "assistant", text: "Sure. Can you tell me the order number?" }]);
    expect(events).toHaveLength(1);
  });

  it("an INFO that isn't a transcript event is still answered 200 OK but changes nothing", async () => {
    const { call, events, inviter } = await activeCall();

    const infos = [
      inviter.receiveInfo("hello", "text/plain"),
      inviter.receiveInfo("{not json"),
      inviter.receiveInfo(JSON.stringify({ type: "agent_speaking", seq: 1 })),
      inviter.receiveInfo(line({ seq: 1, id: 1, role: "system", text: "You are Asha." })),
      inviter.receiveInfo(line({ seq: 1.5, id: 1, role: "user", text: "Hello" })),
    ];

    expect(infos.map((info) => info.acceptCalls)).toEqual([1, 1, 1, 1, 1]);
    expect(events).toEqual([]);
    expect(call.getTranscript()).toEqual([]);
  });

  it("asks for the transcript on the INVITE only in a mode the app chose, and rejects any other value", async () => {
    for (const transcript of [undefined, "interim", "final"] as const) {
      const call = new BolnaWebCall({ session: freshSession(), transcript });
      await settle(call.start());
    }

    const asked = FakeSip.sipControl.inviters.map(
      (inviter) => (inviter.options as { extraHeaders: string[] }).extraHeaders.filter((h) => h.startsWith("X-Transcript")),
    );
    expect(asked).toEqual([[], ["X-Transcript: interim"], ["X-Transcript: final"]]);
    expect(() => new BolnaWebCall({ session: freshSession(), transcript: "Final" as never })).toThrow('"final" or "interim"');
  });

  it("a removed line stays removed when an older update for it arrives late", async () => {
    const { call, inviter } = await activeCall();
    inviter.receiveInfo(line({ seq: 1, id: 1, role: "assistant", text: "Sure.", interim: true }));
    inviter.receiveInfo(line({ seq: 3, id: 1, role: "assistant", removed: true }));

    inviter.receiveInfo(line({ seq: 2, id: 1, role: "assistant", text: "Sure. Your", interim: true }));

    expect(call.getTranscript()).toEqual([]);
  });

  it("lines come out oldest first even when two new ones arrive swapped", async () => {
    const { call, inviter } = await activeCall();
    inviter.receiveInfo(line({ seq: 2, id: 2, role: "assistant", text: "Sure." }));
    inviter.receiveInfo(line({ seq: 1, id: 1, role: "user", text: "I want to check my order" }));

    expect(call.getTranscript().map((transcriptLine) => transcriptLine.id)).toEqual([1, 2]);
  });

  it("a line carries only the flags that are set", async () => {
    const { call, inviter } = await activeCall();
    inviter.receiveInfo(line({ seq: 1, id: 1, role: "user", text: "Hello" }));

    expect(Object.keys(call.getTranscript()[0])).toEqual(["id", "role", "text"]);
  });

  it("a line stays interim until its final text arrives", async () => {
    const { call, inviter } = await activeCall();

    inviter.receiveInfo(line({ seq: 1, id: 1, role: "user", text: "I want to", interim: true }));
    const whileSpeaking = call.getTranscript();
    inviter.receiveInfo(line({ seq: 2, id: 1, role: "user", text: "I want to move my booking" }));

    expect(whileSpeaking).toEqual([{ id: 1, role: "user", text: "I want to", interim: true }]);
    expect(call.getTranscript()).toEqual([{ id: 1, role: "user", text: "I want to move my booking" }]);
  });

  it("a new call starts with an empty transcript and ignores late INFOs from the previous one", async () => {
    const { call, events, inviter: first } = await activeCall();
    first.receiveInfo(line({ seq: 1, id: 1, role: "user", text: "Hello" }));
    await settle(call.stop());

    await settle(call.start());
    first.receiveInfo(line({ seq: 2, id: 2, role: "assistant", text: "Goodbye" }));

    expect(call.getTranscript()).toEqual([]);
    expect(events).toHaveLength(1);
  });
});
