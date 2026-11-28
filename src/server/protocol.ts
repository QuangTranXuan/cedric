import { createHash, timingSafeEqual } from 'node:crypto';
import type { ActionStatus, AgentStatus } from '../agent/agentLoop.ts';

/** Longest utterance accepted from the page; real speech is far shorter. */
export const MAX_USER_TEXT = 2_000;

export type ClientMessage =
  | { type: 'start'; accessCode: string }
  | { type: 'user'; text: string }
  | { type: 'interrupt' }
  | { type: 'stop' };

export type ServerMessage =
  | { type: 'ready' }
  | { type: 'say'; text: string }
  | { type: 'action'; id: string; label: string; status: ActionStatus; detail: string }
  | { type: 'state'; status: AgentStatus | 'connecting' }
  | { type: 'error'; message: string; fatal?: boolean };

/** Parse and validate one WebSocket text message from the page. Returns null if invalid. */
export function parseClientMessage(raw: string): ClientMessage | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const msg = data as Record<string, unknown>;
  switch (msg.type) {
    case 'start':
      return { type: 'start', accessCode: typeof msg.accessCode === 'string' ? msg.accessCode.slice(0, 200) : '' };
    case 'user': {
      if (typeof msg.text !== 'string') return null;
      const text = msg.text.trim();
      if (!text || text.length > MAX_USER_TEXT) return null;
      return { type: 'user', text };
    }
    case 'interrupt':
      return { type: 'interrupt' };
    case 'stop':
      return { type: 'stop' };
    default:
      return null;
  }
}

/** Constant-time access code check. An empty expected code means no code is required. */
export function accessCodeMatches(expected: string, given: string): boolean {
  if (!expected) return true;
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(expected), digest(given));
}
