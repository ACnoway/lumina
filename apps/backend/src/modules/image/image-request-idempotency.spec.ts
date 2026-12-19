import 'reflect-metadata';
import { createHash } from 'crypto';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ImageService } from './image.service';

const input = { prompt: 'a blue house', model: 'image-model', imageCount: 1 };
const model = { name: 'image-model', displayName: 'Image', type: 'IMAGE', isActive: true,
  pricing: { perImage: 1 }, supportsReferenceImage: true };
const key = 'img_0123456789abcdef0123456789abcdef';
const image = (tail: string) => {
  const buffer = Buffer.from(`89504e470d0a1a0a${tail}`, 'hex');
  return { buffer, size: buffer.length, mimetype: 'image/png', originalname: 'ref.png' };
};

function fixture() {
  const records = new Map<string, any>();
  let count = 0;
  const imageGeneration = {
    findUnique: jest.fn(async ({ where }: any) => {
      if (where.id) return records.get(where.id) || null;
      return [...records.values()].find((record) => record.userId === where.userId_requestKey.userId &&
        record.requestKey === where.userId_requestKey.requestKey) || null;
    }),
    count: jest.fn(async ({ where }: any) => [...records.values()].filter((record) =>
      record.userId === where.userId && ['PENDING', 'PROCESSING'].includes(record.status)).length),
    create: jest.fn(async ({ data }: any) => {
      if (data.requestKey && [...records.values()].some((record) =>
        record.userId === data.userId && record.requestKey === data.requestKey)) {
        throw new Error('unique constraint');
      }
      const record = { ...data, id: `task-${++count}`, images: [], imageUrl: null, imageKey: null };
      records.set(record.id, record);
      return record;
    }),
  };
  const prisma: any = {
    imageGeneration,
    imageProject: { findUnique: jest.fn().mockResolvedValue({ revision: 0 }) },
    platformModel: { findMany: jest.fn().mockResolvedValue([model]) },
    $executeRaw: jest.fn(),
    $transaction: jest.fn(async (callback) => callback(prisma)),
  };
  const wallet = { assertAvailableBalance: jest.fn() };
  const providers = { getPlatformModelByName: jest.fn().mockResolvedValue(model) };
  const storage = { upload: jest.fn(), delete: jest.fn(), getPresignedUrl: jest.fn().mockResolvedValue('url') };
  const queue = { enqueue: jest.fn() };
  const service = new ImageService(prisma, wallet as any, providers as any, {} as any,
    storage as any, queue as any, {} as any, {} as any);
  return { service, prisma, wallet, providers, storage, queue, records };
}

