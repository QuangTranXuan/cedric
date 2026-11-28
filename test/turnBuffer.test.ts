import { describe, expect, it } from 'vitest';
import { createTurnBuffer } from '../web/speech.js';

/** Manual clock: timers fire only when the test advances time. */
function fakeTimers() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimer: (fn: () => void, ms: number) => {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (id: unknown) => {
      if (typeof id === "number") timers.delete(id);
    },
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(id);
          t.fn();
        }
      }
    },
  };
}

function setup(delayMs = 1000) {
  const turns: string[] = [];
  const clock = fakeTimers();
  const buffer = createTurnBuffer({
    delayMs,
    onTurn: (text: string) => turns.push(text),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  return { turns, clock, buffer };
}

describe('createTurnBuffer', () => {
  it('sends a final result only after the silence delay', () => {
    const { turns, clock, buffer } = setup();
    buffer.addFinal('move bulk order 56');
    clock.advance(999);
    expect(turns).toEqual([]);
    clock.advance(1);
    expect(turns).toEqual(['move bulk order 56']);
  });

  it('joins final chunks split by a short pause into one turn', () => {
    const { turns, clock, buffer } = setup();
    buffer.addFinal('The company name is.');
    clock.advance(600);
    buffer.addFinal('CS GO and the deal is Tablet Purchase.');
    clock.advance(1000);
    expect(turns).toEqual(['The company name is. CS GO and the deal is Tablet Purchase.']);
  });

  it('waits while interim speech keeps arriving', () => {
    const { turns, clock, buffer } = setup();
    buffer.addFinal('the deal is');
    clock.advance(800);
    buffer.heardInterim();
    clock.advance(800);
    expect(turns).toEqual([]);
    clock.advance(200);
    expect(turns).toEqual(['the deal is']);
  });

  it('interim speech with nothing buffered starts no timer', () => {
    const { turns, clock, buffer } = setup();
    buffer.heardInterim();
    clock.advance(5000);
    expect(turns).toEqual([]);
  });

  it('flush sends buffered text at once and clear drops it', () => {
    const { turns, clock, buffer } = setup();
    buffer.addFinal('yes');
    buffer.flush();
    expect(turns).toEqual(['yes']);
    buffer.addFinal('stale');
    buffer.clear();
    clock.advance(5000);
    expect(turns).toEqual(['yes']);
    expect(buffer.pending()).toBe('');
  });

  it('pending shows the text heard so far', () => {
    const { buffer } = setup();
    buffer.addFinal('bulk order');
    buffer.addFinal('56');
    expect(buffer.pending()).toBe('bulk order 56');
  });
});
