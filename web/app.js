// Cedric page: live CRM view, browser speech in and out, conversation panel.
// Speech-to-text: Web Speech API (Chrome / Edge). Text-to-speech: speechSynthesis.
import { createTurnBuffer, isBargeIn, isLikelyEcho } from './speech.js';

const MAX_CAPTIONS = 40;
const RESTART_DELAY_MS = 250;
/** Keep a finished sentence as an echo reference this long; the mic hears speakers with a lag. */
const ECHO_TAIL_MS = 1500;
/** Browser voices sound natural up to about 1.3; above that words start to blur. */
const SPEECH_RATE = 1.25;
/** Silence after the last word before the user's turn is sent. Chrome splits speech at short pauses. */
const END_OF_TURN_MS = 1300;

const $ = (id) => document.getElementById(id);
const ui = {
  status: document.querySelector('.status'),
  statusText: $('status-text'),
  startForm: $('start-form'),
  start: $('start'),
  codeField: $('code-field'),
  code: $('access-code'),
  notice: $('notice'),
  screen: $('screen'),
  screenEmpty: $('screen-empty'),
  captions: $('captions'),
  textForm: $('text-form'),
  textInput: $('text-input'),
  actions: $('actions'),
};

const STATUS_TEXT = {
  idle: 'Press Start and talk',
  connecting: 'Opening the CRM…',
  listening: 'Listening',
  thinking: 'Thinking',
  acting: 'Working in the CRM',
  speaking: 'Speaking',
  error: 'Something went wrong',
};

const state = {
  ws: null,
  running: false,
  ready: false,
  serverStatus: 'idle',
  /** Drop late "say" messages from a reply the user already talked over. */
  dropSays: false,
  frameUrl: null,
};

// ---------- status and captions ----------

function render() {
  let status = 'idle';
  if (state.running) {
    if (!state.ready) status = 'connecting';
    else if (speaker.active) status = 'speaking';
    else if (state.serverStatus === 'thinking' || state.serverStatus === 'acting') status = state.serverStatus;
    else status = listener.enabled ? 'listening' : 'idle';
  }
  ui.status.dataset.status = status;
  ui.statusText.textContent = status === 'idle' && state.running ? 'Type below to talk' : STATUS_TEXT[status];
}

function notice(text) {
  ui.notice.textContent = text ?? '';
  ui.notice.hidden = !text;
}

let partialEl = null;
function caption(role, text, final = true) {
  ui.captions.querySelector('.empty')?.remove();
  let el = partialEl;
  if (!el) {
    el = document.createElement('p');
    el.className = role;
    const who = document.createElement('b');
    who.textContent = role === 'you' ? 'You' : 'Cedric';
    el.append(who, document.createElement('span'));
    ui.captions.append(el);
  }
  el.className = final ? role : `${role} partial`;
  el.lastElementChild.textContent = text;
  partialEl = final ? null : el;
  while (ui.captions.children.length > MAX_CAPTIONS) ui.captions.firstElementChild.remove();
  ui.captions.scrollTop = ui.captions.scrollHeight;
}

function clearPartial() {
  partialEl?.remove();
  partialEl = null;
}

const MARKS = { running: '…', ok: '✓', fail: '✕', skipped: '–' };
function action({ id, label, status, detail }) {
  let li = ui.actions.querySelector(`li[data-id="${CSS.escape(id)}"]`);
  if (!li) {
    li = document.createElement('li');
    li.dataset.id = id;
    li.innerHTML = '<span class="mark"></span><span class="label"></span><span class="detail"></span>';
    ui.actions.append(li);
  }
  li.dataset.status = status;
  li.querySelector('.mark').textContent = MARKS[status] ?? '';
  li.querySelector('.label').textContent = label;
  li.querySelector('.detail').textContent = detail ?? '';
  ui.actions.scrollTop = ui.actions.scrollHeight;
}

// ---------- speech out ----------

const speaker = {
  active: false,
  current: '',
  recent: [], // { text, until }

  pickVoice() {
    const voices = speechSynthesis.getVoices().filter((v) => v.lang?.startsWith('en'));
    return (
      voices.find((v) => /Google US English|Samantha|Aria|Jenny/i.test(v.name)) ??
      voices.find((v) => v.lang === 'en-US') ??
      voices[0] ??
      null
    );
  },

  say(text) {
    if (!('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    const voice = this.pickVoice();
    if (voice) u.voice = voice;
    u.rate = SPEECH_RATE;
    u.onstart = () => {
      this.active = true;
      this.current = text;
      render();
    };
    const done = () => {
      this.recent.push({ text, until: Date.now() + ECHO_TAIL_MS });
      if (this.current === text) this.current = '';
      this.active = speechSynthesis.speaking || speechSynthesis.pending;
      render();
    };
    u.onend = done;
    u.onerror = done;
    speechSynthesis.speak(u);
  },

  /** Text the mic might be hearing right now: the sentence being spoken plus ones just finished. */
  echoReference() {
    const now = Date.now();
    this.recent = this.recent.filter((r) => r.until > now);
    return [this.current, ...this.recent.map((r) => r.text)].join(' ');
  },

  isBusy() {
    return this.active || speechSynthesis.speaking || speechSynthesis.pending;
  },

  stop() {
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    this.active = false;
    this.current = '';
    render();
  },
};

// ---------- speech in ----------

const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;

const listener = {
  rec: null,
  enabled: false,

  start() {
    if (!Recognition) {
      notice('Voice input needs Chrome or Edge. You can still type to Cedric below.');
      return;
    }
    this.enabled = true;
    this.rec = new Recognition();
    this.rec.continuous = true;
    this.rec.interimResults = true;
    this.rec.lang = 'en-US';
    this.rec.onresult = (e) => this.onResult(e);
    this.rec.onerror = (e) => this.onError(e);
    this.rec.onend = () => {
      // Chrome ends recognition after silence or a network hiccup; keep listening while running.
      if (this.enabled) setTimeout(() => this.enabled && this.safeStart(), RESTART_DELAY_MS);
    };
    this.safeStart();
    render();
  },

  safeStart() {
    try {
      this.rec.start();
    } catch {
      // Already started: harmless.
    }
  },

  stop() {
    this.enabled = false;
    this.rec?.abort();
    this.rec = null;
    turn.clear();
    clearPartial();
    render();
  },

  onResult(e) {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const result = e.results[i];
      const text = result[0]?.transcript?.trim() ?? '';
      if (!text) continue;
      const echoRef = speaker.echoReference();
      if (result.isFinal) {
        if (echoRef && isLikelyEcho(text, echoRef)) {
          clearPartial();
          continue;
        }
        if (speaker.isBusy()) bargeIn();
        turn.addFinal(text);
        caption('you', turn.pending(), false);
      } else {
        if (speaker.isBusy() && isBargeIn(text, echoRef)) bargeIn();
        if (!echoRef || !isLikelyEcho(text, echoRef)) {
          turn.heardInterim();
          caption('you', [turn.pending(), text].filter(Boolean).join(' '), false);
        }
      }
    }
  },

  onError(e) {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      this.enabled = false;
      notice('Microphone is blocked. Allow it in the address bar, or type to Cedric below.');
      render();
    } else if (e.error === 'audio-capture') {
      this.enabled = false;
      notice('No microphone found. You can type to Cedric below.');
      render();
    }
    // "no-speech", "aborted", "network": onend restarts recognition.
  },
};

