import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export const MAX_CHAT_SESSIONS_PER_USER = 200;
export const MAX_ACTIVE_IMAGE_TASKS_PER_USER = 5;
export const MAX_IMAGE_PROJECTS_PER_USER = 100;
export const MAX_PENDING_PAYMENT_ORDERS_PER_USER = 5;

/** Serialize count-and-create across backend instances for the same account. */
export async function createWithinUserQuota<T>(
  prisma: PrismaService,
  userId: string,
  resource: 'chat-sessions' | 'image-tasks' | 'image-projects' | 'payment-orders',
  limit: number,
  count: (tx: Prisma.TransactionClient) => Promise<number>,
  create: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    const lockKey = `lumina:quota:${resource}:${userId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
    if (await count(tx) >= limit) {
      const messages = {
        'chat-sessions': `会话数量已达上限（${limit}），请先删除旧会话`,
        'image-tasks': `未完成的生图任务已达上限（${limit}），请稍后重试`,
        'image-projects': `生图项目已达上限（${limit}），请先删除旧项目`,
        'payment-orders': `待支付订单已达上限（${limit}），请完成支付或等待过期`,
      };
      throw new BadRequestException(messages[resource]);
    }
    return create(tx);
  }, { maxWait: 10000, timeout: 10000 });
}
