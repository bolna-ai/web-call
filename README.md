# Bolna Web-Call SDK

[![npm](https://img.shields.io/npm/v/@bolna/web-call)](https://www.npmjs.com/package/@bolna/web-call)

Add live AI voice calls to any web app. The SDK connects the browser to your Bolna agent
over **WebRTC** (Opus audio, echo cancellation, TURN fallback) — one class, a few events.

```js
const call = new BolnaWebCall({ sessionUrl: "/api/bolna-session" });
call.on("call-start", () => console.log("agent connected"));
call.on("call-end", ({ reason }) => console.log("ended:", reason));
await call.start();   // from a click handler
```

## Install

**npm**

```bash
npm install @bolna/web-call
```

```js
import { BolnaWebCall } from "@bolna/web-call";
```

**CDN / plain `<script>`**

```html
<script src="https://cdn.jsdelivr.net/gh/bolna-ai/web-call@v3.1.0/dist/bolna-web-call.min.js"></script>
<script>
  const call = new BolnaWebCall({ sessionUrl: "/api/bolna-session" });
</script>
```

## Drop-in widget: `<bolna-widget>`

A ready-made call button for any site, on top of the SDK, using a public key (see "No server: a public key").
Paste it before `</body>`:

```html
<bolna-widget agent-id="YOUR_AGENT_ID" public-key="pk_..." variant="pill"></bolna-widget>
<script src="https://cdn.jsdelivr.net/gh/bolna-ai/web-call@v3.1.0/dist/bolna-widget.min.js" async></script>
```

From npm (React, Next.js, Vue, Angular), import it once and use the tag:

```js
import "@bolna/web-call/widget";
```

| Attribute | Default | |
|---|---|---|
| `agent-id`, `public-key` | required | Any agent in the key's account |
| `variant` | `pill` | `pill`, `orb` (the mic alone), `button` (phone icon and heading), `card` (inline, not floating) |
| `heading`, `subheading` | "Talk to Bolna", "Say in any language you speak" | |
| `color` | `#141414` | The mic and button colour |
| `position` | `bottom-right` | `bottom-left`, `bottom-center` (floating variants) |
| `theme` | `light` | `dark` |
| `language` | the agent's default | One of the languages the agent is set up with |
| `variables` | — | JSON object of prompt variables; only names the key allows |
| `transcript` | off | `final` or `interim`: turns on the `transcript` DOM event (see `transcript` under Events) |
| `api-base-url` | `https://api.bolna.ai` | |

The widget draws itself in a shadow DOM, so the page's CSS can't change it. While a call is live the ring
moves with the agent's voice and a mute button appears; clicking again ends the call. It fires `call-start`,
`call-end` (`detail.reason`), `transcript` (`detail` is the transcript event) and `error` (`detail.code`) DOM
events for analytics. With the `transcript` attribute, redraw from `widget.getTranscript()` on each `transcript` event.

## The security model (read this first)

Your `bn-` API key must **never** ship in a web page — anyone could read it and place calls
on your account. Instead, the browser gets a **short-lived, single-use call session**:

```
browser ──POST /api/bolna-session──▶ YOUR backend ──bn- key──▶ Bolna mint
browser ◀───────── ephemeral session (SIP creds ~120s TTL, TURN creds) ─────────┘
```

Your backend endpoint is ~10 lines — call Bolna's mint and return the JSON as-is:

```js
// e.g. Express — protect this route with YOUR user auth
app.post("/api/bolna-session", async (req, res) => {
  const r = await fetch("https://api.bolna.ai/web-call/freeswitch-session", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.BOLNA_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ agent_id: process.env.BOLNA_AGENT_ID }),
  });
  res.status(r.status).json(await r.json());
});
```

A runnable version is in [`example/server-example.js`](example/server-example.js), and a full
demo page in [`example/sip-example.html`](example/sip-example.html).

The same route in Python, Go, Java, PHP, Ruby and C# (plus Spring, Laravel and Rails variants) is in
[`example/backends`](example/backends). A React hook and a Vue 3 composable are in
[`example/frameworks`](example/frameworks).

The SDK deliberately has **no `apiKey` option**. The minted session expires in ~2 minutes and
its SIP credential is consumed by the first call — leaking one is worth almost nothing.

## No server: a public key

A `pk_` key from the Bolna dashboard (Developers > Web widget) lets the page start calls itself:

```js
const call = new BolnaWebCall({ publicKey: "pk_...", agentId: "YOUR_AGENT_ID" });
await call.start();   // from a click handler
```

The key is meant for page HTML: it can only start web calls to the agents in your account, within the limits set
on it, and it can't read or change anything in your account. Browsers only start calls from the domains listed on
it; a script outside a browser can claim any domain, so the limits are what cap misuse. Rotate it from the
dashboard if it's copied somewhere you don't want.

## API

### `new BolnaWebCall(options)`

Provide **exactly one** session source:

| Option | Type | Use when |
|---|---|---|
| `sessionUrl` | `string` | You have a backend endpoint (POST, no body) returning the mint JSON — the standard setup |
| `getSession` | `() => Promise<Session>` | You need custom fetch logic (auth headers, retries, framework client) |
| `session` | `Session` | You already fetched a session this instant (it expires in ~120s) |
| `publicKey` + `agentId` | `string` | No server of your own: a `pk_` key from the dashboard (Developers > Web widget) starts calls straight from the page (see above) |

Optional:

| Option | Default | Purpose |
|---|---|---|
| `userData` | — | Dynamic variables for the call — substituted into the agent's prompt + welcome message (same as telephony `/call`'s `user_data`). Sent as `{"user_data": ...}` in the POST body to `sessionUrl`; forward it yourself if you use `getSession`/`session`. With `publicKey` it is sent as `variables`, and only names the key allows are accepted |
| `language` | the agent's default | With `publicKey`: one of the languages the agent is set up with |
| `apiBaseUrl` | `https://api.bolna.ai` | With `publicKey`: Bolna's API to call |
| `audio` | AEC/NS/AGC on | `MediaTrackConstraints` for the mic |
| `iceTransportPolicy` | `"all"` | `"relay"` forces TURN (restrictive networks/testing) |
| `audioElement` | hidden element | Play the agent through your own `<audio>` |
| `transcript` | off | Live transcript: `"final"` sends each line once it's complete; `"interim"` also sends it while it's spoken (`interim: true`). Set it before `start()` |
| `debug` | `false` | Verbose logging |

### Methods

| Method | Description |
|---|---|
| `await call.start(opts?)` | Mint → mic permission → connect. Resolves when the agent answers. **Call from a user gesture** so audio is allowed to play. `opts.userData` overrides the constructor's `userData` for this call. |
| `await call.stop()` | Hang up + release everything. Idempotent. |
| `call.setMuted(bool)` / `call.isMuted()` | Toggle the mic without ending the call |
| `call.getState()` | `"idle" \| "connecting" \| "ringing" \| "active" \| "ended"` |
| `call.getRunId()` | The call's execution id (matches your call-history / webhooks) |
| `call.getTranscript()` | The live transcript so far: `[{ id, role, text, interrupted?, interim? }]`, oldest first, every change applied. Redraw from it on each `transcript` event. Cleared when a new call starts |

### Events — `call.on(event, handler)` / `off` / `once`

| Event | Payload | Fires when |
|---|---|---|
| `state-change` | `CallState` | Any state transition |
| `media-permission` | — | Mic permission granted |
| `call-start` | — | Agent answered, audio flowing |
| `call-end` | `{ reason }` | `"local-hangup"`, `"remote-hangup"`, or `"failed"` |
| `error` | `{ code, message, scope?, cause? }` | See error table |
| `volume-level` | `0..1` | Agent audio level, ~10×/sec (drive a meter/avatar) |
| `transcript` | `{ type, seq, id, role, text?, interrupted?, removed?, interim?, ts }` | Needs the `transcript` option. A transcript line was added or changed: the caller's turn once it's final, the agent's reply as it starts playing; with `"interim"`, also while it's spoken (`interim: true`). An `id` you already have replaces that line; `interrupted` means the caller cut the agent off and `text` is what they heard; `removed` means drop the line. Render `text` as plain text, never as HTML |

### Error codes

| `code` | Meaning | Typical handling |
|---|---|---|
| `mint_failed` | Your session endpoint failed (with `publicKey`, the message says which check refused the call) | Check your backend / network, or the key's domains and the agent id |
| `at_capacity` | Concurrent-call limit hit (`scope`: `global`/`customer`/`key`), or with `publicKey` a rate limit (`per_minute`, `per_day`, `per_ip_minute`, `per_ip_day`, `lookups_per_ip_minute`) | Show "all lines busy, retry shortly" |
| `microphone_denied` | User blocked the mic | Show mic-permission help |
| `connect_failed` | Network/server unreachable or setup timeout | Retry with a fresh `start()` |
| `call_rejected` | Server declined the call | Check agent id / session freshness |
| `autoplay_blocked` | Browser blocked audio playback | Call `start()` from a click handler |
| `already_active` | `start()` while a call is live | One call per instance at a time |

## Behavior notes

- **One call at a time** per instance — a second `start()` rejects instead of double-dialing.
- **Sessions are fetched per call**, inside `start()`, so the short credential TTL can't lapse.
  Nothing is ever written to `localStorage`.
- **Echo cancellation** is on by default (recommended: leave it on; headphones for best results).
- **Tab close / navigation** hangs the call up automatically (`pagehide`), so abandoned calls
  release capacity immediately.
- All media is **DTLS-SRTP encrypted**; TURN relay credentials are per-call and time-boxed.

## Legacy library (v1)

`bolna-webcall-library.js` (the v1.0.x direct-WebSocket library) remains in this repo unchanged
— existing jsDelivr pins keep working. New integrations should use the v3 SDK above: better
audio (Opus + jitter buffer vs raw 16k PCM), standard WebRTC, and no key-handling foot-guns.

## Development

```bash
npm install
npm run build      # dist/index.js (+ d.ts) and dist/bolna-web-call.min.js
npm run typecheck
npm test           # unit tests (vitest)
npm run test:e2e   # browser tests (playwright)
```

Demo: `BOLNA_API_KEY=bn-... BOLNA_AGENT_ID=... node example/server-example.js`, serve the repo
(`python3 -m http.server 8081`), open `http://localhost:8081/example/sip-example.html`.

## License

MIT — see [LICENSE](LICENSE).