describe('image creation idempotency', () => {
  it('preserves the original hash for unfiled requests and scopes new requests to the project', async () => {
    const { service, records, prisma, queue } = fixture();
    const oldHash = createHash('sha256').update(JSON.stringify({
      prompt: input.prompt, originalPrompt: null, negativePrompt: null, model: input.model,
      aspectRatio: '1:1', imageCount: 1, referenceMimeType: null, referenceHash: null,
    })).digest('hex');
    records.set('old', { id: 'old', userId: 'user-1', requestKey: key, requestHash: oldHash });
    await expect(service.createImageTask('user-1', input, undefined, key))
      .resolves.toMatchObject({ id: 'old', projectId: null });
    const projectInput = { ...input, projectId: 'p1' };
    await expect(service.createImageTask('user-1', projectInput, undefined, key))
      .rejects.toBeInstanceOf(ConflictException);
    const created = await service.createImageTask('user-1', projectInput, image('00'), `${key}_p`);
    expect(created.projectId).toBe('p1');
    expect(prisma.imageProject.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'p1', userId: 'user-1' },
    }));
    await expect(service.createImageTask('user-1', { ...input, projectId: 'p2' }, image('00'), `${key}_p`))
      .rejects.toBeInstanceOf(ConflictException);
    // Deleting the project detaches the task but must not let a retry spend money twice.
    records.get(created.id).projectId = null;
    prisma.imageProject.findUnique.mockResolvedValue(null);
    await expect(service.createImageTask('user-1', projectInput, image('00'), `${key}_p`))
      .resolves.toMatchObject({ id: created.id, projectId: null });
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
  });

  it('rejects inaccessible projects before uploading or charging', async () => {
    const { service, prisma, wallet, storage } = fixture();
    prisma.imageProject.findUnique.mockResolvedValue(null);
    await expect(service.createImageTask('user-1', { ...input, projectId: 'other' }, image('00')))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(storage.upload).not.toHaveBeenCalled();
    expect(wallet.assertAvailableBalance).not.toHaveBeenCalled();
  });

  it('paginates all, unfiled and project histories using the same user filter for rows and count', async () => {
    const { service, prisma } = fixture();
    prisma.imageGeneration.findMany = jest.fn().mockResolvedValue([]);
    for (const projectId of [undefined, 'unfiled', 'p1']) {
      await service.getHistory('user-1', 2, 10, projectId);
      const where = { userId: 'user-1', ...(projectId ? { projectId: projectId === 'unfiled' ? null : projectId } : {}) };
      expect(prisma.imageGeneration.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 10, take: 10,
      }));
      expect(prisma.imageGeneration.count).toHaveBeenLastCalledWith({ where });
    }
  });

  it('replays an existing task before model, balance, or quota checks', async () => {
    const { service, wallet, providers, prisma, queue } = fixture();
    const first = await service.createImageTask('user-1', input, undefined, key);
    providers.getPlatformModelByName.mockRejectedValue(new Error('model unavailable'));
    wallet.assertAvailableBalance.mockRejectedValue(new Error('insufficient funds'));
    const replay = await service.createImageTask('user-1', input, undefined, key);
    expect(replay.id).toBe(first.id);
    expect(providers.getPlatformModelByName).toHaveBeenCalledTimes(1);
    expect(wallet.assertAvailableBalance).toHaveBeenCalledTimes(1);
    expect(prisma.imageGeneration.count).toHaveBeenCalledTimes(2);
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
    expect(replay).not.toHaveProperty('requestKey');
    expect(replay).not.toHaveProperty('requestHash');
  });

  it('returns the same task for concurrent requests, cleaning up a losing reference upload', async () => {
    const { service, queue, storage, records } = fixture();
    const results = await Promise.all([
      service.createImageTask('user-1', input, image('00'), key),
      service.createImageTask('user-1', input, image('00'), key),
    ]);
    expect(results[0].id).toBe(results[1].id);
    expect(records.size).toBe(1);
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
    expect(storage.upload).toHaveBeenCalledTimes(2);
    expect(storage.delete).toHaveBeenCalledTimes(1);
  });

  it('rejects different parameters or reference bytes for the same key', async () => {
    const { service, queue } = fixture();
    await service.createImageTask('user-1', input, image('00'), key);
    await expect(service.createImageTask('user-1', { ...input, prompt: 'different' }, image('00'), key))
      .rejects.toBeInstanceOf(ConflictException);
    await expect(service.createImageTask('user-1', input, image('01'), key))
      .rejects.toBeInstanceOf(ConflictException);
    expect(queue.enqueue).toHaveBeenCalledTimes(1);
  });

  it('isolates request keys by user and supports recovery lookup', async () => {
    const { service } = fixture();
    const a = await service.createImageTask('user-1', input, undefined, key);
    const b = await service.createImageTask('user-2', input, undefined, key);
    expect(a.id).not.toBe(b.id);
    expect((await service.getImageRequest('user-1', key)).id).toBe(a.id);
    await expect(service.getImageRequest('user-3', key)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects malformed keys and retains compatibility for requests without a key', async () => {
    const { service, records } = fixture();
    await expect(service.createImageTask('user-1', input, undefined, 'bad'))
      .rejects.toBeInstanceOf(BadRequestException);
    await service.createImageTask('user-1', input);
    await service.createImageTask('user-1', input);
    expect(records.size).toBe(2);
  });
});
