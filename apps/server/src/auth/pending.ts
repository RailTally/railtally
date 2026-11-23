import { randomToken } from './tokens.ts';

/**
 * Holds short-lived, one-time values keyed by a random id that goes in a cookie:
 * an OIDC login in progress, or an OIDC identity waiting for first-run setup.
 * In memory: losing them on restart just means "log in again".
 */
export class PendingStore<T> {
  private readonly items = new Map<string, { value: T; expires: number }>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(ttlMs = 10 * 60 * 1000, now: () => number = Date.now) {
    this.ttlMs = ttlMs;
    this.now = now;
  }

  put(value: T): string {
    this.sweep();
    const id = randomToken();
    this.items.set(id, { value, expires: this.now() + this.ttlMs });
    return id;
  }

  /** Returns the value without consuming it. */
  peek(id: string | undefined): T | null {
    if (!id) return null;
    const item = this.items.get(id);
    if (!item || item.expires <= this.now()) return null;
    return item.value;
  }

  /** Returns and removes the value (one use only). */
  take(id: string | undefined): T | null {
    const value = this.peek(id);
    if (id) this.items.delete(id);
    return value;
  }

  private sweep(): void {
    const t = this.now();
    for (const [id, item] of this.items) if (item.expires <= t) this.items.delete(id);
  }
}
