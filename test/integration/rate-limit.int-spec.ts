import { Controller, Get } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Redis } from 'ioredis';
import request from 'supertest';
import { configureApp } from '../../src/app.factory';
import { AppModule } from '../../src/app.module';
import { Public } from '../../src/modules/auth/auth.decorators';
import { RedisThrottlerStorage } from '../../src/rate-limit/redis-throttler.storage';
import { FORWARDED_CLIENT_IP_HEADER, PROXY_AUTH_HEADER } from '../../src/common/http/client-ip';
import { startEnvironment, type TestEnvironment } from './environment';

// Phase 1 has no throttled business endpoints yet, so the suite mounts a probe route.
@Controller({ path: 'rate-limit-probe', version: '1' })
@Public()
class ProbeController {
  @Get()
  get() {
    return { ok: true };
  }
}

describe('Rate limiting backed by Redis', () => {
  let env: TestEnvironment;
  let app: NestExpressApplication;
  let redis: Redis;

  beforeAll(async () => {
    env = await startEnvironment();
    redis = new Redis(env.redisUrl);
    const config = env.config({ rateLimit: { windowSeconds: 60, maxRequests: 3 } });
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot(config)],
      controllers: [ProbeController],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configureApp(app, config);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    redis?.disconnect();
    await env?.stop();
  });

  it('allows requests up to the limit, then returns 429 RATE_LIMITED', async () => {
    const server = app.getHttpServer();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await request(server).get('/api/v1/rate-limit-probe').expect(200);
    }
    const limited = await request(server).get('/api/v1/rate-limit-probe').expect(429);
    expect(limited.body).toMatchObject({ success: false, error: { code: 'RATE_LIMITED' } });
    expect(limited.headers['retry-after']).toEqual(expect.any(String));
  });

  it('does not throttle health checks', async () => {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await request(app.getHttpServer()).get('/api/v1/health/live').expect(200);
    }
  });

  it('stores counters in Redis with an expiry', async () => {
    const keys = await redis.keys('civiceye:throttle:*');
    expect(keys.length).toBeGreaterThan(0);
    const ttl = await redis.pttl(keys[0] as string);
    expect(ttl).toBeGreaterThan(0);
  });

  it('storage blocks after the limit and reports time remaining', async () => {
    const storage = new RedisThrottlerStorage(redis);
    const results = [];
    for (let hit = 0; hit < 3; hit += 1) {
      results.push(await storage.increment('direct-test', 10_000, 2, 5_000, 'unit'));
    }
    expect(results.map((r) => [r.totalHits, r.isBlocked])).toEqual([
      [1, false],
      [2, false],
      [3, true],
    ]);
    expect(results[2]?.timeToBlockExpire).toBeGreaterThan(0);
    expect(results[2]?.timeToBlockExpire).toBeLessThanOrEqual(5);
  });

  describe('behind proxies, as deployed', () => {
    const SECRET = 'p'.repeat(40);
    let proxied: NestExpressApplication;

    beforeAll(async () => {
      const config = env.config({
        trustProxy: true,
        clientIp: { header: 'cf-connecting-ip', proxySecret: SECRET },
        rateLimit: { windowSeconds: 60, maxRequests: 3 },
      });
      const moduleRef = await Test.createTestingModule({
        imports: [AppModule.forRoot(config)],
        controllers: [ProbeController],
      }).compile();
      proxied = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
      configureApp(proxied, config);
      await proxied.init();
    });

    beforeEach(async () => {
      const keys = await redis.keys('civiceye:throttle:*');
      if (keys.length > 0) await redis.del(...keys);
    });

    afterAll(async () => {
      await proxied?.close();
    });

    const probe = (headers: Record<string, string>) => {
      let call = request(proxied.getHttpServer()).get('/api/v1/rate-limit-probe');
      for (const [name, value] of Object.entries(headers)) call = call.set(name, value);
      return call;
    };

    it('a made-up X-Forwarded-For does not give a fresh limit', async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await probe({
          'cf-connecting-ip': '198.51.100.4',
          'x-forwarded-for': `203.0.113.${attempt}`,
        }).expect(200);
      }
      await probe({ 'cf-connecting-ip': '198.51.100.4', 'x-forwarded-for': '203.0.113.99' }).expect(
        429,
      );
      await probe({ 'cf-connecting-ip': '198.51.100.5' }).expect(200);
    });

    it('website visitors are counted one by one, but only with the shared secret', async () => {
      const viaWebsite = (visitor: string, proof: string) => ({
        'cf-connecting-ip': '76.76.21.1',
        [FORWARDED_CLIENT_IP_HEADER]: visitor,
        [PROXY_AUTH_HEADER]: proof,
      });
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await probe(viaWebsite('198.51.100.20', SECRET)).expect(200);
      }
      await probe(viaWebsite('198.51.100.20', SECRET)).expect(429);
      await probe(viaWebsite('198.51.100.21', SECRET)).expect(200);
      // A wrong secret falls back to the connecting address, whatever visitor it names.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await probe(viaWebsite(`198.51.100.${30 + attempt}`, 'guess')).expect(200);
      }
      await probe(viaWebsite('198.51.100.40', 'guess')).expect(429);
    });
  });
});
