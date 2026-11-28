import { describe, expect, it } from 'vitest';
import type { IncomingMessage } from 'node:http';
import { accessCodeMatches, MAX_USER_TEXT, parseClientMessage } from '../src/server/protocol.ts';
import { clientIp, sameOrigin } from '../src/server/requestInfo.ts';
import { summarize } from '../src/trace.ts';
import { isBargeIn, isLikelyEcho, words } from '../web/speech.js';

describe('parseClientMessage', () => {
  it.each([
    ['{"type":"start","accessCode":"abc"}', { type: 'start', accessCode: 'abc' }],
    ['{"type":"start"}', { type: 'start', accessCode: '' }],
    ['{"type":"user","text":"  move it  "}', { type: 'user', text: 'move it' }],
    ['{"type":"interrupt"}', { type: 'interrupt' }],
    ['{"type":"stop"}', { type: 'stop' }],
  ])('accepts %s', (raw, expected) => {
    expect(parseClientMessage(raw)).toEqual(expected);
  });

  it.each([
    ['not json', 'not json'],
    ['unknown type', '{"type":"exec"}'],
    ['empty text', '{"type":"user","text":"   "}'],
    ['non-string text', '{"type":"user","text":42}'],
    ['too long text', JSON.stringify({ type: 'user', text: 'a'.repeat(MAX_USER_TEXT + 1) })],
    ['array', '[]'],
    ['null', 'null'],
  ])('rejects %s', (_name, raw) => {
    expect(parseClientMessage(raw)).toBeNull();
  });
});

describe('accessCodeMatches', () => {
  it('allows anyone when no code is configured', () => {
    expect(accessCodeMatches('', '')).toBe(true);
    expect(accessCodeMatches('', 'anything')).toBe(true);
  });

  it('requires the exact code when one is configured', () => {
    expect(accessCodeMatches('s3cret', 's3cret')).toBe(true);
    expect(accessCodeMatches('s3cret', 's3cre')).toBe(false);
    expect(accessCodeMatches('s3cret', '')).toBe(false);
  });
});

describe('speech helpers', () => {
  it('splits words and keeps deal numbers', () => {
    expect(words('Bulk Order #56, right?')).toEqual(['bulk', 'order', '#56', 'right']);
  });

  it('treats the mic hearing Cedric as echo', () => {
    const spoken = 'I found Bulk Order #56. It is in Proposal.';
    expect(isLikelyEcho('it is in proposal', spoken)).toBe(true);
    expect(isLikelyEcho('no make it negotiation', spoken)).toBe(false);
  });

  it('barges in only on two or more words that are not echo', () => {
    const spoken = 'Shall I save Negotiation?';
    expect(isBargeIn('wait', spoken)).toBe(false);
    expect(isBargeIn('save negotiation', spoken)).toBe(false);
    expect(isBargeIn('no wait stop', spoken)).toBe(true);
    expect(isBargeIn('stop please', '')).toBe(true);
  });
});

function request(headers: Record<string, string>, remoteAddress = '10.0.0.1'): IncomingMessage {
  return { headers, socket: { remoteAddress } } as unknown as IncomingMessage;
}

describe('sameOrigin', () => {
  it.each([
    ['same host', { host: 'cedric.test', origin: 'https://cedric.test' }, true],
    ['behind the HF proxy', { host: 'internal:7860', origin: 'https://u-cedric.hf.space', 'x-forwarded-host': 'u-cedric.hf.space' }, true],
    ['other site', { host: 'cedric.test', origin: 'https://evil.test' }, false],
    ['no Origin header', { host: 'cedric.test' }, false],
    ['garbage Origin', { host: 'cedric.test', origin: 'not a url' }, false],
  ])('%s', (_name, headers, expected) => {
    expect(sameOrigin(request(headers))).toBe(expected);
  });
});

describe('clientIp', () => {
  it('uses the entry the proxy appended, ignoring client-supplied ones', () => {
    expect(clientIp(request({ 'x-forwarded-for': '6.6.6.6, 1.2.3.4' }))).toBe('1.2.3.4');
  });

  it('falls back to the socket address without a proxy', () => {
    expect(clientIp(request({}, '127.0.0.1'))).toBe('127.0.0.1');
  });
});

describe('trace summary', () => {
  it('hides what was said when text logging is off', () => {
    expect(summarize('user', { text: 'move bulk order 56' }, false)).toBe('  you    > (18 chars)');
    expect(summarize('user', { text: 'move bulk order 56' }, true)).toContain('move bulk order 56');
  });
});
