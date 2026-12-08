import 'reflect-metadata';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { WalletService } from '../wallet/wallet.service';
import { ImageService } from './image.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

// Wallet locking and reservations are isolated in memory; all task fencing,
// wallet balance, ledger and image writes below use the real PostgreSQL database.
class ReservationStore {
  private values = new Map<string, string>();
  private indexes = new Map<string, Map<string, string>>();
  private locks = new Map<string, string>();
  async get(key: string) { return this.values.get(key) ?? null; }
  async setNX(key: string, value: string) {
    if (this.locks.has(key)) return false;
    this.locks.set(key, value);
    return true;
  }
  async releaseLock(key: string, value: string) {
    if (this.locks.get(key) !== value) return false;
    this.locks.delete(key);
    return true;
  }
  async hGetAll(key: string) { return Object.fromEntries(this.indexes.get(key) ?? []); }
  async setPreDeduct(key: string, index: string, field: string, value: string) {
    this.values.set(key, value);
    const fields = this.indexes.get(index) ?? new Map<string, string>();
    fields.set(field, value);
    this.indexes.set(index, fields);
  }
  async removePreDeduct(key: string, index: string, field: string) {
    this.values.delete(key);
    this.indexes.get(index)?.delete(field);
  }
}

describeDatabase('image worker leases with PostgreSQL', () => {
  let first: PrismaClient;
  let second: PrismaClient;
  let userId: string;
  let taskId: string;
  let imageId: string;
  let service: ImageService;
  let queue: { enqueue: jest.Mock; ensureEnqueued: jest.Mock; acknowledge: jest.Mock };

  beforeAll(async () => {
    first = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    second = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    await Promise.all([first.$connect(), second.$connect()]);
  });

  beforeEach(async () => {
    const user = await first.user.create({ data: { wallet: { create: { balance: 10 } } } });
    userId = user.id;
    const task = await first.imageGeneration.create({
      data: {
        userId, prompt: 'test image', model: 'test-model', provider: '',
        parameters: { imageCount: 1, perImagePrice: 2 },
        images: { create: [{ sequence: 0 }] },
      },
      include: { images: true },
    });
    taskId = task.id;
    imageId = task.images[0].id;
    queue = { enqueue: jest.fn(), ensureEnqueued: jest.fn(), acknowledge: jest.fn() };
    service = new ImageService(
      first as unknown as PrismaService, {} as never, {} as never, {} as never,
      {} as never, queue as never, {} as never, {} as never,
    );
  });

  afterEach(async () => { await first.user.delete({ where: { id: userId } }); });
  afterAll(async () => { await Promise.all([first.$disconnect(), second.$disconnect()]); });

  it('allows only one of two concurrent workers to claim the same task', async () => {
    const other = new ImageService(
      second as unknown as PrismaService, {} as never, {} as never, {} as never,
      {} as never, queue as never, {} as never, {} as never,
    );
    let finish!: () => void;
    const blocked = new Promise<void>((resolve) => { finish = resolve; });
    const one = jest.spyOn(service as any, 'processImageTask').mockImplementation(() => blocked);
    const two = jest.spyOn(other as any, 'processImageTask').mockImplementation(() => blocked);
    const requests = [service.processQueuedTask(taskId), other.processQueuedTask(taskId)];
    try {
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 5000;
        const poll = () => {
          if (one.mock.calls.length + two.mock.calls.length === 1) return resolve();
          if (Date.now() > deadline) return reject(new Error('worker did not claim task'));
          setTimeout(poll, 10);
        };
        poll();
      });
      // Allow the competing database UPDATE to finish while the winner is held.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(one.mock.calls.length + two.mock.calls.length).toBe(1);
      expect((await first.imageGeneration.findUniqueOrThrow({ where: { id: taskId } })).leaseToken).toBeTruthy();
    } finally {
      finish();
      await Promise.all(requests);
    }
  });

  it('rejects old lease writes and settlement after ownership changes', async () => {
    await first.imageGeneration.update({ where: { id: taskId }, data: { status: 'PROCESSING', leaseToken: 'new-owner' } });
    await expect((service as any).renewLease(taskId, 'old-owner')).rejects.toThrow('租约已失效');
    await expect((service as any).updateImageWithLease(taskId, imageId, 'old-owner', { status: 'SUCCESS' })).rejects.toThrow('租约已失效');

    const redis = new ReservationStore();
    const wallet = new WalletService(first as unknown as PrismaService, redis as unknown as RedisService, {} as never);
    const key = `image:${taskId}:0`;
    await wallet.preDeduct(userId, 2, key);
    const saveImage = async (tx: Prisma.TransactionClient) => {
      await tx.imageGenerationImage.update({ where: { id: imageId }, data: { status: 'SUCCESS' } });
    };
    const oldGuard = (tx: Prisma.TransactionClient) => (service as any).fenceLease(tx, taskId, 'old-owner');
    await expect(wallet.settle(userId, 2, key, 'image', {}, oldGuard, saveImage)).rejects.toThrow('租约已失效');
    expect(Number((await first.wallet.findUniqueOrThrow({ where: { userId } })).balance)).toBe(10);
    expect(await first.walletTransaction.findUnique({ where: { idempotencyKey: key } })).toBeNull();
    expect((await first.imageGenerationImage.findUniqueOrThrow({ where: { id: imageId } })).status).toBe('PENDING');
    const newGuard = (tx: Prisma.TransactionClient) => (service as any).fenceLease(tx, taskId, 'new-owner');
    await expect(wallet.settle(userId, 2, key, 'image', {}, newGuard, async () => {
      throw new Error('image write failed');
    })).rejects.toThrow('image write failed');
    expect(Number((await first.wallet.findUniqueOrThrow({ where: { userId } })).balance)).toBe(10);
    expect(await first.walletTransaction.findUnique({ where: { idempotencyKey: key } })).toBeNull();
    await wallet.settle(userId, 2, key, 'image', {}, newGuard, saveImage);
    expect(Number((await first.wallet.findUniqueOrThrow({ where: { userId } })).balance)).toBe(8);
    expect((await first.imageGenerationImage.findUniqueOrThrow({ where: { id: imageId } })).status).toBe('SUCCESS');
    expect(await first.walletTransaction.findUnique({ where: { idempotencyKey: key } })).not.toBeNull();
  });

  it('does not recover a task renewed after the stale scan', async () => {
    const staleBefore = new Date(Date.now() - 15 * 60 * 1000);
    await first.imageGeneration.update({
      where: { id: taskId },
      data: { status: 'PROCESSING', leaseToken: 'healthy', updatedAt: new Date(Date.now() - 16 * 60 * 1000) },
    });
    await (service as any).renewLease(taskId, 'healthy');
    await (service as any).retryOrFail(taskId, {}, 'stale', staleBefore);
    const task = await second.imageGeneration.findUniqueOrThrow({ where: { id: taskId } });
    expect(task.status).toBe('PROCESSING');
    expect(task.leaseToken).toBe('healthy');
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(queue.ensureEnqueued).not.toHaveBeenCalled();
  });
});