/** Final speech pieces wait here until the user pauses, then go out as one turn. */
const turn = createTurnBuffer({ delayMs: END_OF_TURN_MS, onTurn: (text) => sendUser(text) });

/** The user talked over Cedric: stop speaking now and tell the server to stop the reply. */
function bargeIn() {
  speaker.stop();
  state.dropSays = true;
  send({ type: 'interrupt' });
}

// ---------- connection ----------

function send(msg) {
  if (state.ws?.readyState === WebSocket.OPEN) state.ws.send(JSON.stringify(msg));
}

function sendUser(text) {
  if (!state.ready) return;
  caption('you', text);
  send({ type: 'user', text });
}

function onServerMessage(event) {
  if (event.data instanceof Blob) {
    showFrame(event.data);
    return;
  }
  let msg;
  try {
    msg = JSON.parse(event.data);
  } catch {
    return;
  }
  switch (msg.type) {
    case 'ready':
      state.ready = true;
      ui.textInput.disabled = false;
      ui.textForm.querySelector('button').disabled = false;
      listener.start();
      break;
    case 'say':
      if (state.dropSays) break;
      caption('cedric', msg.text);
      speaker.say(msg.text);
      break;
    case 'action':
      action(msg);
      break;
    case 'state':
      state.serverStatus = msg.status;
      if (msg.status === 'thinking') state.dropSays = false;
      break;
    case 'error':
      notice(msg.message);
      if (msg.fatal) stop(false);
      break;
  }
  render();
}

function showFrame(blob) {
  const url = URL.createObjectURL(blob);
  const previous = state.frameUrl;
  state.frameUrl = url;
  ui.screen.src = url;
  ui.screen.hidden = false;
  ui.screenEmpty.hidden = true;
  if (previous) ui.screen.addEventListener('load', () => URL.revokeObjectURL(previous), { once: true });
}

/** The last frame stays on screen; its blob URL can go once the image has decoded. */
function releaseLastFrame() {
  const url = state.frameUrl;
  if (!url) return;
  state.frameUrl = null;
  if (ui.screen.complete) URL.revokeObjectURL(url);
  else ui.screen.addEventListener('load', () => URL.revokeObjectURL(url), { once: true });
}

function start() {
  notice('');
  // speechSynthesis needs a user gesture before it may talk; this click is it.
  if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(''));
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.binaryType = 'blob';
  state.ws = ws;
  state.running = true;
  state.ready = false;
  setRunning(true);
  ws.onopen = () => send({ type: 'start', accessCode: ui.code.value });
  ws.onmessage = onServerMessage;
  ws.onclose = () => {
    if (state.ws === ws && state.running) {
      notice('Connection closed. Press Start to begin again.');
      stop(false);
    }
  };
  render();
}

function stop(tellServer = true) {
  if (tellServer) send({ type: 'stop' });
  listener.stop();
  speaker.stop();
  const ws = state.ws;
  state.ws = null;
  state.running = false;
  state.ready = false;
  state.serverStatus = 'idle';
  ws?.close();
  releaseLastFrame();
  ui.textInput.disabled = true;
  ui.textForm.querySelector('button').disabled = true;
  setRunning(false);
  render();
}

function setRunning(running) {
  ui.start.dataset.running = String(running);
  ui.start.textContent = running ? 'End' : 'Start';
  ui.code.disabled = running;
}

// ---------- wiring ----------

ui.startForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (state.running) stop();
  else start();
});

ui.textForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = ui.textInput.value.trim();
  if (!text) return;
  if (speaker.isBusy()) bargeIn();
  turn.clear();
  sendUser(text);
  ui.textInput.value = '';
});

window.addEventListener('beforeunload', () => send({ type: 'stop' }));

fetch('/config')
  .then((r) => r.json())
  .then((cfg) => {
    ui.codeField.hidden = !cfg.needsAccessCode;
  })
  .catch(() => undefined);

render();
