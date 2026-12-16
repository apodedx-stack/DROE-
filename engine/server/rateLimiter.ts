export interface RateLimitRule {
  windowMs: number;
  maxRequests: number;
  maxTrackedKeys?: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

/**
 * Bounded-memory sliding-counter rate limiter per client key (IP).
 * Caps tracked entries to protect container RAM against IP-rotation floods.
 */
export class InMemoryRateLimiter {
  private readonly rule: Required<RateLimitRule>;
  private readonly buckets = new Map<string, BucketEntry>();

  constructor(rule: RateLimitRule) {
    this.rule = {
      windowMs: Math.max(1_000, rule.windowMs),
      maxRequests: Math.max(1, rule.maxRequests),
      maxTrackedKeys: Math.max(100, rule.maxTrackedKeys ?? 5_000),
    };
  }

  public consume(rawKey: string, now: number = Date.now()): RateLimitDecision {
    const key = rawKey.trim() || 'unknown';
    this.pruneIfNeeded(now);

    const existing = this.buckets.get(key);
    if (!existing || now >= existing.resetAt) {
      const resetAt = now + this.rule.windowMs;
      this.buckets.set(key, { count: 1, resetAt });
      return {
        allowed: true,
        remaining: Math.max(0, this.rule.maxRequests - 1),
        retryAfterSeconds: Math.ceil(this.rule.windowMs / 1_000),
      };
    }

    if (existing.count >= this.rule.maxRequests) {
      const retryAfterMs = Math.max(1_000, existing.resetAt - now);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
      };
    }

    existing.count += 1;
    // Refresh insertion order for LRU eviction
    this.buckets.delete(key);
    this.buckets.set(key, existing);

    return {
      allowed: true,
      remaining: Math.max(0, this.rule.maxRequests - existing.count),
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1_000)),
    };
  }

  private pruneIfNeeded(now: number): void {
    if (this.buckets.size < this.rule.maxTrackedKeys) {
      return;
    }

    for (const [k, entry] of this.buckets.entries()) {
      if (now >= entry.resetAt) {
        this.buckets.delete(k);
      }
      if (this.buckets.size < this.rule.maxTrackedKeys) {
        return;
      }
    }

    while (this.buckets.size >= this.rule.maxTrackedKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.buckets.delete(oldestKey);
    }
  }
}

/**
 * Tracks active concurrent streaming connections globally and per client IP
 * to prevent connection exhaustion and unbounded server resource consumption.
 */
export class ConcurrentStreamTracker {
  private readonly maxPerClient: number;
  private readonly maxGlobal: number;
  private readonly perClientCounts = new Map<string, number>();
  private globalCount = 0;

  constructor(options: { maxPerClient?: number; maxGlobal?: number } = {}) {
    this.maxPerClient = Math.max(1, options.maxPerClient ?? 3);
    this.maxGlobal = Math.max(this.maxPerClient, options.maxGlobal ?? 24);
  }

  public tryAcquire(rawKey: string): (() => void) | null {
    const key = rawKey.trim() || 'unknown';
    const currentForClient = this.perClientCounts.get(key) ?? 0;

    if (this.globalCount >= this.maxGlobal || currentForClient >= this.maxPerClient) {
      return null;
    }

    this.globalCount += 1;
    this.perClientCounts.set(key, currentForClient + 1);

    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.globalCount = Math.max(0, this.globalCount - 1);
      const count = (this.perClientCounts.get(key) ?? 1) - 1;
      if (count <= 0) {
        this.perClientCounts.delete(key);
      } else {
        this.perClientCounts.set(key, count);
      }
    };
  }
}
