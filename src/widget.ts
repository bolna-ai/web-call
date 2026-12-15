// <bolna-widget>: a ready-made call button on top of BolnaWebCall, drawn in a shadow DOM so the page's CSS
// can't reach it. Importing this module registers the element.
import { BolnaWebCall } from "./call";
import type { CallError, CallState, Session, TranscriptLine } from "./types";

export type WidgetVariant = "pill" | "orb" | "button" | "card";
export type WidgetPhase = "idle" | "connecting" | "active" | "busy" | "mic-blocked" | "failed" | "unavailable";

const VARIANTS: readonly WidgetVariant[] = ["pill", "orb", "button", "card"];
const POSITIONS = ["bottom-right", "bottom-left", "bottom-center"] as const;
const DEFAULT_HEADING = "Talk to Bolna";
const DEFAULT_SUBHEADING = "Say in any language you speak";
const DEFAULT_COLOR = "#141414";

/** What the widget says in each phase: the line under the heading and the main button's label. */
export function widgetText(phase: WidgetPhase, subheading: string): { status: string; action: string } {
  switch (phase) {
    case "connecting":
      return { status: "Connecting…", action: "Cancel call" };
    case "active":
      return { status: "Listening, tap to end", action: "End call" };
    case "busy":
      return { status: "All lines are busy, try again shortly", action: "Try the call again" };
    case "mic-blocked":
      return { status: "Allow the microphone to talk", action: "Try the call again" };
    case "failed":
      return { status: "Couldn't connect, try again", action: "Try the call again" };
    case "unavailable":
      return { status: "Unavailable right now", action: "Try the call again" };
    default:
      return { status: subheading, action: "Start a voice call" };
  }
}

/** The phase a failed call leaves the widget in. A refused key, agent or domain reads as "unavailable". */
export function phaseForError(error: CallError): WidgetPhase {
  switch (error.code) {
    case "at_capacity":
      return "busy";
    case "microphone_denied":
      return "mic-blocked";
    case "mint_failed":
      return "unavailable";
    default:
      return "failed";
  }
}

const MIC_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-2.08A7 7 0 0 0 19 12h-2Z"/></svg>';
const PHONE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1L6.6 10.8Z"/></svg>';
const MUTE_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 11h-1.7a5.3 5.3 0 0 1-.6 2.4l1.2 1.2A7 7 0 0 0 19 11ZM15 11.2V5a3 3 0 0 0-5.9-.8L15 10.1v1.1ZM4.3 3 3 4.3l6 6V11a3 3 0 0 0 4.4 2.7l1.6 1.6A5 5 0 0 1 7 11H5a7 7 0 0 0 6 6.9V21h2v-3.1a6.9 6.9 0 0 0 3.1-1.2l3.6 3.6L21 19 4.3 3Z"/></svg>';

