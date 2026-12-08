import { Injectable } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';

export const IMAGE_QUEUE_PENDING_KEY = 'lumina:image:queue:pending';
export const IMAGE_QUEUE_PROCESSING_KEY = 'lumina:image:queue:processing';

@Injectable()
export class ImageQueueService {
  constructor(private readonly redisService: RedisService) {}

  async enqueue(taskId: string): Promise<void> {
    await this.redisService.lPush(IMAGE_QUEUE_PENDING_KEY, taskId);
  }

  /** Recovery may run on multiple workers; avoid adding duplicate pending entries. */
  async ensureEnqueued(taskId: string): Promise<void> {
    await this.redisService.getClient().eval(
      `redis.call('LREM', KEYS[2], 0, ARGV[1])
       if not redis.call('LPOS', KEYS[1], ARGV[1]) then return redis.call('LPUSH', KEYS[1], ARGV[1]) end return 0`,
      { keys: [IMAGE_QUEUE_PENDING_KEY, IMAGE_QUEUE_PROCESSING_KEY], arguments: [taskId] },
    );
  }

  /** Rotate a bounded batch to avoid starving older entries as the list changes. */
  async processingBatch(limit: number): Promise<string[]> {
    return this.redisService.getClient().eval(
      `local n = math.min(redis.call('LLEN', KEYS[1]), tonumber(ARGV[1]))
       local items = {}
       for i = 1, n do items[i] = redis.call('RPOPLPUSH', KEYS[1], KEYS[1]) end
       return items`,
      { keys: [IMAGE_QUEUE_PROCESSING_KEY], arguments: [String(limit)] },
    ) as Promise<string[]>;
  }

  /**
   * 原子地领取一个任务。领取后的 taskId 留在 processing 列表，直至 ack，
   * 因此 worker 意外退出时仍可由数据库状态恢复。
   */
  async take(timeoutSeconds: number): Promise<string | null> {
    return this.redisService.brPopLPush(
      IMAGE_QUEUE_PENDING_KEY,
      IMAGE_QUEUE_PROCESSING_KEY,
      timeoutSeconds,
    );
  }

  async acknowledge(taskId: string): Promise<void> {
    await this.redisService.lRemAll(IMAGE_QUEUE_PROCESSING_KEY, taskId);
  }
}
