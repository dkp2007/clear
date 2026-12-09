import type { Request, Response, NextFunction, RequestHandler } from 'express';

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
}

interface Bucket {
  count: number;
  windowStartedAt: number;
}

/**
 * Process-local fixed-window limiter. Use a shared/proxied limiter for
 * multi-instance deployments; this protects the default single-process app.
 */
export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const buckets = new Map<string, Bucket>();
  let lastCleanupAt = 0;

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    let bucket = buckets.get(key);

    if (!bucket || now - bucket.windowStartedAt >= options.windowMs) {
      bucket = { count: 0, windowStartedAt: now };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((bucket.windowStartedAt + options.windowMs - now) / 1000)
    );
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.maxRequests - bucket.count)));

    if (bucket.count > options.maxRequests) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many analysis requests. Please wait and try again.',
        },
      });
      return;
    }

    // Avoid retaining keys forever when the app is used by many clients.
    if (now - lastCleanupAt >= options.windowMs) {
      lastCleanupAt = now;
      for (const [bucketKey, value] of buckets) {
        if (now - value.windowStartedAt >= options.windowMs) buckets.delete(bucketKey);
      }
    }

    next();
  };
}