const STYLE = `
:host { --bw-accent: ${DEFAULT_COLOR}; --bw-level: 0; --bw-bg: #fff; --bw-fg: #141414; --bw-muted: #5f6368;
  --bw-border: rgba(0,0,0,.08); font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  color: var(--bw-fg); display: inline-block; z-index: 2147483000; }
:host([theme="dark"]) { --bw-bg: #141414; --bw-fg: #f5f5f5; --bw-muted: #a8a8a8; --bw-border: rgba(255,255,255,.14); }
:host([data-floating]) { position: fixed; bottom: 24px; right: 24px; }
:host([data-floating][position="bottom-left"]) { right: auto; left: 24px; }
:host([data-floating][position="bottom-center"]) { right: auto; left: 50%; transform: translateX(-50%); }
* { box-sizing: border-box; }
button { font: inherit; color: inherit; border: 0; margin: 0; cursor: pointer; background: none; }
button:focus-visible { outline: 2px solid var(--bw-accent); outline-offset: 3px; }
svg { width: 55%; height: 55%; fill: currentColor; display: block; }
.mic { position: relative; flex: none; width: 48px; height: 48px; border-radius: 50%; display: grid; place-items: center;
  color: #fff; }
.mic::before { content: ""; position: absolute; inset: -3px; border-radius: 50%; z-index: -1;
  background: conic-gradient(from 0deg, #ff6b6b, #ffb347, #ffe66d, #6bcb77, #4d96ff, #9b5de5, #ff6b6b);
  transform: scale(calc(1 + var(--bw-level) * .2)); transition: transform 90ms linear; }
.mic::after { content: ""; position: absolute; inset: 0; border-radius: 50%; background: var(--bw-accent); z-index: -1; }
.mic { isolation: isolate; }
:host([data-phase="connecting"]) .mic::before, :host([data-phase="active"]) .mic::before { animation: bw-spin 2.4s linear infinite; }
@keyframes bw-spin { to { rotate: 360deg; } }
.text { display: flex; flex-direction: column; min-width: 0; text-align: left; }
.heading { font-weight: 600; font-size: 15px; line-height: 1.3; }
.status { font-size: 13px; line-height: 1.35; color: var(--bw-muted); }
.heading, .status { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mute { width: 36px; height: 36px; border-radius: 50%; display: none; place-items: center; flex: none;
  border: 1px solid var(--bw-border); background: var(--bw-bg); color: var(--bw-fg); box-shadow: 0 4px 14px rgba(0,0,0,.12); }
.mute .off, .mute[aria-pressed="true"] .on { display: none; }
.mute[aria-pressed="true"] .off { display: block; }
.mute[aria-pressed="true"] { background: var(--bw-accent); color: #fff; }
:host([theme="dark"]) .mute[aria-pressed="true"] { background: var(--bw-fg); color: var(--bw-bg); }
:host([data-phase="active"]) .mute { display: grid; }
.shell { display: flex; align-items: center; gap: 10px; }
/* pill */
.pill { background: var(--bw-bg); border: 1px solid var(--bw-border); border-radius: 999px; padding: 8px 10px 8px 8px;
  box-shadow: 0 8px 28px rgba(0,0,0,.14); max-width: min(360px, calc(100vw - 48px)); }
.pill .main { display: flex; align-items: center; gap: 12px; min-width: 0; padding-right: 8px; }
/* orb */
.orb .mic { width: 60px; height: 60px; box-shadow: 0 8px 28px rgba(0,0,0,.18); }
/* button */
.button .main { display: flex; align-items: center; gap: 10px; background: var(--bw-accent); color: #fff;
  border-radius: 999px; padding: 12px 20px; font-weight: 600; box-shadow: 0 8px 28px rgba(0,0,0,.16);
  max-width: calc(100vw - 96px); }
.button .main svg { width: 18px; height: 18px; }
.button .label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.button .status-line { font-size: 12px; color: var(--bw-muted); margin-top: 6px; text-align: center; }
:host([data-phase="idle"]) .button .status-line { display: none; }
.button { flex-direction: column; align-items: stretch; gap: 0; }
/* card */
.card { flex-direction: column; text-align: center; background: var(--bw-bg); border: 1px solid var(--bw-border);
  border-radius: 20px; padding: 28px 24px; width: min(320px, calc(100vw - 32px)); gap: 14px; }
.card .main { display: flex; flex-direction: column; align-items: center; gap: 14px; width: 100%; }
.card .mic { width: 80px; height: 80px; }
.card .text { align-items: center; text-align: center; width: 100%; }
.card .heading { font-size: 18px; }
.card .heading, .card .status { white-space: normal; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
@media (prefers-reduced-motion: reduce) {
  .mic::before { animation: none !important; transition: none; transform: none; }
}
`;

const ElementBase = (typeof HTMLElement === "undefined" ? class {} : HTMLElement) as typeof HTMLElement;

export class BolnaWidget extends ElementBase {
  static observedAttributes = ["variant", "heading", "subheading", "color", "position", "theme"];

  /** For a host page that mints sessions itself (the Bolna dashboard's preview places a logged-in test call):
   *  used instead of public-key. A property, not an attribute; `declare` keeps a value set before upgrade. */
  declare getSession?: () => Promise<Session>;

  private readonly root: ShadowRoot;
  private call: BolnaWebCall | null = null;
  private phase: WidgetPhase = "idle";

  constructor() {
    super();
    this.root = this.attachShadow({ mode: "open" });
  }

  connectedCallback(): void {
    this.render();
  }

  disconnectedCallback(): void {
    // A framework moving the element disconnects and reconnects it at once; only a real removal ends the call.
    queueMicrotask(() => {
      if (!this.isConnected) void this.call?.stop();
    });
  }

  attributeChangedCallback(): void {
    if (this.isConnected) this.render();
  }

  /** The current (or last) call's live transcript, every change applied. Needs the transcript attribute. */
  getTranscript(): TranscriptLine[] {
    return this.call?.getTranscript() ?? [];
  }

  private get variant(): WidgetVariant {
    const value = this.getAttribute("variant") as WidgetVariant;
    return VARIANTS.includes(value) ? value : "pill";
  }

