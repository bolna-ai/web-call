import { S as Session, T as TranscriptLine, c as CallError } from './types-bxqcf-Wr.js';

type WidgetVariant = "pill" | "orb" | "button" | "card";
type WidgetPhase = "idle" | "connecting" | "active" | "busy" | "mic-blocked" | "failed" | "unavailable";
/** What the widget says in each phase: the line under the heading and the main button's label. */
declare function widgetText(phase: WidgetPhase, subheading: string): {
    status: string;
    action: string;
};
/** The phase a failed call leaves the widget in. A refused key, agent or domain reads as "unavailable". */
declare function phaseForError(error: CallError): WidgetPhase;
declare const ElementBase: typeof HTMLElement;
declare class BolnaWidget extends ElementBase {
    static observedAttributes: string[];
    /** For a host page that mints sessions itself (the Bolna dashboard's preview places a logged-in test call):
     *  used instead of public-key. A property, not an attribute; `declare` keeps a value set before upgrade. */
    getSession?: () => Promise<Session>;
    private readonly root;
    private call;
    private phase;
    constructor();
    connectedCallback(): void;
    disconnectedCallback(): void;
    attributeChangedCallback(): void;
    /** The current (or last) call's live transcript, every change applied. Needs the transcript attribute. */
    getTranscript(): TranscriptLine[];
    private get variant();
    private render;
    private showPhase;
    /** The mute button always shows the call's own state, also after a re-render mid-call. */
    private showMute;
    private variables;
    private toggleCall;
    private toggleMute;
}

export { BolnaWidget, type WidgetPhase, type WidgetVariant, phaseForError, widgetText };
