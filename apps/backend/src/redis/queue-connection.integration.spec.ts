import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { RedisService } from './redis.service';

const redisUrl = process.env.TEST_REDIS_URL;
const describeRedis = redisUrl ? describe : describe.skip;

describeRedis('Redis blocking queue connection', () => {
  it('allows ordinary commands and enqueueing while waiting for work', async () => {
    const config = { get: (name: string) => name === 'REDIS_URL' ? redisUrl : undefined };
    const redis = new RedisService(config as ConfigService);
    const source = `test:queue:${randomUUID()}`;
    const destination = `${source}:processing`;
    await redis.onModuleInit();
    const take = redis.brPopLPush(source, destination, 6);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const enqueue = redis.lPush(source, 'task');
      await expect(Promise.race([
        enqueue,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('enqueue blocked by queue consumer')), 2000);
        }),
      ])).resolves.toBeGreaterThanOrEqual(1);
      await expect(take).resolves.toBe('task');
    } finally {
      if (timer) clearTimeout(timer);
      await take.catch(() => undefined);
      await redis.del(source);
      await redis.del(destination);
      await redis.onModuleDestroy();
    }
  }, 15000);
});
