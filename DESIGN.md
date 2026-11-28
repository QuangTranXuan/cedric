# Design v2: hosted, free speech, Claude agent

Status: APPROVED and implemented. Replaces the local OpenAI Realtime design.

## Decisions

| Concern | Choice | Why |
|---|---|---|
| Hosting | Docker image for Hugging Face Spaces; demo runs on a Mac behind a Cloudflare quick tunnel | HF Docker Spaces now need a paid plan; the tunnel gives a free public HTTPS URL |
| Speech to text | Browser Web Speech API (`SpeechRecognition`) | Free, live partial results, fast barge-in detection |
| Text to speech | Browser `speechSynthesis` | Free, instant; can swap for Piper later |
| Agent model | Claude via Anthropic Messages API, base URL `ANTHROPIC_API_BASE` (shopaikey) | Tool use, streaming, fast model for low latency |
| CRM browser | Headless Chromium on the server (Playwright), streamed to the page | The evaluator needs no install; the agent's clicks are visible |

## Architecture

```mermaid
flowchart LR
    subgraph Visitor [Visitor's Chrome / Edge]
      Page[Web page<br/>live CRM view + Cedric panel]
      STT[Web Speech<br/>recognition]
      TTS[speechSynthesis]
    end
    subgraph Space [HF Space: one Docker container]
      Server[Node server<br/>HTTP + WebSocket]
      Sess[Session<br/>one per visitor]
      Agent[Agent loop<br/>Claude + tools]
      Router[ToolRouter<br/>existing]
      Driver[EspoDriver<br/>existing]
      Chromium[(Headless Chromium<br/>one context per session)]
    end
    Claude[(Claude API<br/>via ANTHROPIC_API_BASE)]
    Espo[(EspoCRM demo)]

    STT -->|final text, barge-in| Page
    Page <-->|WebSocket: JSON + JPEG frames| Server
    Page --> TTS
    Server --> Sess --> Agent --> Router --> Driver --> Chromium --> Espo
    Agent <-->|stream| Claude
    Chromium -->|CDP screencast| Sess
```

## Turn flow

1. Visitor opens the URL, presses **Start**. Server creates a browser context, logs in to the demo,
   opens Opportunities and starts the screencast. Page shows the live view.
2. Web Speech listens continuously. Chrome marks a result **final** at every short pause, so one
   sentence can arrive in pieces. The page buffers final results (`createTurnBuffer` in
   `web/speech.js`) and sends them joined as one `{type:"user", text}` after 1.3 s of silence
   (`END_OF_TURN_MS`); interim results push the deadline back. The server counts it as a user turn
   (`ToolRouter.noteUserTurn`) and runs the agent. Typed text is sent at once and drops any
   unsent speech.
3. The agent streams Claude's reply. Text is cut into sentences and sent as `{type:"say", text}`;
   the page speaks them. Tool calls run through the existing `ToolRouter`; each one is sent as
   `{type:"action", label, status}` for the action log, and the highlight ring is drawn in the
   remote page, so it shows up in the stream.
4. Loop until Claude ends its turn without tool calls.

## Misheard speech

Recognition quality is the browser's; the page cannot improve it. Buffering whole turns gives the
model full sentences instead of fragments. The prompt tells the model that names may be misheard
("topless purchase" may be "Tablets Purchase"): if `find_opportunity` finds nothing, search again with
the single most distinctive word, then confirm the deal by name before opening it.

## Navigation

`go_to` (back, the open deal, all deals / board, home) and `scroll` move the screen on request, so
"go back to the deal" moves the view instead of producing a spoken recap. Leaving the deal page
drops an unsaved stage pick, and the agent says so. `go_to open_deal` on the deal already shown
reports `already_here` and keeps the pick. Back refuses to leave the CRM app.

## Interruption (barge-in)

- While Cedric speaks, the first interim speech result (2+ words, not an echo of the sentence
  being spoken) makes the page call `speechSynthesis.cancel()` and send `{type:"interrupt"}`.
- The server aborts the Claude stream. A tool already running finishes (actions are serialized and
  short); tool calls not started yet get the result `INTERRUPTED` and are not run.
- History is kept valid: the assistant message keeps only what was said, plus tool_use blocks with
  their results. The visitor's new sentence then starts the next turn, so "actually, make it
  proposal" lands with full context.
- The safety rules stay in `ToolRouter`, unchanged: pick and save are separate; save needs a user
  turn after the pick; switching deals discards an unsaved pick; saves are verified on the server.

## Messages over the WebSocket

| Direction | Message |
|---|---|
| page -> server | `start {accessCode?}`, `user {text}`, `interrupt`, `stop` |
| server -> page | `ready`, `say {text}`, `action {id, label, status, detail}`, `state {status}`, `error {message, fatal?}` |
| server -> page (binary) | JPEG frame of the CRM view |

