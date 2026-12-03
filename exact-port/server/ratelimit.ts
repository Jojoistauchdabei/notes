/* Federwerk: rate limiter for login and registration.
 *
 * scrypt is deliberately expensive (N=16384); unlimited attempts would turn
 * the endpoint itself into a weapon. Failed attempts are counted per key,
 * after N attempts a lock is applied, repeated locks double the lock time
 * (capped), and the map is bounded so an attacker cannot fill memory.
 *
 * Intentional imprecision: the limiter knows no accounts. A caller counts
 * failures per key and calls check() BEFORE hashing. Because "unknown email"
 * and "wrong password" share the key and trigger the same lock, lockout
 * responses cannot reveal which addresses exist.
 *
 * No dependencies, injectable clock (opts.now) for tests.
 */

export interface LimiterEntry {
  /** consecutive failures (reset on success) */
  count: number;
  /** time until which locked (0 = free) */
  blockedUntil: number;
  /** how many times already locked -> exponential step */
  penalties: number;
  /** last activity, so the map does not live forever */
  lastSeen: number;
}

export interface LimiterState {
  blocked: boolean;
  retryAfterMs: number;
  count: number;
  blockedUntil?: number;
}

export interface LimiterOptions {
  /** failures until first lock */
  limit: number;
  /** first lock time */
  baseMs: number;
  /** doubling per further lock */
  factor: number;
  /** cap for lock time */
  maxMs: number;
  /** hard upper bound for the map */
  maxEntries: number;
  /** when an untouched entry may die */
  idleMs: number;
  /** sweep once every N operations */
  sweepEvery: number;
  /** injectable clock */
  now: () => number;
}

export type LimiterOptionsInput = Partial<LimiterOptions>;

export const DEFAULTS: Readonly<LimiterOptions> = {
  limit: 5,
  baseMs: 60 * 1000,
  factor: 2,
  maxMs: 15 * 60 * 1000,
  maxEntries: 10000,
  idleMs: 30 * 60 * 1000,
  sweepEvery: 64,
  now: Date.now,
};

export interface Limiter {
  /** read-only: is another attempt allowed? does not count */
  check(key: string): LimiterState;
  /** count a failure and lock if needed */
  fail(key: string): LimiterState;
  /** success: reset counter and level */
  ok(key: string): void;
  sweep(): void;
  clear(): void;
  size(): number;
  peek(key: string): LimiterState;
  /** test/diagnostic: visible configuration */
  options: LimiterOptions;
}

export function createLimiter(opts?: LimiterOptionsInput): Limiter {
  const o: LimiterOptions = { ...DEFAULTS, ...(opts || {}) };
  const now = typeof o.now === 'function' ? o.now : Date.now;
  o.now = now;
  const entries = new Map<string, LimiterEntry>();
  let ops = 0;

  function penaltyFor(entry: LimiterEntry): number {
    // level 0 -> baseMs, level 1 -> baseMs*factor, ... capped at maxMs
    const raw = o.baseMs * Math.pow(o.factor, entry.penalties);
    return Math.min(o.maxMs, Math.round(raw));
  }

  /* Sweep dead entries, then enforce the upper bound. The hard cap is the
   * important part: idleMs alone only keeps the map small at low load. */
  function sweep(): void {
    const t = now();
    for (const [key, e] of entries) {
      const expired = !e.blockedUntil || e.blockedUntil <= t;
      if (expired && t - e.lastSeen > o.idleMs) entries.delete(key);
    }
    trim();
  }

  /* Hard upper bound: evict oldest lastSeen first. Losing a lock beats
   * killing the process with millions of entries. */
  function trim(): void {
    if (entries.size <= o.maxEntries) return;
    const sorted = [...entries.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen);
    for (let i = 0; i < entries.size - o.maxEntries; i++) entries.delete(sorted[i]![0]);
  }

  function gc(): void {
    if (++ops % o.sweepEvery === 0 || entries.size > o.maxEntries) sweep();
  }

  function entryFor(key: string, create: boolean): LimiterEntry | undefined {
    gc();
    const k = String(key);
    let e = entries.get(k);
    if (!e && create) {
      e = { count: 0, blockedUntil: 0, penalties: 0, lastSeen: now() };
      entries.set(k, e);
      // count the new entry too: trim after insert so size() holds
      if (entries.size > o.maxEntries) trim();
    }
    if (e) e.lastSeen = now();
    return e;
  }

  function check(key: string): LimiterState {
    const e = entryFor(key, false);
    if (!e) return { blocked: false, retryAfterMs: 0, count: 0 };
    const t = now();
    const blocked = e.blockedUntil > t;
    return { blocked, retryAfterMs: blocked ? e.blockedUntil - t : 0, count: e.count };
  }

  /* Count a failure. An ongoing lock is NOT extended, or a script could
   * push its own lock endlessly into the future (self-DoS). */
  function fail(key: string): LimiterState {
    const e = entryFor(key, true)!;
    const t = now();
    if (e.blockedUntil > t) return state(e, t);
    e.count += 1;
    if (e.count >= o.limit) {
      e.blockedUntil = t + penaltyFor(e);
      e.penalties += 1;
    }
    return state(e, t);
  }

  function state(e: { count: number; blockedUntil: number; penalties?: number }, t?: number): LimiterState {
    const zeit = t === undefined ? now() : t;
    return {
      blocked: e.blockedUntil > zeit,
      retryAfterMs: e.blockedUntil > zeit ? e.blockedUntil - zeit : 0,
      count: e.count,
      blockedUntil: e.blockedUntil,
    };
  }

  function ok(key: string): void {
    entries.delete(String(key));
    gc();
  }

  return {
    check,
    fail,
    ok,
    sweep,
    clear: () => entries.clear(),
    size: () => entries.size,
    peek: (key: string) => state(entryFor(key, false) || { count: 0, blockedUntil: 0, penalties: 0 }),
    options: { ...o, now },
  };
}
