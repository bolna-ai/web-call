import { Inviter, Registerer, SessionState, UserAgent } from "sip.js";

import { Emitter } from "./events";
import type {
  BolnaWebCallEvents,
  BolnaWebCallOptions,
  CallError,
  CallState,
  ErrorCode,
  Session,
  TranscriptEvent,
  TranscriptLine,
} from "./types";

const DIAL_EXTENSION = "7000";
const DEFAULT_API_BASE_URL = "https://api.bolna.ai";
const CONNECT_TIMEOUT_MS = 30_000;
const VOLUME_INTERVAL_MS = 100;
// A brief 'disconnected' is often a transient ICE blip that recovers; only end the call
// if it stays down this long. 'failed'/'closed' end immediately (no grace).
const DISCONNECT_GRACE_MS = 6_000;

const DEFAULT_AUDIO: MediaTrackConstraints = {
  // browser AEC/NS/AGC kill speaker→mic echo at the source — the right layer for it
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

class WebCallError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public scope?: string,
    public cause2?: unknown,
  ) {
    super(message);
    this.name = "WebCallError";
  }
}

export class BolnaWebCall extends Emitter<BolnaWebCallEvents> {
  private options: BolnaWebCallOptions;
  private state: CallState = "idle";
  private runId: string | null = null;
  private userAgent: UserAgent | null = null;
  private inviter: Inviter | null = null;
  private audioElement: HTMLAudioElement | null = null;
  private createdAudioElement = false;
  private audioContext: AudioContext | null = null;
  private volumeTimer: ReturnType<typeof setInterval> | null = null;
  private pagehideHandler: (() => void) | null = null;
  private connWatchTimer: ReturnType<typeof setTimeout> | null = null;
  private watchedPc: RTCPeerConnection | null = null;
  private onConnState: (() => void) | null = null;
  private onIceState: (() => void) | null = null;
  private endedByUs = false;
  private muted = false;
  private lines = new Map<number, TranscriptLine & { seq: number }>();
  // line id -> seq of its removal: an older update for that line arriving late must not bring it back
  private removed = new Map<number, number>();
  // identifies the in-flight start() attempt; stop() clears it so a pending fetchSession()/
  // preflightMicrophone()/connect() that resumes later knows it was cancelled and must not
  // resurrect a call the caller already tried to end
  private startToken: symbol | null = null;

  constructor(options: BolnaWebCallOptions) {
    super();
    const sources = [options.sessionUrl, options.getSession, options.session, options.publicKey].filter(Boolean);
    if (sources.length !== 1) {
      throw new Error("BolnaWebCall: provide exactly one of sessionUrl, getSession, session, or publicKey");
    }
    const transcript: unknown = options.transcript;
    if (transcript !== undefined && transcript !== "final" && transcript !== "interim") {
      throw new Error(`BolnaWebCall: transcript must be "final" or "interim", not ${JSON.stringify(transcript)}`);
    }
    if (options.publicKey && !options.agentId) {
      throw new Error("BolnaWebCall: publicKey needs agentId");
    }
    this.options = options;
  }

  getState(): CallState {
    return this.state;
  }

  getRunId(): string | null {
    return this.runId;
  }

  /** The current call's live transcript, oldest line first (cleared when a new call starts). */
  getTranscript(): TranscriptLine[] {
    return [...this.lines.values()].sort((a, b) => a.id - b.id).map(({ seq, ...line }) => line);
  }

  isMuted(): boolean {
    return this.muted;
  }