The page captions Cedric from `say` and the visitor from its own recognition results, so there is no
separate `caption` message. `state.status` is `connecting`, `thinking`, `acting` or `idle`. Plain HTTP:
`GET /config` returns `{needsAccessCode}` so the page shows the code field only when needed; `GET /health`.

Limits on the socket: the upgrade needs a same-origin `Origin` header (missing is refused). Each socket
gets a token bucket for all messages (burst 40, 20/s; over it the socket is closed with 1008) and one for
`user` messages (burst 5, 1/s; over it the message is dropped with an `error`). Five wrong access codes
from one IP in 10 minutes block `start` for the rest of the window. If the visitor's browser context
dies, the server sends a fatal `error` and frees the seat.

Errors the page sees are fixed sentences (`MODEL_ERROR_MESSAGE`, `STEP_LIMIT_MESSAGE`); the real cause
goes to the trace only.

## What is reused / replaced

- **Reused as is:** `crm/espoDriver.ts`, `crm/stages.ts`, `agent/toolRouter.ts` (+ tests),
  `trace.ts`, highlight ring code (moved into a small in-page script).
- **Adapted:** `agent/toolSchemas.ts` (Anthropic tool format: `input_schema`),
  `agent/instructions.ts` (text replies spoken by a basic TTS: short sentences, no markdown).
- **Removed:** `realtime/session.ts`, WebRTC voice session in the overlay, `OPENAI_*` config.
- **New:** `server/` (HTTP + WebSocket, session manager, screencast), `agent/agentLoop.ts`
  (Claude streaming + tool loop + abort), `web/` (page: live view, mic, speech, panel), `Dockerfile`.

## Config (env / HF Space secrets)

| Var | Default | Notes |
|---|---|---|
| `ANTHROPIC_API_KEY` | required | Space secret |
| `ANTHROPIC_API_BASE` | `https://api.anthropic.com` | set to `https://api.shopaikey.com` |
| `ANTHROPIC_MODEL` | `claude-haiku-5-5` | fast model for spoken turns |
| `CRM_URL` | `https://demo.us.espocrm.com/` | |
| `PORT` | `7860` | HF Spaces port |
| `MAX_SESSIONS` | `3` | each session is a browser context |
| `SESSION_IDLE_MINUTES` | `10` | closes idle sessions |
| `ACCESS_CODE` | empty | if set, required to start; protects your API credit on a public URL |

## Hosting

- Current demo: `npm start` on a Mac with `cloudflared tunnel --url http://localhost:7860`. The URL
  is random and changes on each tunnel start. With the access code off, anyone with the link spends
  API credit; `MAX_SESSIONS` still caps concurrent sessions.
- Dockerfile from `mcr.microsoft.com/playwright` (Chromium and its system libraries included),
  runs as uid 1000 (an HF requirement), listens on 7860.
- Space secrets hold the API key and access code. Deploy = push to the Space's git repo.
- Free Spaces sleep after ~48 h idle; the first visit wakes it (about a minute).

## Risks and limits

- **Browser support:** Web Speech recognition works in Chrome and Edge, not Firefox; Safari is
  unreliable. Page shows a clear message otherwise. Audio is processed by the browser vendor's service.
- **Echo:** speaker output can be heard as speech and trigger barge-in. Mitigated by the echo
  filter above; headphones recommended.
- **Latency:** speech end -> 1.3 s end-of-turn wait -> Claude first sentence -> TTS. Kept low with
  a fast model, prompt caching (system prompt, tools, conversation history), short replies, a short
  spoken cue before each action, and TTS at 1.25x. The end-of-turn wait trades speed for not cutting
  the user off; tune `END_OF_TURN_MS` if it feels slow or still cuts in.
- **Proxy compatibility:** needs the Messages API with streaming and tool use at
  `ANTHROPIC_API_BASE`. Checked with a one-off request before building on it.
- **Public URL cost:** every visitor spends API credit. `ACCESS_CODE` and `MAX_SESSIONS` cap it.
- **Shared demo CRM:** unchanged from v1 (others can edit the same deals; daily reset).
- **View only:** the visitor watches the CRM stream but does not click in it; the agent drives.

## Build order

1. Check the proxy: one streaming tool-use request through `ANTHROPIC_API_BASE`.
2. Agent loop with abort + tests (fake Claude stream, fake CRM).
3. Server: sessions, WebSocket protocol, screencast.
4. Web page: live view, Web Speech, TTS, barge-in, panel.
5. Local end to end, then Dockerfile and deploy to the Space.
6. README + demo video script.
