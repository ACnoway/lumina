import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { RedisService } from './redis.service';

const redisUrl = process.env.TEST_REDIS_URL;
const describeRedis = redisUrl ? describe : describe.skip;

describeRedis('verification code Redis atomicity', () => {
  let redis: RedisService;
  let key: string;

  beforeAll(async () => {
    const config = { get: (name: string) => name === 'REDIS_URL' ? redisUrl : undefined };
    redis = new RedisService(config as ConfigService);
    await redis.onModuleInit();
  });

  beforeEach(async () => {
    key = `test:verification:${randomUUID()}`;
    await redis.set(key, '123456', 300);
  });

  afterEach(async () => { await redis.del(key); });
  afterAll(async () => { await redis.onModuleDestroy(); });

  it('retains the original TTL after wrong attempts and resets the counter when reissued', async () => {
    await expect(redis.consumeVerificationCode(key, '000000')).resolves.toBe('mismatch');
    expect(await redis.get(key)).toBe('123456:1');
    expect(await redis.ttl(key)).toBeGreaterThan(0);
    expect(await redis.ttl(key)).toBeLessThanOrEqual(300);
    await redis.set(key, '654321', 300);
    await expect(redis.consumeVerificationCode(key, '000000')).resolves.toBe('mismatch');
    expect(await redis.get(key)).toBe('654321:1');
    await expect(redis.consumeVerificationCode(key, '654321')).resolves.toBe('matched');
  });

  it('counts concurrent failures atomically and blocks the code after five', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => redis.consumeVerificationCode(key, '000000')));
    expect(results.filter((result) => result === 'mismatch')).toHaveLength(5);
    expect(results.filter((result) => result === 'missing')).toHaveLength(5);
    await expect(redis.consumeVerificationCode(key, '123456')).resolves.toBe('missing');
  });

  it('allows only one concurrent successful consumption', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => redis.consumeVerificationCode(key, '123456')));
    expect(results.filter((result) => result === 'matched')).toHaveLength(1);
    expect(results.filter((result) => result === 'missing')).toHaveLength(9);
  });
});