  /** Mute/unmute the microphone (local track toggle — the call stays up). */
  setMuted(muted: boolean): void {
    this.muted = muted;
    const pc = this.peerConnection();
    if (!pc) return;
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind === "audio") sender.track.enabled = !muted;
    }
  }

  /** Start a call: mint session → mic permission → connect → resolves once the agent answers.
   *  Call from a user gesture (click) so audio playback is allowed.
   *  `options.userData` overrides the constructor's userData for this call. */
  async start(options?: { userData?: Record<string, unknown> }): Promise<void> {
    if (this.state !== "idle" && this.state !== "ended") {
      // one attempt at a time: rapid re-clicks would each mint a fresh run_id holding a
      // concurrency slot, and the connect burst can trip the edge's anti-flood ban
      throw this.fail("already_active", "A call is already in progress");
    }
    const token = (this.startToken = Symbol("start"));
    this.endedByUs = false;
    this.muted = false;
    this.lines.clear();
    this.removed.clear();
    this.setState("connecting");

    try {
      const session = await this.fetchSession(options?.userData ?? this.options.userData);
      // stop() was called while the session was minting — abandon before dialing anything
      if (token !== this.startToken) return;
      this.runId = session.run_id;

      // acquire the mic BEFORE signaling: permission-denied fails fast and no slot-holding
      // SIP dialog is created for a call that can never have audio
      const audioConstraints = { ...DEFAULT_AUDIO, ...(this.options.audio ?? {}) };
      await this.preflightMicrophone(audioConstraints);
      // stop() was called during the mic-permission prompt — abandon before dialing
      if (token !== this.startToken) return;
      this.emit("media-permission");

      await this.connect(session, audioConstraints);
      if (token !== this.startToken) {
        // stop() was called mid-connect: a real SIP dialog now exists (stop()'s own
        // sendHangup ran too early to see it) — hang it up instead of going "active"
        await this.sendHangup();
        this.teardown("local-hangup", false);
        return;
      }
      this.setState("active");
      this.emit("call-start");
    } catch (err) {
      // a cancelled attempt failing on its way out (e.g. connect() throwing after stop()
      // already tore everything down) isn't a user-facing error — stop() already handled it
      if (token !== this.startToken) return;
      const callError = this.toCallError(err);
      this.emit("error", callError);
      this.teardown("failed", false);
      throw err;
    }
  }

  /** Hang up and release everything. Safe to call in any state (idempotent). */
  async stop(): Promise<void> {
    if (this.state === "idle" || this.state === "ended") return;
    this.startToken = null; // invalidate any in-flight start() so it can't resurrect the call
    this.endedByUs = true;
    await this.sendHangup();
    this.teardown("local-hangup");
  }

  // ------------------------------------------------------------------
  // session minting
  // ------------------------------------------------------------------

  private async fetchSession(userData?: Record<string, unknown>): Promise<Session> {
    const { session, getSession, sessionUrl, publicKey } = this.options;
    try {
      if (!session && !getSession && !sessionUrl && !publicKey) {
        // a session-mode instance was already used: its single-use SIP credential is gone
        // and there is no minting source to fetch a fresh one — construct a new instance
        throw new WebCallError(
          "mint_failed",
          "This session was already used — create a new BolnaWebCall with a fresh session (SIP credentials are single-use, 120s TTL)",
        );
      }
      if (session) {
        // single-use: a session's SIP credential is consumed by its first call
        this.options = { ...this.options, session: undefined };
        return session;
      }
      if (getSession) return await getSession();
      const request = publicKey
        ? this.publicSessionRequest(userData)
        : {
            url: sessionUrl!,
            // user_data rides to your proxy, which forwards it to /web-call/freeswitch-session —
            // Bolna substitutes it into the agent prompt + welcome message (telephony parity)
            body: userData ? { user_data: userData } : {},
          };
      const response = await fetch(request.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request.body),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}) as Record<string, unknown>);
        if (response.status === 429) {
          throw new WebCallError(
            "at_capacity",
            body.error === "rate_limited"
              ? "Too many calls — try again shortly"
              : "Concurrent web-call limit reached — try again shortly",
            typeof body.scope === "string" ? body.scope : undefined,
          );
        }
        // Bolna's public route says which check refused the call (key, agent, domain, variables). Account
        // refusals (wallet, suspension) carry an `error` code and get a neutral line, since visitors see it.
        let reason: string | null = null;
        if (publicKey) {
          reason = body.error ? "This agent is unavailable right now" : typeof body.message === "string" ? body.message : null;
        }
        throw new WebCallError("mint_failed", reason ?? `Session mint failed: HTTP ${response.status}`);
      }
      const minted = (await response.json()) as Session;
      if (!minted.run_id || !minted.wss_url || !minted.sip_username) {
        throw new WebCallError("mint_failed", "Session mint returned an unexpected shape");
      }
      return minted;
    } catch (err) {
      if (err instanceof WebCallError) throw err;
      // preserve the consumer's message (e.g. a getSession() that maps its backend's 429
      // into user-facing text) instead of flattening every failure to one generic string
      const message =
        err instanceof Error && err.message ? err.message : "Could not reach the session endpoint";
      throw new WebCallError("mint_failed", message, undefined, err);
    }
  }

  private publicSessionRequest(userData?: Record<string, unknown>): { url: string; body: Record<string, unknown> } {
    const { publicKey, agentId, language, apiBaseUrl } = this.options;
    let base = apiBaseUrl ?? DEFAULT_API_BASE_URL;
    while (base.endsWith("/")) base = base.slice(0, -1);
    const body: Record<string, unknown> = { public_key: publicKey, agent_id: agentId };
    if (userData) body.variables = userData;
    if (language) body.language = language;
    return { url: `${base}/web-call/public-session`, body };
  }

  // ------------------------------------------------------------------
  // media
  // ------------------------------------------------------------------

  private async preflightMicrophone(constraints: MediaTrackConstraints): Promise<void> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
      // permission is what we needed; SIP.js re-acquires with the same constraints instantly
      stream.getTracks().forEach((track) => track.stop());
    } catch (err) {
      throw new WebCallError("microphone_denied", "Microphone access was denied", undefined, err);
    }
  }

  private ensureAudioElement(): HTMLAudioElement {
    if (this.options.audioElement) return this.options.audioElement;
    if (!this.audioElement) {
      this.audioElement = document.createElement("audio");
      this.audioElement.autoplay = true;
      this.audioElement.style.display = "none";
      document.body.appendChild(this.audioElement);
      this.createdAudioElement = true;
    }
    return this.audioElement;
  }

  private attachRemoteAudio(): void {
    const pc = this.peerConnection();
    if (!pc) return;
    const stream = new MediaStream();
    pc.getReceivers().forEach((receiver) => {
      if (receiver.track) stream.addTrack(receiver.track);
    });
    const element = this.ensureAudioElement();
    element.srcObject = stream;
    element.play().catch((err) => {
      this.emit(
        "error",
        this.toCallError(
          new WebCallError(
            "autoplay_blocked",
            "Browser blocked audio playback — call start() from a user gesture (e.g. a click handler)",
            undefined,
            err,
          ),
        ),
      );
    });
    this.startVolumeMeter(stream);
  }

  private startVolumeMeter(stream: MediaStream): void {
    try {
      this.audioContext = new AudioContext();
      const source = this.audioContext.createMediaStreamSource(stream);
      const analyser = this.audioContext.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const samples = new Uint8Array(analyser.frequencyBinCount);
      this.volumeTimer = setInterval(() => {
        analyser.getByteFrequencyData(samples);
        let sum = 0;
        for (const value of samples) sum += value;
        this.emit("volume-level", Math.min(1, sum / samples.length / 128));
      }, VOLUME_INTERVAL_MS);
    } catch {
      // volume metering is best-effort; never fail a call over it
    }
  }

  // ------------------------------------------------------------------
  // signaling
  // ------------------------------------------------------------------

  private async connect(session: Session, audioConstraints: MediaTrackConstraints): Promise<void> {
    const host = new URL(session.wss_url).hostname;
    // the Kamailio-mode credential contains ':' (illegal in a SIP URI user part) — the URI
    // user is the plain run_id and the full ephemeral username travels only in the digest
    const uriUser = session.sip_register ? session.sip_username : session.run_id;
    const uri = UserAgent.makeURI(`sip:${uriUser}@${host}`);
    const target = UserAgent.makeURI(`sip:${DIAL_EXTENSION}@${host}`);
    if (!uri || !target) throw new WebCallError("connect_failed", "Invalid session wss_url");

    const userAgent = new UserAgent({
      uri,
      transportOptions: { server: session.wss_url },
      authorizationUsername: session.sip_username,
      authorizationPassword: session.sip_password,
      logLevel: this.options.debug ? "debug" : "error",
      sessionDescriptionHandlerFactoryOptions: {
        // SIP-over-WSS to FreeSWITCH is non-trickle: the INVITE can't go out until ICE gathering
        // finishes. The mint hands out many TURN relays (env host ×3 transports + every live
        // node), and the slow tcp/tls relay allocations drag gathering to SIP.js's ~5s default —
        // that's the whole connect delay. Cap it: the fast host/srflx/UDP-relay candidates gather
        // well within 2s (calls use the UDP relay), so the INVITE goes out promptly and only the
        // slow relay candidates we don't need (when UDP works) get dropped.
        iceGatheringTimeout: 2000,
        peerConnectionConfiguration: {
          // ICE servers come only from the mint: per-call HMAC TURN credentials
          iceServers: session.ice_servers,
          ...(this.options.iceTransportPolicy
            ? { iceTransportPolicy: this.options.iceTransportPolicy }
            : {}),
        },
      },
    });
    this.userAgent = userAgent;

    try {
      await userAgent.start();
      if (session.sip_register) {
        await new Registerer(userAgent).register();
      }
    } catch (err) {
      throw new WebCallError("connect_failed", "Could not connect to the call server", undefined, err);
    }

    const transcript = this.options.transcript;
    const inviter = new Inviter(userAgent, target, {
      extraHeaders: [
        `X-Agent-Id: ${session.agent_id}`,
        `X-Run-Id: ${session.run_id}`,
        ...(transcript === "final" || transcript === "interim" ? [`X-Transcript: ${transcript}`] : []),
      ],
      sessionDescriptionHandlerOptions: {
        constraints: { audio: audioConstraints, video: false },
      },
    });
    this.inviter = inviter;
    inviter.delegate = {
      onInfo: (info) => {
        info.accept().catch(() => {});
        if (this.inviter !== inviter) return; // a late INFO from an earlier call
        const event = parseTranscriptEvent(info.request);
        if (event) this.applyTranscriptEvent(event);
      },
    };
    this.installPagehideTeardown();

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        inviter.cancel().catch(() => {});
        reject(new WebCallError("connect_failed", "Call setup timed out"));
      }, CONNECT_TIMEOUT_MS);

      inviter.stateChange.addListener((state: SessionState) => {
        // ignore late events from a superseded call: if this instance was torn down (or
        // reused for a new call), this.inviter no longer points at the inviter we bound to,
        // and acting on its Terminated would wrongly tear down the *current* call
        if (this.inviter !== inviter) return;
        if (state === SessionState.Establishing) {
          this.setState("ringing");
        } else if (state === SessionState.Established) {
          this.attachRemoteAudio();
          this.watchConnection();
          if (this.muted) this.setMuted(true);
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            resolve();
          }
        } else if (state === SessionState.Terminated) {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            reject(new WebCallError("call_rejected", "Call was rejected before connecting"));
          } else {
            // mid-call end: agent hung up (or network dropped the dialog)
            this.teardown(this.endedByUs ? "local-hangup" : "remote-hangup");
          }
        }
      });

      inviter.invite().catch((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        reject(new WebCallError("connect_failed", "INVITE failed", undefined, err));
      });
    });
  }

  private peerConnection(): RTCPeerConnection | null {
    const handler = this.inviter?.sessionDescriptionHandler as
      | { peerConnection?: RTCPeerConnection }
      | undefined;
    return handler?.peerConnection ?? null;
  }

  /** Backstop for a lost SIP BYE: when the far end (agent) ends the call, the media
   *  transport tears down even if the BYE never reaches us. End the call on that so the
   *  UI can never get stuck "in call" waiting on signaling that isn't coming. */
  private watchConnection(): void {
    const pc = this.peerConnection();
    if (!pc) return;
    const onState = () => {
      const s = pc.connectionState;
      if (s === "failed" || s === "closed") {
        this.teardown("remote-hangup");
      } else if (s === "disconnected") {
        if (this.connWatchTimer) return;
        this.connWatchTimer = setTimeout(() => {
          this.connWatchTimer = null;
          if (pc.connectionState === "disconnected" || pc.connectionState === "failed") {
            this.teardown("remote-hangup");
          }
        }, DISCONNECT_GRACE_MS);
      } else if (this.connWatchTimer) {
        // recovered (connected/completed) — cancel the pending end
        clearTimeout(this.connWatchTimer);
        this.connWatchTimer = null;
      }
    };
    // Safari / older Chromium surface teardown on iceConnectionState instead
    const onIce = () => {
      if (pc.iceConnectionState === "failed" || pc.iceConnectionState === "closed") {
        this.teardown("remote-hangup");
      }
    };
    pc.addEventListener("connectionstatechange", onState);
    pc.addEventListener("iceconnectionstatechange", onIce);
    // keep refs so teardown can detach them — otherwise userAgent.stop() closing the pc
    // re-fires these into a torn-down instance, and the closures keep `this` alive via the pc
    this.watchedPc = pc;
    this.onConnState = onState;
    this.onIceState = onIce;
  }

  private async sendHangup(): Promise<void> {
    const inviter = this.inviter;
    if (!inviter) return;
    try {
      if (inviter.state === SessionState.Established) await inviter.bye();
      else if (inviter.state === SessionState.Establishing) await inviter.cancel();
    } catch {
      // dialog already gone — teardown proceeds regardless
    }
  }

  // ------------------------------------------------------------------
  // teardown
  // ------------------------------------------------------------------

  private installPagehideTeardown(): void {
    // tab close / navigation: BYE best-effort so the call slot frees immediately
    // instead of waiting for the server-side unconnected reap
    this.pagehideHandler = () => {
      void this.sendHangup();
      this.teardown("local-hangup");
    };
    window.addEventListener("pagehide", this.pagehideHandler);
  }

  private teardown(reason: string, emitEnd = true): void {
    if (this.pagehideHandler) {
      window.removeEventListener("pagehide", this.pagehideHandler);
      this.pagehideHandler = null;
    }
    if (this.volumeTimer) {
      clearInterval(this.volumeTimer);
      this.volumeTimer = null;
    }
    if (this.connWatchTimer) {
      clearTimeout(this.connWatchTimer);
      this.connWatchTimer = null;
    }
    if (this.watchedPc) {
      if (this.onConnState) this.watchedPc.removeEventListener("connectionstatechange", this.onConnState);
      if (this.onIceState) this.watchedPc.removeEventListener("iceconnectionstatechange", this.onIceState);
      this.watchedPc = null;
      this.onConnState = null;
      this.onIceState = null;
    }
    if (this.audioContext) {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
    if (this.audioElement) {
      this.audioElement.srcObject = null;
      if (this.createdAudioElement) this.audioElement.remove();
      this.audioElement = null;
      this.createdAudioElement = false;
    }
    const userAgent = this.userAgent;
    this.userAgent = null;
    this.inviter = null;
    if (userAgent) userAgent.stop().catch(() => {});

    const wasLive = this.state === "active" || this.state === "ringing" || this.state === "connecting";
    this.setState("ended");
    if (emitEnd && wasLive) this.emit("call-end", { reason });
  }

  // ------------------------------------------------------------------
  // helpers
  // ------------------------------------------------------------------

  private applyTranscriptEvent(event: TranscriptEvent): void {
    const held = this.lines.get(event.id)?.seq ?? this.removed.get(event.id);
    if (held !== undefined && held > event.seq) return;
    if (event.removed) {
      this.lines.delete(event.id);
      this.removed.set(event.id, event.seq);
    } else {
      const { id, role, interrupted, interim, seq } = event;
      const text = typeof event.text === "string" ? event.text : "";
      this.lines.set(id, { id, role, text, ...(interrupted ? { interrupted } : {}), ...(interim ? { interim } : {}), seq });
    }
    this.emit("transcript", event);
  }

  private setState(state: CallState): void {
    if (this.state === state) return;
    this.state = state;
    this.emit("state-change", state);
    if (this.options.debug) console.log(`[bolna-web-call] state → ${state}`);
  }

  private fail(code: ErrorCode, message: string): WebCallError {
    const error = new WebCallError(code, message);
    this.emit("error", this.toCallError(error));
    return error;
  }

  private toCallError(err: unknown): CallError {
    if (err instanceof WebCallError) {
      return { code: err.code, message: err.message, scope: err.scope, cause: err.cause2 };
    }
    return { code: "connect_failed", message: err instanceof Error ? err.message : String(err), cause: err };
  }
}

/** The transcript event in an INFO body from FreeSWITCH, or null for anything else. */
function parseTranscriptEvent(request: { body: string; getHeader(name: string): string | undefined }): TranscriptEvent | null {
  if (!request.getHeader("Content-Type")?.toLowerCase().startsWith("application/json") || !request.body) return null;
  try {
    const event = JSON.parse(request.body);
    const valid =
      event?.type === "transcript" &&
      Number.isInteger(event.id) &&
      Number.isInteger(event.seq) &&
      (event.role === "user" || event.role === "assistant");
    return valid ? event : null;
  } catch {
    return null;
  }
}
