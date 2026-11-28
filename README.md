---
title: Cedric
emoji: 🎙️
colorFrom: yellow
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
---

# Cedric: a voice guide for EspoCRM

Talk to Cedric and it walks you through **moving a deal (opportunity) to a new pipeline stage** in the
[EspoCRM demo](https://demo.us.espocrm.com/), operating the CRM while it speaks. You watch every click in a
live view. You can interrupt it, change your mind before it saves, ask questions midway, and ask what it did.

Use **Chrome or Edge** (voice input uses the browser's Web Speech API). Headphones help: without them
Cedric's voice can leak into the mic. Typing in the panel always works too.

## Run locally

Needs Node 22.9+ and an Anthropic API key (or a compatible proxy).

```bash
npm install && npx playwright install chromium
```

```bash
cp .env.example .env   # then put your key in ANTHROPIC_API_KEY
```

```bash
npm start
```

Open http://localhost:7860, press **Start** and talk. The server logs the conversation and every tool
call; each session's trace is written to `traces/<timestamp>.jsonl`.

| Command | What it does |
|---|---|
| `npm test` | Unit tests (stage parsing, tool router safety rules, agent loop and interruption, protocol, rate limits, origin check, echo filter) |
| `npm run typecheck` | TypeScript, strict |
| `npm run smoke` | Live browser check without voice or model: find, open, pick, correct, save, verify, show on board, then restore the original stage. Add `-- --headed` to watch. |

### Config

| Var | Default | Notes |
|---|---|---|
| `ANTHROPIC_API_KEY` | required | |
| `ANTHROPIC_API_BASE` | `https://api.anthropic.com` | e.g. `https://api.shopaikey.com` |
| `ANTHROPIC_MODEL` | `claude-haiku-5-5` | a fast model keeps spoken turns snappy; larger models (Sonnet, Opus) add seconds per reply |
| `CRM_URL` | `https://demo.us.espocrm.com/` | |
| `PORT` | `7860` | |
| `MAX_SESSIONS` | `3` | each session is one browser context |
| `SESSION_IDLE_MINUTES` | `10` | idle sessions are closed |
| `ACCESS_CODE` | empty | if set, visitors must enter it before a session starts |

## Deploy to Hugging Face Spaces

1. Create a Space with the **Docker** SDK (blank template).
2. In the Space settings, add **secrets**: `ANTHROPIC_API_KEY`, `ACCESS_CODE` (recommended on a public URL),
   and **variables** `ANTHROPIC_API_BASE`, `ANTHROPIC_MODEL` if you change them.
3. Push this repo to the Space's git remote. The front-matter at the top of this file tells HF to build the
   `Dockerfile` and route to port 7860.

Open the Space through its direct URL (`https://<user>-<space>.hf.space`). Inside the huggingface.co page
the app sits in an iframe, and some browsers block the microphone there. Free Spaces sleep after about 48 h
without visits; the first visit wakes it in about a minute.

## Try this

1. "Hi, I want to move a deal." → Cedric asks which one.
2. "Bulk order 56." → it searches, opens the deal, tells you the current stage and points at the Stage field.
3. "Move it to negotiation." → it opens the stage editor, picks Negotiation, highlights the save button
   and asks "Save Bulk Order #56 as Negotiation?"
4. **Interrupt / correct**: "Actually, make it proposal." → it re-picks and asks again.
   Or talk over it while it is speaking; it stops and listens.
5. **Ask midway**: "Wait, what does probability mean here?" → it answers, then reminds you the pick is unsaved.
6. "Yes, save it." → it saves, checks the server, and only then says it is saved (with the new probability).
7. "Show me on the board." → Kanban board, card highlighted in its new column.
8. **Move around**: "Go home", "go back", "back to the summary" (the deal page), "show all deals",
   "scroll down". Cedric moves the screen; if you are already there it says so. Leaving the deal
   discards an unsaved pick, and Cedric tells you.
9. "What did you just do?" → it recounts the actions from this session, including anything that was not saved.

## How it works

```mermaid
flowchart LR
    subgraph Visitor [Visitor's Chrome / Edge]
      Page[Page: live CRM view,<br/>captions, action log]
      STT[Web Speech recognition]
      TTS[speechSynthesis]
    end
    subgraph Space [Docker container]
      Server[Node HTTP + WebSocket]
      Agent[Agent loop<br/>Claude + tools]
      Router[ToolRouter<br/>state + safety rules]
      Driver[EspoDriver<br/>Playwright]
      Chromium[(Headless Chromium<br/>one context per visitor)]
    end
    Claude[(Claude API)]
    Espo[(EspoCRM demo)]
    STT --> Page --> TTS
    Page <-->|JSON + JPEG frames| Server
    Server --> Agent --> Router --> Driver --> Chromium --> Espo
    Agent <-->|streaming| Claude
    Chromium -->|CDP screencast| Server
```

- **Speech** is free and runs in the visitor's browser: Web Speech API for recognition (live partial
  results), `speechSynthesis` for Cedric's voice. Only text goes to the server.
- **Agent**: Claude Messages API with streaming and tool use. Reply text is split into sentences and sent
  to the page as soon as each one ends, so Cedric starts speaking before the reply is complete.
  The system prompt, tools and conversation so far are marked for prompt caching, so each turn only
  sends the new part. Replies are kept to one or two sentences and Cedric speaks at 1.25x.
- **Browser**: one headless Chromium on the server, one context per visitor, streamed to the page with CDP
  screencast. A highlight ring is drawn inside the CRM page, so it shows in the stream.
- **Tools** (`src/agent/toolSchemas.ts`): `find_opportunity`, `open_opportunity`, `select_stage`,
  `save_stage`, `cancel_stage_edit`, `show_on_pipeline_board`, `get_screen_state`, `point_to`,
  `go_to` (back, the open deal, all deals, home), `scroll`.
  Reads use EspoCRM's REST API in the page session (fast, exact); actions use the visible UI (so the user
  sees where things are), each preceded by a highlight on the element about to be used.

