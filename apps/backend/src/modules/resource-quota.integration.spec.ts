import { Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { createWithinUserQuota } from './resource-quota';

const databaseUrl = process.env.TEST_QUOTA_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase('concurrent resource quotas', () => {
  let prisma: PrismaClient;
  const userId = `quota-test-${randomUUID()}`;
  const channelId = `quota-channel-${randomUUID()}`;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    await prisma.user.create({ data: { id: userId } });
    await prisma.paymentChannel.create({ data: {
      id: channelId, name: channelId, type: 'EPAY', configEncrypted: 'test',
      configs: { create: { version: 1, configEncrypted: 'test' } },
    } });
  });
  afterAll(async () => {
    await prisma.chatSession.deleteMany({ where: { userId } });
    await prisma.imageGeneration.deleteMany({ where: { userId } });
    await prisma.paymentOrder.deleteMany({ where: { userId } });
    await prisma.paymentChannel.deleteMany({ where: { id: channelId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it('limits concurrently created chat sessions', async () => {
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => createWithinUserQuota(
      prisma as unknown as PrismaService, userId, 'chat-sessions', 3,
      (tx) => tx.chatSession.count({ where: { userId } }),
      (tx) => tx.chatSession.create({ data: { userId } }),
    )));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(3);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason.message).toContain('会话数量已达上限');
    }
    expect(await prisma.chatSession.count({ where: { userId } })).toBe(3);
  }, 30000);

  it('limits concurrent pending and processing image tasks', async () => {
    const where = { userId, status: { in: ['PENDING', 'PROCESSING'] as ('PENDING' | 'PROCESSING')[] } };
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => createWithinUserQuota(
      prisma as unknown as PrismaService, userId, 'image-tasks', 3,
      (tx) => tx.imageGeneration.count({ where }),
      (tx) => tx.imageGeneration.create({ data: { userId, prompt: 'test', model: 'test', provider: '' } }),
    )));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(3);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason.message).toContain('未完成的生图任务已达上限');
    }
    expect(await prisma.imageGeneration.count({ where })).toBe(3);
  }, 30000);

  it('limits concurrent unpaid orders without counting expired or claimed orders', async () => {
    const orderData = () => ({
      orderNo: randomUUID(), userId, channelId, channelConfigVersion: 1,
      channelType: 'EPAY' as const, paymentMethod: 'ALIPAY' as const, scene: 'WEB' as const,
      amount: 1, photonAmount: 1, photonPerCny: 1, subject: 'test',
    });
    await prisma.paymentOrder.create({ data: { ...orderData(), expireAt: new Date(Date.now() - 1000) } });
    await prisma.paymentOrder.create({ data: { ...orderData(), paidAt: new Date(), expireAt: new Date(Date.now() + 60000) } });
    const count = (tx: Prisma.TransactionClient) => tx.paymentOrder.count({
      where: {
        userId, status: { in: ['CREATED', 'PENDING'] }, paidAt: null,
        OR: [{ expireAt: null }, { expireAt: { gt: new Date() } }],
      },
    });
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => createWithinUserQuota(
      prisma as unknown as PrismaService, userId, 'payment-orders', 3,
      count,
      (tx) => tx.paymentOrder.create({ data: { ...orderData(), expireAt: new Date(Date.now() + 60000) } }),
    )));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(3);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason.message).toContain('待支付订单已达上限');
    }
    expect(await count(prisma)).toBe(3);
  }, 30000);
});
