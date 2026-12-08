import 'reflect-metadata';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { ImageService } from './image.service';
import { PrismaService } from '../../prisma/prisma.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase('image request idempotency with PostgreSQL', () => {
  let prisma: PrismaClient;
  let userId: string;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl! } } });
    await prisma.$connect();
    const user = await prisma.user.create({ data: { email: `${randomUUID()}@test.invalid` } });
    userId = user.id;
  });

  afterAll(async () => {
    if (userId) await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it('commits one task and enqueues once under concurrent requests', async () => {
    const wallet = { assertAvailableBalance: jest.fn() };
    const providers = { getPlatformModelByName: jest.fn().mockResolvedValue({
      name: 'test-image', displayName: 'Test', type: 'IMAGE', isActive: true, pricing: { perImage: 1 },
    }) };
    const queue = { enqueue: jest.fn() };
    const service = new ImageService(prisma as unknown as PrismaService, wallet as any, providers as any,
      {} as any, {} as any, queue as any, {} as any, {} as any);
    const key = `img_${randomUUID()}`;
    const input = { prompt: 'concurrent', model: 'test-image' };
    const results = await Promise.all(Array.from({ length: 8 }, () =>
      service.createImageTask(userId, input, undefined, key)));
    expect(new Set(results.map((task) => task.id)).size).toBe(1);
    expect(await prisma.imageGeneration.count({ where: { userId, requestKey: key } })).toBe(1);
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
    await expect(service.createImageTask(userId, { ...input, prompt: 'different' }, undefined, key))
      .rejects.toMatchObject({ status: 409 });
  }, 30000);
});
