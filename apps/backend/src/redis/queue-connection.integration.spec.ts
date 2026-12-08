import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { RedisService } from './redis.service';
import { ImageQueueService } from '../modules/image/image-queue.service';

const redisUrl = process.env.TEST_REDIS_URL;
const describeRedis = redisUrl ? describe : describe.skip;

describeRedis('Redis blocking queue connection', () => {
  it('deduplicates recovery enqueue and clears abandoned processing entries across concurrent workers', async () => {
    const config = { get: (name: string) => name === 'REDIS_URL' ? redisUrl : undefined };
    const redis = new RedisService(config as ConfigService);
    const suffix = `:test:${randomUUID()}`;
    await redis.onModuleInit();
    const client = redis.getClient();
    const scopedRedis = { getClient: () => ({
      eval: (script: string, options: { keys: string[]; arguments: string[] }) => client.eval(script, {
        keys: options.keys.map((key) => key + suffix), arguments: options.arguments,
      }),
    }) } as unknown as RedisService;
    const queue = new ImageQueueService(scopedRedis);
    const pending = `lumina:image:queue:pending${suffix}`;
    const processing = `lumina:image:queue:processing${suffix}`;
    try {
      await client.lPush(processing, ['task-1', 'task-1']);
      await Promise.all(Array.from({ length: 10 }, () => queue.ensureEnqueued('task-1')));
      expect(await client.lRange(pending, 0, -1)).toEqual(['task-1']);
      expect(await client.lLen(processing)).toBe(0);
      await client.lPush(processing, ['a', 'b', 'c']);
      expect(await queue.processingBatch(2)).toEqual(['a', 'b']);
      expect(await queue.processingBatch(2)).toEqual(['c', 'a']);
      expect(await client.lLen(processing)).toBe(3);
    } finally {
      await client.del([pending, processing]);
      await redis.onModuleDestroy();
    }
  });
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
