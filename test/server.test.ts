import { describe, expect, it } from 'vitest';
import { accessCodeMatches, MAX_USER_TEXT, parseClientMessage } from '../src/server/protocol.ts';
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
