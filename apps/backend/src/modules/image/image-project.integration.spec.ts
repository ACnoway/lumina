import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { ObjectStorageService } from '../../object-storage/object-storage.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ImageProjectService } from './image-project.service';

const url = process.env.TEST_DATABASE_URL;
const describeDatabase = url ? describe : describe.skip;

describeDatabase('image project persistence in PostgreSQL', () => {
  const owner = randomUUID();
  const other = randomUUID();
  let db: PrismaClient;
  let service: ImageProjectService;

  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: url! } } });
    await db.user.createMany({ data: [{ id: owner }, { id: other }] });
    service = new ImageProjectService(db as unknown as PrismaService, {
      getPresignedUrl: async (key: string) => `https://storage.test/${key}`,
    } as unknown as ObjectStorageService);
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: [owner, other] } } });
    await db.$disconnect();
  });

  it('serializes concurrent layout writes, resolves individual results and preserves unfiled images on deletion', async () => {
    const project = await service.create(owner, 'Lake');
    const id = project.id;
    const input = { userId: owner, model: 'test', provider: 'mock', prompt: 'lake' };
    const legacy = await db.imageGeneration.create({
      data: { ...input, status: 'SUCCESS', imageKey: 'old' },
    });
    const batch = await db.imageGeneration.create({
      data: {
        ...input, projectId: id, status: 'SUCCESS', imageKey: 'new',
        images: { create: [
          { sequence: 0, status: 'FAILED' },
          { sequence: 1, status: 'SUCCESS', imageKey: 'new', width: 768, height: 1024 },
        ] },
      },
    });
    await expect(service.assign(other, legacy.id, id)).rejects.toMatchObject({ status: 404 });
    await service.assign(owner, legacy.id, id);
    expect(await service.list(other)).toEqual([]);
    expect((await service.list(owner))[0].taskCount).toBe(2);
    const { items } = await service.artworks(owner, id);
    expect(items).toHaveLength(2);
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskId: legacy.id, sequence: 0, src: 'https://storage.test/old' }),
      expect.objectContaining({ taskId: batch.id, sequence: 1, src: 'https://storage.test/new' }),
    ]));
    const initial = await service.getLayout(owner, id);
    expect(initial).toEqual({ revision: 0, nodes: [], viewport: null });
    const layout = {
      ...initial, nodes: [{ taskId: batch.id, sequence: 1, x: -74, y: 25, width: 225 }],
      viewport: { x: 20, y: 80, zoom: 1.3 },
    };
    const attempts = await Promise.allSettled([service.saveLayout(owner, id, layout), service.saveLayout(owner, id, layout)]);
    expect(attempts).toContainEqual({ status: 'fulfilled', value: { revision: 1 } });
    expect(attempts).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ status: 409 }) });
    expect(await service.getLayout(owner, id)).toEqual({ ...layout, revision: 1 });
    await service.remove(owner, id);
    expect(await db.imageGeneration.count({ where: { userId: owner, projectId: null } })).toBe(2);
    expect((await db.imageGeneration.findUniqueOrThrow({ where: { id: legacy.id } })).updatedAt).toEqual(legacy.updatedAt);
  });
});