  private render(): void {
    const variant = this.variant;
    this.toggleAttribute("data-floating", variant !== "card");
    const position = this.getAttribute("position");
    if (position && !(POSITIONS as readonly string[]).includes(position)) this.removeAttribute("position");
    const color = this.getAttribute("color");
    this.style.setProperty("--bw-accent", color && CSS.supports("color", color) ? color : DEFAULT_COLOR);

    const heading = this.getAttribute("heading") || DEFAULT_HEADING;
    const mic = `<span class="mic">${MIC_ICON}</span>`;
    const text = `<span class="text"><span class="heading"></span><span class="status" aria-live="polite"></span></span>`;
    const icons = MIC_ICON.replace("<svg", '<svg class="on"') + MUTE_ICON.replace("<svg", '<svg class="off"');
    const mute = `<button class="mute" type="button" aria-label="Mute microphone" aria-pressed="false">${icons}</button>`;
    const bodies: Record<WidgetVariant, string> = {
      pill: `<div class="shell pill"><button class="main" type="button">${mic}${text}</button>${mute}</div>`,
      orb: `<div class="shell orb"><button class="main" type="button">${mic}<span class="visually-hidden heading"></span><span class="visually-hidden status" aria-live="polite"></span></button>${mute}</div>`,
      button: `<div class="shell button"><div class="shell"><button class="main" type="button">${PHONE_ICON}<span class="label heading"></span></button>${mute}</div><div class="status-line status" aria-live="polite"></div></div>`,
      card: `<div class="shell card"><button class="main" type="button">${mic}${text}</button>${mute}</div>`,
    };
    this.root.innerHTML = `<style>${STYLE}</style>${bodies[variant]}`;
    this.root.querySelectorAll(".heading").forEach((el) => (el.textContent = heading));
    this.root.querySelector(".main")!.addEventListener("click", () => void this.toggleCall());
    this.root.querySelector(".mute")!.addEventListener("click", () => this.toggleMute());
    this.showPhase(this.phase);
  }

  private showPhase(phase: WidgetPhase): void {
    this.phase = phase;
    this.setAttribute("data-phase", phase);
    const heading = this.getAttribute("heading") || DEFAULT_HEADING;
    const { status, action } = widgetText(phase, this.getAttribute("subheading") || DEFAULT_SUBHEADING);
    this.root.querySelectorAll(".status").forEach((el) => (el.textContent = status));
    this.root.querySelector(".main")?.setAttribute("aria-label", `${action}: ${heading}`);
    if (phase !== "active") this.style.setProperty("--bw-level", "0");
    this.showMute();
  }

  /** The mute button always shows the call's own state, also after a re-render mid-call. */
  private showMute(): void {
    const muted = this.phase === "active" && !!this.call?.isMuted();
    const button = this.root.querySelector(".mute");
    button?.setAttribute("aria-pressed", String(muted));
    button?.setAttribute("aria-label", muted ? "Unmute microphone" : "Mute microphone");
  }

  private variables(): Record<string, unknown> | undefined {
    const raw = this.getAttribute("variables");
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      // fall through to the warning below
    }
    console.warn("<bolna-widget>: variables must be a JSON object; ignoring it");
    return undefined;
  }

  private async toggleCall(): Promise<void> {
    if (this.phase === "connecting" || this.phase === "active") {
      await this.call?.stop();
      return;
    }
    const publicKey = this.getAttribute("public-key");
    const agentId = this.getAttribute("agent-id");
    if (!this.getSession && (!publicKey || !agentId)) {
      console.warn("<bolna-widget>: public-key and agent-id are required");
      this.showPhase("unavailable");
      return;
    }
    const attribute = this.getAttribute("transcript");
    const transcript = attribute === "final" || attribute === "interim" ? attribute : undefined;
    if (attribute !== null && !transcript) console.warn(`<bolna-widget>: transcript must be "final" or "interim"; ignoring "${attribute}"`);
    const call = new BolnaWebCall(
      this.getSession
        ? { getSession: this.getSession, transcript }
        : {
            publicKey: publicKey!,
            agentId: agentId!,
            language: this.getAttribute("language") || undefined,
            apiBaseUrl: this.getAttribute("api-base-url") || undefined,
            userData: this.variables(),
            transcript,
          },
    );
    this.call = call;
    let failure: CallError | null = null;
    call.on("state-change", (state: CallState) => {
      if (state === "connecting" || state === "ringing") this.showPhase("connecting");
      else if (state === "active") this.showPhase("active");
      else if (state === "ended") this.showPhase(failure ? phaseForError(failure) : "idle");
    });
    call.on("volume-level", (level: number) => this.style.setProperty("--bw-level", level.toFixed(2)));
    call.on("call-start", () => this.dispatchEvent(new CustomEvent("call-start", { bubbles: true, composed: true })));
    call.on("call-end", (info) =>
      this.dispatchEvent(new CustomEvent("call-end", { detail: info, bubbles: true, composed: true })),
    );
    call.on("transcript", (event) =>
      this.dispatchEvent(new CustomEvent("transcript", { detail: event, bubbles: true, composed: true })),
    );
    call.on("error", (error: CallError) => {
      failure = error;
      // Not bubbling: an "error" that reaches window would land in the site's own error tracking.
      this.dispatchEvent(new CustomEvent("error", { detail: error }));
    });
    try {
      await call.start();
    } catch {
      // already reported through the "error" event and shown in the widget
    }
  }

  private toggleMute(): void {
    if (!this.call || this.phase !== "active") return;
    this.call.setMuted(!this.call.isMuted());
    this.showMute();
  }
}

if (typeof customElements !== "undefined" && !customElements.get("bolna-widget")) {
  customElements.define("bolna-widget", BolnaWidget);
}
