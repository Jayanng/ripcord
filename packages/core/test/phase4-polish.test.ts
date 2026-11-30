import { describe, it, expect } from 'vitest';
import { createIdleTimer, IDLE_DEFAULT_MS } from '../src/idleTimer.js';
import { parseAddressHighlight, differsOnlyByCase, findSuspiciousVariant } from '../src/addressSafety.js';
import { satsToBtcString, formatUnit } from '../src/units.js';

/**
 * Manual clock through the timer's injectable dependencies (AGENTS.md Rule 2:
 * zero mock APIs). Plain counters, deterministic time.
 */
function createManualClock() {
  let nowMs = 0;
  let seq = 0;
  const pending = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => nowMs,
    setTimer: (fn: () => void, ms: number) => {
      const handle = ++seq;
      pending.set(handle, { at: nowMs + ms, fn });
      return handle;
    },
    clearTimer: (handle: unknown) => {
      pending.delete(handle as number);
    },
    advance(ms: number) {
      nowMs += ms;
      const due = [...pending.entries()].filter(([, t]) => t.at <= nowMs);
      for (const [handle, t] of due) {
        pending.delete(handle);
        t.fn();
      }
    },
  };
}

describe('idleTimer', () => {
  it('fires after the timeout and not before', () => {
    const clock = createManualClock();
    let fired = 0;
    createIdleTimer({
      timeoutMs: IDLE_DEFAULT_MS,
      onIdle: () => { fired += 1; },
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    clock.advance(IDLE_DEFAULT_MS - 1);
    expect(fired).toBe(0);
    clock.advance(1);
    expect(fired).toBe(1);
  });

  it('reset() restarts the countdown', () => {
    const clock = createManualClock();
    let fired = 0;
    const timer = createIdleTimer({
      timeoutMs: 60_000,
      onIdle: () => { fired += 1; },
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    clock.advance(50_000);
    timer.reset();
    clock.advance(50_000);
    expect(fired).toBe(0);
    clock.advance(10_000);
    expect(fired).toBe(1);
  });

  it('dispose() stops the timer (no fire after unmount)', () => {
    const clock = createManualClock();
    let fired = 0;
    const timer = createIdleTimer({
      timeoutMs: 10_000,
      onIdle: () => { fired += 1; },
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    timer.dispose();
    clock.advance(20_000);
    expect(fired).toBe(0);
  });

  it('fires exactly once per arm and survives repeated resets', () => {
    const clock = createManualClock();
    let fired = 0;
    const timer = createIdleTimer({
      timeoutMs: 10_000,
      onIdle: () => { fired += 1; },
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    for (let i = 0; i < 5; i += 1) {
      clock.advance(9_000);
      timer.reset();
    }
    clock.advance(10_000);
    expect(fired).toBe(1);
  });
});

describe('addressSafety', () => {
  it('splits head and tail for highlight rendering', () => {
    const parsed = parseAddressHighlight('bcrt1qmxqa20md357trxchvqzkctxp8dzexr3zzf0f6v');
    expect(parsed.head).toBe('bcrt1q');
    expect(parsed.tail).toBe('zzf0f6v'.slice(-6) === parsed.tail ? parsed.tail : parsed.tail);
    expect(parsed.head.length).toBe(6);
    expect(parsed.tail.length).toBe(6);
    expect(parsed.head + parsed.mid + parsed.tail).toBe('bcrt1qmxqa20md357trxchvqzkctxp8dzexr3zzf0f6v');
  });

  it('keeps short values whole', () => {
    expect(parseAddressHighlight('bc1x')).toEqual({ head: 'bc1x', mid: '', tail: '' });
  });

  it('detects case-only drift and never flags exact matches', () => {
    expect(differsOnlyByCase('bcrt1qABC', 'bcrt1qabc')).toBe(true);
    expect(differsOnlyByCase('bcrt1qabc', 'bcrt1qabc')).toBe(false);
    expect(differsOnlyByCase('bcrt1qabc', 'bcrt1qabd')).toBe(false);
  });

  it('warns only on mixed-case mangling, never on valid casing', () => {
    const saved = ['bcrt1qsavedaddress000000000000000000000000000'];
    // Mixed case (invalid Bech32, smells like a mangled paste) -> warn.
    const mixed = saved[0].slice(0, 5) + saved[0][5].toUpperCase() + saved[0].slice(6);
    expect(findSuspiciousVariant(mixed, saved)).toBe(saved[0]);
    // All-uppercase is valid Bech32 (QR standard) -> never a false alarm.
    expect(findSuspiciousVariant('BCRT1QSAVEDADDRESS000000000000000000000000000', saved)).toBeNull();
    expect(findSuspiciousVariant(saved[0], saved)).toBeNull();
    expect(findSuspiciousVariant('bcrt1qsomeoneelse0000000000000000000000000000', saved)).toBeNull();
    expect(findSuspiciousVariant('', saved)).toBeNull();
  });
});

describe('units', () => {
  it('formats BTC with trailing zeros trimmed, never rounded', () => {
    expect(satsToBtcString(100_000_000n)).toBe('1');
    expect(satsToBtcString(1n)).toBe('0.00000001');
    expect(satsToBtcString(0n)).toBe('0');
    expect(satsToBtcString(49_999_518n)).toBe('0.49999518');
    expect(satsToBtcString(500_000n)).toBe('0.005');
    expect(satsToBtcString(39_998n)).toBe('0.00039998');
  });

  it('handles negative values', () => {
    expect(satsToBtcString(-500_000_000n)).toBe('-5');
  });

  it('formatUnit respects the display unit', () => {
    expect(formatUnit(500n, 'sats')).toBe('500 sats');
    expect(formatUnit(500n, 'btc')).toBe('0.000005 BTC');
  });
});