### Making interruption and correction safe

The model is not trusted with the parts that matter. `ToolRouter` and the agent loop keep the state:

- **Barge-in.** When the visitor speaks over Cedric (2+ words that are not an echo of what Cedric is
  saying), the page stops speaking and sends `interrupt`. The server aborts the Claude stream; the
  history keeps only the sentences already spoken, marked `[interrupted]`.
- **Interrupted actions do not run.** A tool already running finishes (actions are short and serialized);
  tool calls not started yet are answered with `INTERRUPTED` and shown as skipped.
- **Pick and save are separate tools.** `select_stage` only changes the dropdown; nothing is stored.
- **Save needs a fresh user turn.** `save_stage` is refused (`NEEDS_CONFIRMATION`) unless the user has
  spoken since the stage was picked, so the model cannot pick and save in one breath.
- **Corrections replace the pending pick.** Opening another deal or moving to another screen discards an
  unsaved pick, so a "wrong deal" correction can never save on the old record.
- **Success is verified, not assumed.** After saving, the stage is read back from the server and from the
  screen; only `verified: true` lets the agent say "saved". Otherwise it reports `NOT_VERIFIED`.

### Tracing failures

Every session writes `traces/<timestamp>.jsonl`: user and agent text, each tool call with arguments,
result and duration, interruptions, skipped calls and errors. Tool errors carry a code
(`AMBIGUOUS_STAGE`, `NO_RECORD_OPEN`, `NO_PREVIOUS`, `SELECT_MISMATCH`, `DROPDOWN_CLOSED`, `BROWSER_ERROR`, ...) that the
model is told how to handle, and the action log in the panel shows ✓ / ✕ / – per step.

### Hosting safeguards

- `ACCESS_CODE` (compared in constant time) and `MAX_SESSIONS` cap who can spend API credit.
- The WebSocket accepts only same-origin connections (an `Origin` header is required) and small messages
  (16 KB, user text up to 2000 chars).
- Rate limits per socket: user messages burst 5 then 1/s; all messages burst 40 then 20/s (over that the
  socket is closed). Five wrong access codes from one IP block it for 10 minutes.
- If a visitor's browser context crashes, the session ends and its seat is freed.
- Model and proxy errors reach the page as a fixed sentence; details stay in the trace.
- With `NODE_ENV=production` (the Docker image) the server log shows only the length of what was said;
  the full text is still in the trace file.
- Static files are a fixed allow-list; responses carry a CSP and `Permissions-Policy: microphone=(self)`.

## Layout

```
src/main.ts                 entry: config, Claude client, shared Chromium, HTTP server
src/config.ts               env config
src/server/app.ts           HTTP routes, WebSocket, access code, session limit, idle timeout
src/server/session.ts       one visitor: browser context, login, screencast, agent
src/server/protocol.ts      WebSocket message parsing
src/server/rateLimit.ts     token bucket per socket, failed-code limiter per IP
src/server/requestInfo.ts   same-origin check, client IP behind the proxy
src/server/screencast.ts    CDP screencast -> JPEG frames
src/agent/agentLoop.ts      streaming tool loop with interrupt handling
src/agent/claude.ts         Anthropic SDK client (custom base URL)
src/agent/instructions.ts   system prompt
src/agent/toolSchemas.ts    tools exposed to the model
src/agent/toolRouter.ts     tool execution, pending-change state, confirmation guard
src/agent/sentences.ts      streamed text -> sentences to speak
src/browser/                browser context setup, in-page highlight ring
src/crm/espoDriver.ts       Playwright driver for EspoCRM (search, open, pick, save, verify, board, navigate)
src/crm/stages.ts           spoken stage -> stage ("won", "next", "closed" -> ask)
src/trace.ts                JSONL trace + server log
web/                        page: live view, speech in/out, barge-in, panel
scripts/smoke.ts            live end-to-end check without voice
```

## Known limitations

- **Browser support.** Voice input needs Chrome or Edge; Firefox has no Web Speech recognition and Safari
  is unreliable. Speech is processed by the browser vendor's service.
- **Shared public demo.** Other visitors can change the same deals, and the demo resets daily. The search
  shows current stages, and the save check reads the server, so drift is reported, not hidden.
- **Echo.** Without headphones the mic can hear Cedric. The page ignores speech that mostly repeats what
  Cedric just said, but this is a heuristic. An echo could count as a user turn for the confirmation
  guard, which is why the agent also asks a yes/no question naming the deal and stage.
- **View only.** The visitor watches the CRM stream but does not click in it; Cedric drives.
- **Board view** shows the newest deals per column; an older deal may not be visible as a card.
- **One workflow.** Only stage changes are supported; other edits are declined. Navigation covers the deal
  page, all deals, home, back and scrolling; other CRM screens are reached only by going back.
