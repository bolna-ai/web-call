/** The per-call session minted by YOUR backend via POST /web-call/freeswitch-session.
 *  Short-lived (expires_in seconds) and single-use — fetch a fresh one per call. */
interface Session {
    run_id: string;
    agent_id: string;
    sip_username: string;
    sip_password: string;
    sip_domain: string;
    wss_url: string;
    /** false = Kamailio edge (digest on INVITE, no REGISTER); true = direct FreeSWITCH */
    sip_register: boolean;
    expires_in: number;
    ice_servers: RTCIceServer[];
}
type CallState = "idle" | "connecting" | "ringing" | "active" | "ended";
type ErrorCode = "mint_failed" | "at_capacity" | "microphone_denied" | "connect_failed" | "call_rejected" | "autoplay_blocked" | "already_active";
interface CallError {
    code: ErrorCode;
    message: string;
    /** which limit tripped when code === "at_capacity": "global" | "customer" | "not_enabled", plus for
     *  publicKey calls "key" (the key's own share) or a rate limit ("per_minute", "per_day",
     *  "per_ip_minute", "per_ip_day", "lookups_per_ip_minute") */
    scope?: string;
    cause?: unknown;
}
interface CallEndInfo {
    /** "local-hangup" | "remote-hangup" | "failed" */
    reason: string;
}
interface BolnaWebCallOptions {
    /** URL of YOUR backend endpoint that mints a session (POSTed with no body).
     *  Your server calls Bolna's /web-call/freeswitch-session with your bn- API key
     *  and returns the JSON as-is. Never put the bn- key in the browser. */
    sessionUrl?: string;
    /** Full control over minting (custom fetch/auth/headers). Return the mint JSON. */
    getSession?: () => Promise<Session>;
    /** A pre-fetched session. Single-use and short-lived — prefer sessionUrl/getSession. */
    session?: Session;
    /** A browser-safe pk_ key from the Bolna dashboard (Developers > Web widget). With agentId, the SDK
     *  starts calls straight from the page through Bolna's /web-call/public-session, with no server of
     *  your own. The page's domain must be on the key's allowed domains and the agent in the key's account. */
    publicKey?: string;
    /** The agent to call with publicKey. */
    agentId?: string;
    /** The agent's language for a publicKey call; one of the languages the agent is set up with. */
    language?: string;
    /** Bolna's API for publicKey calls. Default "https://api.bolna.ai". */
    apiBaseUrl?: string;
    /** Dynamic variables for this call — substituted into the agent's prompt and welcome
     *  message, same as the telephony /call API's user_data. Sent as {"user_data": ...} in the
     *  POST body to sessionUrl; if you use getSession or a pre-fetched session, forward it to
     *  Bolna's /web-call/freeswitch-session yourself. With publicKey it is sent as "variables",
     *  and only names the key allows are accepted. Can be overridden per call via start(). */
    userData?: Record<string, unknown>;
    /** Mic constraints. Defaults keep echoCancellation/noiseSuppression/autoGainControl on. */
    audio?: MediaTrackConstraints;
    /** "relay" forces TURN (testing/restrictive networks). Default "all". */
    iceTransportPolicy?: RTCIceTransportPolicy;
    /** Element to play the agent's audio through; the SDK creates a hidden one if omitted. */
    audioElement?: HTMLAudioElement;
    /** Live transcript: "final" sends each line once it's complete; "interim" also sends it while it's being
     *  spoken (interim: true). Off when unset. */
    transcript?: TranscriptMode;
    debug?: boolean;
}
type TranscriptMode = "final" | "interim";
/** One line of the live transcript: something the caller ("user") or the agent ("assistant") said. */
interface TranscriptLine {
    id: number;
    role: "user" | "assistant";
    text: string;
    /** true when the caller cut the agent off; text is then the part the caller heard */
    interrupted?: boolean;
    /** true while the line is still being spoken (transcript: "interim") */
    interim?: boolean;
}
/** A change to the live transcript. An event for an id you already have replaces that line. */
interface TranscriptEvent {
    type: "transcript";
    /** counts the call's events from 1; an update older than the one you hold is stale */
    seq: number;
    id: number;
    role: "user" | "assistant";
    text?: string;
    interrupted?: boolean;
    /** the line is gone: merged into a later caller line, or a reply the caller never heard */
    removed?: boolean;
    /** true while the line is still being spoken; the final text replaces it under the same id */
    interim?: boolean;
    /** server time of the change, epoch milliseconds */
    ts: number;
}
interface BolnaWebCallEvents {
    "state-change": (state: CallState) => void;
    "call-start": () => void;
    "call-end": (info: CallEndInfo) => void;
    error: (error: CallError) => void;
    "media-permission": () => void;
    /** Remote (agent) audio level 0..1, ~10 updates/sec while the call is active. */
    "volume-level": (level: number) => void;
    /** A transcript line was added, changed or removed; getTranscript() returns the whole list. */
    transcript: (event: TranscriptEvent) => void;
}

export type { BolnaWebCallEvents as B, CallState as C, ErrorCode as E, Session as S, TranscriptLine as T, BolnaWebCallOptions as a, CallEndInfo as b, CallError as c, TranscriptEvent as d, TranscriptMode as e };
