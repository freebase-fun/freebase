import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AppError } from '../errors/app-error.js';
import type { RateLimitStore } from './rate-limit-store.js';

export interface AuthRateLimiterOptions {
  store: RateLimitStore;
  enabled: boolean;
  maxAttempts: number;
  windowMs: number;
}

export interface AuthRateLimiter {
  /** Express middleware to place in front of a sensitive auth route. */
  middleware: RequestHandler;
  /** Clear this request's buckets (call after a successful login). */
  reset(req: Request): Promise<void>;
}

function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}

function emailPart(req: Request): string | null {
  const body = req.body as Record<string, unknown> | undefined;
  const raw = body && typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  return raw.length > 0 ? raw : null;
}

/** Keys are scoped per route group so a login attempt can't eat a reset budget. */
function keysFor(req: Request): string[] {
  const scope = `${req.baseUrl}${req.path}`;
  const keys = [`ip:${scope}:${clientIp(req)}`];
  const email = emailPart(req);
  if (email) {
    keys.push(`email:${scope}:${email}`);
  }
  return keys;
}

export function createAuthRateLimiter(options: AuthRateLimiterOptions): AuthRateLimiter {
  const { store, enabled, maxAttempts, windowMs } = options;

  const middleware: RequestHandler = (
    req: Request,
    res: Response,
    next: NextFunction,
  ): void => {
    if (!enabled) {
      next();
      return;
    }
    // Only throttle anonymous callers. An authenticated actor (e.g. an admin
    // creating user accounts) is exempt — this guards credential guessing and
    // email bombing, not legitimate signed-in use.
    if (req.actor.userId) {
      next();
      return;
    }

    void (async (): Promise<void> => {
      try {
        let worst: { count: number; resetAt: number } | null = null;
        for (const key of keysFor(req)) {
          const hit = await store.hit(key, windowMs);
          if (!worst || hit.count > worst.count) {
            worst = hit;
          }
        }

        if (worst && worst.count > maxAttempts) {
          const retryAfterSec = Math.max(1, Math.ceil((worst.resetAt - Date.now()) / 1000));
          res.setHeader('Retry-After', String(retryAfterSec));
          res.setHeader('RateLimit-Limit', String(maxAttempts));
          res.setHeader('RateLimit-Remaining', '0');
          res.setHeader('RateLimit-Reset', String(retryAfterSec));
          res
            .status(429)
            .json(
              new AppError(
                'RATE_LIMITED',
                'Too many attempts; please retry later',
              ).toResponseBody(),
            );
          return;
        }

        next();
      } catch (err) {
        next(err);
      }
    })();
  };

  const reset = async (req: Request): Promise<void> => {
    if (!enabled) {
      return;
    }
    for (const key of keysFor(req)) {
      await store.reset(key);
    }
  };

  return { middleware, reset };
}
