import { describe, expect, it } from 'vitest';
import { resolveStage } from '../src/crm/stages.ts';

describe('resolveStage', () => {
  it.each([
    ['Proposal', 'Proposal'],
    ['negotiating', 'Negotiation'],
    ['the negotiation stage', 'Negotiation'],
    ['qualified', 'Qualification'],
    ['won', 'Closed Won'],
    ['Closed-Lost', 'Closed Lost'],
    ['closed won', 'Closed Won'],
  ])('maps "%s" to %s', (input, expected) => {
    expect(resolveStage(input)).toEqual({ kind: 'ok', stage: expected });
  });

  it('treats bare "closed" as ambiguous instead of guessing', () => {
    const r = resolveStage('closed');
    expect(r.kind).toBe('ambiguous');
    if (r.kind === 'ambiguous') expect(r.options).toEqual(['Closed Won', 'Closed Lost']);
  });

  it('moves to the next open stage', () => {
    expect(resolveStage('next', 'Qualification')).toEqual({ kind: 'ok', stage: 'Proposal' });
  });

  it('moves to the previous stage', () => {
    expect(resolveStage('previous', 'Proposal')).toEqual({ kind: 'ok', stage: 'Qualification' });
  });

  it('asks won or lost when moving next from Negotiation', () => {
    expect(resolveStage('next stage', 'Negotiation').kind).toBe('ambiguous');
  });

  it('refuses a relative move without a known current stage', () => {
    expect(resolveStage('next').kind).toBe('unknown');
  });

  it('refuses a relative move from a closed deal', () => {
    expect(resolveStage('next', 'Closed Won').kind).toBe('unknown');
  });

  it('rejects things that are not stages', () => {
    const r = resolveStage('banana');
    expect(r.kind).toBe('unknown');
  });
});
