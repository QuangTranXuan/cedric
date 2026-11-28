import type { IncomingMessage } from 'node:http';

/**
 * Blocks cross-site pages from opening a session with a visitor's browser (CSWSH).
 * Browsers always send Origin on a WebSocket upgrade, so a missing Origin is refused too.
 */
export function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return false;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  const forwarded = firstHeaderValue(req.headers['x-forwarded-host']);
  return host === req.headers.host || (forwarded !== '' && host === forwarded);
}

/**
 * Client address for rate limiting. Behind a reverse proxy (Hugging Face) the socket address is the
 * proxy, so the last X-Forwarded-For entry (the one the proxy appended) is used. Entries further
 * left are client-controlled and ignored.
 */
export function clientIp(req: IncomingMessage): string {
  const chain = String(req.headers['x-forwarded-for'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return chain.at(-1) ?? req.socket.remoteAddress ?? 'unknown';
}

function firstHeaderValue(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return (raw ?? '').split(',')[0]?.trim() ?? '';
}
