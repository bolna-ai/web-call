import { B as BolnaWebCallEvents, a as BolnaWebCallOptions, C as CallState, T as TranscriptLine } from './types-bxqcf-Wr.js';
export { b as CallEndInfo, c as CallError, E as ErrorCode, S as Session, d as TranscriptEvent, e as TranscriptMode } from './types-bxqcf-Wr.js';

/** Minimal typed event emitter — no dependency, listener errors never break the SDK. */
type Listener = (...args: any[]) => void;
declare class Emitter<Events extends {
    [K in keyof Events]: Listener;
}> {
    private listeners;
    on<K extends keyof Events>(event: K, listener: Events[K]): this;
    once<K extends keyof Events>(event: K, listener: Events[K]): this;
    off<K extends keyof Events>(event: K, listener: Events[K]): this;
    protected emit<K extends keyof Events>(event: K, ...args: Parameters<Events[K]>): void;
    protected removeAllListeners(): void;
}

declare class BolnaWebCall extends Emitter<BolnaWebCallEvents> {
    private options;
    private state;
    private runId;
    private userAgent;
    private inviter;
    private audioElement;
    private createdAudioElement;
    private audioContext;
    private volumeTimer;
    private pagehideHandler;
    private connWatchTimer;
    private watchedPc;
    private onConnState;
    private onIceState;
    private endedByUs;
    private muted;
    private lines;
    private removed;
    private startToken;
    constructor(options: BolnaWebCallOptions);
    getState(): CallState;
    getRunId(): string | null;
    /** The current call's live transcript, oldest line first (cleared when a new call starts). */
    getTranscript(): TranscriptLine[];
    isMuted(): boolean;
    /** Mute/unmute the microphone (local track toggle — the call stays up). */
    setMuted(muted: boolean): void;
    /** Start a call: mint session → mic permission → connect → resolves once the agent answers.
     *  Call from a user gesture (click) so audio playback is allowed.
     *  `options.userData` overrides the constructor's userData for this call. */
    start(options?: {
        userData?: Record<string, unknown>;
    }): Promise<void>;
    /** Hang up and release everything. Safe to call in any state (idempotent). */
    stop(): Promise<void>;
    private fetchSession;
    private publicSessionRequest;
    private preflightMicrophone;
    private ensureAudioElement;
    private attachRemoteAudio;
    private startVolumeMeter;
    private connect;
    private peerConnection;
    /** Backstop for a lost SIP BYE: when the far end (agent) ends the call, the media
     *  transport tears down even if the BYE never reaches us. End the call on that so the
     *  UI can never get stuck "in call" waiting on signaling that isn't coming. */
    private watchConnection;
    private sendHangup;
    private installPagehideTeardown;
    private teardown;
    private applyTranscriptEvent;
    private setState;
    private fail;
    private toCallError;
}

export { BolnaWebCall, BolnaWebCallEvents, BolnaWebCallOptions, CallState, TranscriptLine };
