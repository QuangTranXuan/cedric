import { describe, expect, it } from 'vitest';
import { FailureLimiter, TokenBucket } from '../src/server/rateLimit.ts';

function clock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe('TokenBucket', () => {
  it('allows a burst up to capacity, then refuses', () => {
    const c = clock();
    const bucket = new TokenBucket(3, 1, c.now);
    expect([bucket.take(), bucket.take(), bucket.take(), bucket.take()]).toEqual([true, true, true, false]);
  });

  it('refills over time but never above capacity', () => {
    const c = clock();
    const bucket = new TokenBucket(2, 1, c.now);
    bucket.take();
    bucket.take();
    c.advance(1000);
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
    c.advance(60_000);
    expect([bucket.take(), bucket.take(), bucket.take()]).toEqual([true, true, false]);
  });
});

describe('FailureLimiter', () => {
  it('blocks a key after max failures and lets it go when the window ends', () => {
    const c = clock();
    const limiter = new FailureLimiter(2, 1000, 100, c.now);
    limiter.recordFailure('1.2.3.4');
    expect(limiter.isBlocked('1.2.3.4')).toBe(false);
    limiter.recordFailure('1.2.3.4');
    expect(limiter.isBlocked('1.2.3.4')).toBe(true);
    expect(limiter.isBlocked('5.6.7.8')).toBe(false);
    c.advance(1000);
    expect(limiter.isBlocked('1.2.3.4')).toBe(false);
  });

  it('stays bounded when many keys fail', () => {
    const c = clock();
    const limiter = new FailureLimiter(1, 1000, 3, c.now);
    for (const ip of ['a', 'b', 'c', 'd']) limiter.recordFailure(ip);
    expect(limiter.isBlocked('a')).toBe(false); // oldest evicted to stay within 3 keys
    expect(limiter.isBlocked('d')).toBe(true);
  });
});
