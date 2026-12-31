import express, { type Request } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { errorHandler } from '../middleware/error-handler.js';
import { MemoryRateLimitStore } from './memory-rate-limit-store.js';
import { createAuthRateLimiter } from './rate-limit-middleware.js';

interface BuildOptions {
  enabled?: boolean;
  maxAttempts?: number;
  actorUserId?: string | null;
}

function buildApp(options: BuildOptions = {}): express.Express {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());

  // Stand in for the real auth middleware, which always sets req.actor.
  app.use((req: Request, _res, next) => {
    (req as unknown as { actor: { userId: string | null; isAdmin: boolean } }).actor = {
      userId: options.actorUserId ?? null,
      isAdmin: false,
    };
    next();
  });

  const limiter = createAuthRateLimiter({
    store: new MemoryRateLimitStore({ sweepIntervalMs: 0 }),
    enabled: options.enabled ?? true,
    maxAttempts: options.maxAttempts ?? 3,
    windowMs: 60_000,
  });

  // Simulates failed attempts: the count stands (no reset).
  app.post('/guess', limiter.middleware, (_req, res) => {
    res.status(200).json({ ok: true });
  });

  // Simulates a successful login: clears the caller's budget.
  app.post('/login', limiter.middleware, async (req, res) => {
    await limiter.reset(req);
    res.status(200).json({ ok: true });
  });

  app.use(errorHandler);
  return app;
}

describe('createAuthRateLimiter middleware', () => {
  it('blocks once the limit is exceeded and sets Retry-After', async () => {
    const app = buildApp({ maxAttempts: 3 });
    const ip = '1.2.3.4';

    for (let i = 0; i < 3; i += 1) {
      const ok = await request(app).post('/guess').set('X-Forwarded-For', ip).send({});
      expect(ok.status).toBe(200);
    }

    const blocked = await request(app).post('/guess').set('X-Forwarded-For', ip).send({});
    expect(blocked.status).toBe(429);
    expect((blocked.body as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.headers['ratelimit-limit']).toBe('3');
  });

  it('tracks separate IPs independently when no email is supplied', async () => {
    const app = buildApp({ maxAttempts: 2 });

    // Exhaust one IP well past the limit.
    for (let i = 0; i < 5; i += 1) {
      await request(app).post('/guess').set('X-Forwarded-For', '10.0.0.1').send({});
    }

    // A different IP still has its full budget.
    const fresh = await request(app).post('/guess').set('X-Forwarded-For', '10.0.0.2').send({});
    expect(fresh.status).toBe(200);
  });

  it('throttles one email even across many IPs', async () => {
    const app = buildApp({ maxAttempts: 3 });
    const email = 'victim@example.com';

    for (let i = 0; i < 3; i += 1) {
      const ok = await request(app)
        .post('/guess')
        .set('X-Forwarded-For', `10.1.1.${i}`)
        .send({ email });
      expect(ok.status).toBe(200);
    }

    // New IP, but the email bucket is spent.
    const blocked = await request(app)
      .post('/guess')
      .set('X-Forwarded-For', '10.1.1.99')
      .send({ email });
    expect(blocked.status).toBe(429);
  });

  it('exempts authenticated callers', async () => {
    const app = buildApp({ maxAttempts: 1, actorUserId: 'user-123' });

    for (let i = 0; i < 5; i += 1) {
      const res = await request(app).post('/guess').set('X-Forwarded-For', '5.5.5.5').send({});
      expect(res.status).toBe(200);
    }
  });

  it('does nothing when disabled', async () => {
    const app = buildApp({ enabled: false, maxAttempts: 1 });

    for (let i = 0; i < 5; i += 1) {
      const res = await request(app).post('/guess').set('X-Forwarded-For', '6.6.6.6').send({});
      expect(res.status).toBe(200);
    }
  });

  it('clears the budget after a successful login', async () => {
    const app = buildApp({ maxAttempts: 3 });
    const ip = '7.7.7.7';

    // Each success resets, so the caller never trips the limit.
    for (let i = 0; i < 6; i += 1) {
      const res = await request(app).post('/login').set('X-Forwarded-For', ip).send({});
      expect(res.status).toBe(200);
    }
  });
});
