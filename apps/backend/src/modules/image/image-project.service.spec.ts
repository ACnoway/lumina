import 'reflect-metadata';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ObjectStorageService } from '../../object-storage/object-storage.service';
import { PrismaService } from '../../prisma/prisma.service';
import { MAX_IMAGE_PROJECTS_PER_USER } from '../resource-quota';
import { ImageProjectLayoutDto, ImageProjectNameDto } from './dto/image-project.dto';
import { ImageProjectService } from './image-project.service';

const node = { taskId: 'task', sequence: 1, x: 1_000_000, y: -1_000_000, width: 64 };
const layout = { revision: 0, nodes: [node], viewport: { x: 0, y: 0, zoom: 0.1 } };

function fixture() {
  const project = { id: 'p', name: 'test', revision: 0, _count: { tasks: 0 } };
  const imageProject = {
    count: jest.fn().mockResolvedValue(0),
    create: jest.fn().mockResolvedValue(project),
    findUnique: jest.fn().mockResolvedValue({ revision: 0, layout }),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  const imageGeneration = {
    findUnique: jest.fn().mockResolvedValue({ id: 'task' }),
    findMany: jest.fn().mockResolvedValue([
      {
        id: 'task',
        status: 'SUCCESS',
        imageKey: 'first',
        images: [
          { sequence: 0, status: 'FAILED' },
          { sequence: 1, status: 'SUCCESS', imageKey: 'first' },
        ],
      },
    ]),
  };
  const prisma = {
    imageProject,
    imageGeneration,
    $transaction: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'p' }]),
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  prisma.$transaction.mockImplementation((fn) => fn(prisma));
  const storage = { getPresignedUrl: jest.fn().mockResolvedValue('signed') };
  const service = new ImageProjectService(
    prisma as unknown as PrismaService,
    storage as unknown as ObjectStorageService,
  );
  return { prisma, imageProject, imageGeneration, storage, service };
}

describe('Image projects', () => {
  it('trims names and enforces the per-account project quota in a transaction', async () => {
    const { service, imageProject } = fixture();
    const dto = plainToInstance(ImageProjectNameDto, { name: '  test  ' });
    expect(dto.name).toBe('test');
    expect(validateSync(plainToInstance(ImageProjectNameDto, { name: '   ' }))).not.toHaveLength(0);
    await expect(service.create('u', dto.name)).resolves.toEqual({
      id: 'p',
      name: 'test',
      revision: 0,
      taskCount: 0,
    });
    imageProject.count.mockResolvedValue(MAX_IMAGE_PROJECTS_PER_USER);
    await expect(service.create('u', 'another')).rejects.toBeInstanceOf(BadRequestException);
    expect(imageProject.create).toHaveBeenCalledTimes(1);
  });

  it('scopes delete, layout and artwork reads to the owner', async () => {
    const { imageProject, prisma, service } = fixture();
    imageProject.findUnique.mockResolvedValue(null);
    imageProject.deleteMany.mockResolvedValue({ count: 0 });
    await expect(service.remove('other', 'p')).rejects.toBeInstanceOf(NotFoundException);
    expect(imageProject.deleteMany).toHaveBeenCalledWith({ where: { id: 'p', userId: 'other' } });
    await expect(service.getLayout('other', 'p')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.artworks('other', 'p')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(imageProject.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'p', userId: 'other' } }),
    );
  });

  it('checks layout shape, finite bounds and the maximum node count', () => {
    const errors = (data: unknown) =>
      validateSync(plainToInstance(ImageProjectLayoutDto, data), {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
    expect(errors(layout)).toHaveLength(0);
    expect(errors({ ...layout, viewport: null })).toHaveLength(0);
    for (const bad of [
      { nodes: Array(501).fill(node) },
      { nodes: [[node]] },
      { viewport: undefined },
      { revision: -1 },
      { viewport: { ...layout.viewport, zoom: 4.1 } },
      { viewport: { ...layout.viewport, zoom: 0 } },
      ...[{ x: Infinity }, { y: -1_000_001 }, { width: 63 }, { width: 2049 }, { src: 'url' }].map(
        (delta) => ({ nodes: [{ ...node, ...delta }] }),
      ),
    ])
      expect(errors({ ...layout, ...bad })).not.toHaveLength(0);
  });

  it('rejects missing, failed, and duplicate images and uses compare-and-swap for concurrent saves', async () => {
    const { imageGeneration, imageProject, service } = fixture();
    for (const nodes of [
      [{ ...node, taskId: 'other' }],
      [{ ...node, sequence: 0 }],
      [node, node],
    ]) {
      await expect(service.saveLayout('u', 'p', { ...layout, nodes })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
    expect(imageProject.updateMany).not.toHaveBeenCalled();
    await expect(service.saveLayout('u', 'p', layout)).resolves.toEqual({ revision: 1 });
    expect(imageGeneration.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { userId: 'u', projectId: 'p', id: { in: ['task'] } },
      }),
    );
    expect(imageProject.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u', id: 'p', revision: 0 },
      data: { revision: { increment: 1 }, layout: { nodes: [node], viewport: layout.viewport } },
    });
    imageProject.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.saveLayout('u', 'p', layout)).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects competing assignments and never updates a task for an inaccessible project', async () => {
    const { prisma, service } = fixture();
    prisma.$queryRaw.mockResolvedValueOnce([]);
    await expect(service.assign('u', 'task', 'p')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    await expect(service.assign('u', 'task', 'p')).resolves.toEqual({ ok: true });
    expect(prisma.$executeRaw.mock.calls[0][0].join('?')).toContain('"projectId" IS NULL');
    prisma.$executeRaw.mockResolvedValue(0);
    await expect(service.assign('u', 'task', 'p')).rejects.toBeInstanceOf(ConflictException);
  });

  it('truncates before signing, hides storage keys and retains legacy URLs', async () => {
    const { prisma, service, storage } = fixture();
    const row = {
      sequence: 0,
      width: null,
      height: null,
      prompt: 'a',
      imageKey: 'key',
      imageUrl: 'old',
    };
    prisma.$queryRaw.mockResolvedValue(
      Array.from({ length: 501 }, (_, i) => ({
        ...row,
        taskId: String(i),
        imageKey: i ? row.imageKey : null,
      })),
    );
    const result = await service.artworks('u', 'p');
    expect(result.truncated).toBe(true);
    expect(result.items).toHaveLength(500);
    expect(result.items[0].src).toBe('old');
    expect(result.items[1]).toEqual({
      taskId: '1',
      sequence: 0,
      width: null,
      height: null,
      prompt: 'a',
      src: 'signed',
    });
    expect(storage.getPresignedUrl).toHaveBeenCalledTimes(499);
  });
});
