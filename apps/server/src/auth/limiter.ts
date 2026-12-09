/**
 * Counts failed login attempts per key (client IP, username) in a sliding window.
 * In memory on purpose: a restart resetting the counters is acceptable for a
 * single-process app, and it keeps the database free of attacker-controlled rows.
 */
/** Most keys kept; beyond it, expired ones go first, then the oldest (L2 review E5). */
const MAX_KEYS = 10_000;

export class FailureLimiter {
  private readonly failures = new Map<string, number[]>();
  /** Password checks still running per key: they count until they finish (see start). */
  private readonly running = new Map<string, number>();
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(maxFailures = 10, windowMs = 15 * 60 * 1000, now: () => number = Date.now) {
    this.maxFailures = maxFailures;
    this.windowMs = windowMs;
    this.now = now;
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - this.windowMs;
    const kept = (this.failures.get(key) ?? []).filter((t) => t > cutoff);
    if (kept.length === 0) this.failures.delete(key);
    else this.failures.set(key, kept);
    return kept;
  }

  isBlocked(...keys: string[]): boolean {
    return keys.some((k) => this.recent(k).length + (this.running.get(k) ?? 0) >= this.maxFailures);
  }

  /**
   * Counts an attempt as under way. Call it straight after isBlocked, with nothing awaited in
   * between, and finish() once the password check is done: guesses sent together then see each
   * other instead of all passing the check while the slow hash runs (adversarial review
   * 2026-12-09 #13; the catalog's limiter does the same).
   */
  start(...keys: string[]): void {
    for (const k of keys) this.running.set(k, (this.running.get(k) ?? 0) + 1);
  }

  finish(...keys: string[]): void {
    for (const k of keys) {
      const n = (this.running.get(k) ?? 1) - 1;
      if (n > 0) this.running.set(k, n);
      else this.running.delete(k);
    }
  }

  fail(...keys: string[]): void {
    for (const k of keys) {
      const times = [...this.recent(k), this.now()];
      this.failures.delete(k); // re-insert, so the Map's order is oldest activity first
      this.failures.set(k, times);
    }
    if (this.failures.size > MAX_KEYS) this.prune();
  }

  /** Keys being tracked (for tests). */
  get size(): number {
    return this.failures.size;
  }

  /** Forgets keys whose failures have all expired; if still too many, the oldest ones. */
  private prune(): void {
    for (const k of [...this.failures.keys()]) this.recent(k);
    for (const k of this.failures.keys()) {
      if (this.failures.size <= MAX_KEYS) break;
      this.failures.delete(k);
    }
  }

  reset(...keys: string[]): void {
    for (const k of keys) this.failures.delete(k);
  }
}
