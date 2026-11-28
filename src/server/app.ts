import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright';
import { WebSocket, WebSocketServer } from 'ws';
import type { ModelClient } from '../agent/agentLoop.ts';
import type { AppConfig } from '../config.ts';
import { createTrace } from '../trace.ts';
import { accessCodeMatches, parseClientMessage } from './protocol.ts';
import { FailureLimiter, TokenBucket } from './rateLimit.ts';
import { clientIp, sameOrigin } from './requestInfo.ts';
import type { ServerMessage } from './protocol.ts';
import { Session } from './session.ts';

/** Drop video frames while this much is still queued for a slow visitor. */
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
const MAX_MESSAGE_BYTES = 16 * 1024;
/** Each user message costs a model call: allow a short burst, then about one per second. */
const USER_MESSAGE_BURST = 5;
const USER_MESSAGES_PER_SECOND = 1;
/** Any message type (interrupts included); beyond this the client is misbehaving and is dropped. */
const ANY_MESSAGE_BURST = 40;
const ANY_MESSAGES_PER_SECOND = 20;
/** Wrong access codes per client IP before further attempts are refused for the window. */
const MAX_CODE_FAILURES = 5;
const CODE_FAILURE_WINDOW_MS = 10 * 60_000;

const WEB_DIR = fileURLToPath(new URL('../../web/', import.meta.url));
const STATIC_FILES: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/speech.js': { file: 'speech.js', type: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; " +
    "object-src 'none'; base-uri 'self'; frame-ancestors 'self' https://huggingface.co",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
};

export interface AppDeps {
  config: AppConfig;
  model: ModelClient;
  /** Returns a connected browser, launching it if needed. */
  browser: () => Promise<Browser>;
}

/** HTTP server for the page plus the /ws WebSocket that runs visitor sessions. */
export function createApp(deps: AppDeps): { server: Server; closeAll: () => Promise<void> } {
  const sessions = new Set<Session>();
  let pending = 0; // sessions still logging in, counted against the limit
  const codeFailures = new FailureLimiter(MAX_CODE_FAILURES, CODE_FAILURE_WINDOW_MS);

  const server = createServer((req, res) => void serveHttp(req, res, deps.config));
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/ws' || !sameOrigin(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => handleSocket(ws, clientIp(req)));
  });

  function handleSocket(ws: WebSocket, ip: string): void {
    let session: Session | null = null;
    const userBucket = new TokenBucket(USER_MESSAGE_BURST, USER_MESSAGES_PER_SECOND);
    const anyBucket = new TokenBucket(ANY_MESSAGE_BURST, ANY_MESSAGES_PER_SECOND);
    let starting = false;
    let idleTimer: NodeJS.Timeout | undefined;

    const send = (msg: ServerMessage) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    };
    const end = async () => {
      clearTimeout(idleTimer);
      const s = session;
      session = null;
      if (s) {
        sessions.delete(s);
        await s.close();
      }
    };
    const touch = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        send({ type: 'error', message: 'Session ended after inactivity. Press Start to begin again.', fatal: true });
        ws.close();
      }, deps.config.sessionIdleMs);
    };

    const start = async (accessCode: string) => {
      if (session || starting) return;
      if (codeFailures.isBlocked(ip)) {
        send({ type: 'error', message: 'Too many wrong codes. Please try again later.', fatal: true });
        return;
      }
      if (!accessCodeMatches(deps.config.accessCode, accessCode)) {
        codeFailures.recordFailure(ip);
        send({ type: 'error', message: 'Wrong access code.', fatal: true });
        return;
      }
      if (sessions.size + pending >= deps.config.maxSessions) {
        send({ type: 'error', message: 'All demo seats are busy. Please try again in a few minutes.', fatal: true });
        return;
      }
      starting = true;
      pending++;
      send({ type: 'state', status: 'connecting' });
      const { trace } = createTrace(deps.config.tracesDir);
      trace('start', { model: deps.config.model, crm: deps.config.crmUrl });
      try {
        const opened = await Session.open(
          await deps.browser(),
          { crmUrl: deps.config.crmUrl, model: deps.model, trace },
          {
            send,
            frame: (jpeg) => {
              if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < MAX_BUFFERED_BYTES) ws.send(jpeg);
            },
            lost: () => {
              send({ type: 'error', message: 'The CRM browser stopped. Press Start to begin again.', fatal: true });
              void end().then(() => ws.close());
            },
          },
        );
        if (ws.readyState !== WebSocket.OPEN) {
          await opened.close(); // visitor left while we were logging in
          return;
        }
        session = opened;
        sessions.add(opened);
      } catch (err) {
        trace('error', { where: 'session_start', message: String(err) });
        send({ type: 'error', message: 'Could not open the CRM demo (it may be slow right now). Please try again in a minute.', fatal: true });
      } finally {
        starting = false;
        pending--;
      }
    };

    touch();
    ws.on('message', (data, isBinary) => {
      if (!anyBucket.take()) {
        ws.close(1008, 'Too many messages');
        return;
      }
      touch();
      const msg = isBinary ? null : parseClientMessage(data.toString());
      if (!msg) {
        send({ type: 'error', message: 'Invalid message.' });
        return;
      }
      if (msg.type === 'start') void start(msg.accessCode);
      else if (msg.type === 'stop') void end().then(() => ws.close());
      else if (!session) send({ type: 'error', message: 'Press Start first.' });
      else if (msg.type === 'user' && !userBucket.take()) send({ type: 'error', message: 'Too many messages. Please slow down.' });
      else session.handle(msg);
    });
    ws.on('close', () => void end());
    ws.on('error', () => void end());
  }

  return {
    server,
    closeAll: async () => {
      await Promise.all([...sessions].map((s) => s.close()));
      sessions.clear();
      wss.close();
    },
  };
}

async function serveHttp(req: IncomingMessage, res: ServerResponse, config: AppConfig): Promise<void> {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (req.method !== 'GET') {
    res.writeHead(405, SECURITY_HEADERS).end();
    return;
  }
  if (path === '/health') {
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' }).end('{"status":"ok"}');
    return;
  }
  if (path === '/config') {
    const body = JSON.stringify({ needsAccessCode: config.accessCode !== '' });
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(body);
    return;
  }
  const entry = STATIC_FILES[path];
  if (!entry) {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' }).end('Not found');
    return;
  }
  try {
    const body = await readFile(WEB_DIR + entry.file);
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': entry.type, 'Cache-Control': 'no-cache' }).end(body);
  } catch (err) {
    console.error('static file', entry.file, err);
    res.writeHead(500, SECURITY_HEADERS).end();
  }
}
