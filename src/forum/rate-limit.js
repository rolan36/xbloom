/**
 * 进程内的滑动窗口限流。单进程部署够用；以后多实例了要换成共享存储。
 * 只挡滥用，不追求精确。
 */
export class RateLimiter {
  constructor({ maxKeys = 5000 } = {}) {
    this.maxKeys = maxKeys;
    this.buckets = new Map();
  }

  /**
   * 记一次命中。窗口内超过 max 次就返回 { ok: false, retryAfter }（毫秒）。
   */
  hit(key, max, windowMs) {
    const now = Date.now();
    const windowStart = now - windowMs;
    const recent = (this.buckets.get(key) ?? []).filter((at) => at > windowStart);

    if (recent.length >= max) {
      this.buckets.set(key, recent);
      return { ok: false, retryAfter: Math.max(1, recent[0] + windowMs - now) };
    }

    recent.push(now);
    this.buckets.set(key, recent);
    if (this.buckets.size > this.maxKeys) this.#prune(windowStart);
    return { ok: true, retryAfter: 0 };
  }

  reset() {
    this.buckets.clear();
  }

  /** 键太多时按「最久没动」清掉一半，宁可放宽限流也不能让内存一直涨 */
  #prune() {
    if (this.buckets.size <= this.maxKeys) return;
    const sorted = [...this.buckets.entries()].sort((a, b) => a[1].at(-1) - b[1].at(-1));
    for (const [key] of sorted) {
      if (this.buckets.size <= this.maxKeys / 2) break;
      this.buckets.delete(key);
    }
  }
}
