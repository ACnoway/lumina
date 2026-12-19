import 'reflect-metadata';
import { PrismaService } from '../../prisma/prisma.service';
import { WalletService } from '../wallet/wallet.service';
import { ProvidersService } from '../providers/providers.service';
import { AdapterFactory } from '../chat/adapters/adapter-factory';
import { ObjectStorageService } from '../../object-storage/object-storage.service';
import { ImageQueueService } from './image-queue.service';
import { ImageService } from './image.service';
import { SettingsService } from '../settings/settings.service';
import axios from 'axios';
import { createServer } from 'http';
import { AddressInfo } from 'net';
import { ConfigService } from '@nestjs/config';
import { Agent } from 'https';
import * as imageDownload from './safe-image-download';

const imageModel = {
  id: 'model-1',
  name: 'image-model',
  displayName: '图片模型',
  type: 'IMAGE',
  isActive: true,
  pricing: { perImage: 0.5 },
};

const referenceBuffer = Buffer.from('89504e470d0a1a0a', 'hex');
const referenceImage = {
  buffer: referenceBuffer, size: referenceBuffer.length, mimetype: 'image/png', originalname: 'ref.png',
};

const promptOptimizerModel = {
  id: 'model-chat-1',
  name: 'chat-model',
  displayName: '聊天模型',
  type: 'CHAT',
  isActive: true,
  pricing: { input: 10, output: 20 },
};

const queuedTask = {
  id: 'task-1',
  userId: 'user-1',
  projectId: null,
  prompt: 'a blue house',
  originalPrompt: null,
  negativePrompt: null,
  model: 'image-model',
  provider: '',
  status: 'PENDING',
  imageUrl: null,
  imageKey: null,
  parameters: {
    aspectRatio: '1:1',
    perImagePrice: 0.5,
    imageCount: 1,
    retryCount: 0,
  },
  images: [],
};

function createService() {
  const imageRecords = [
    {
      id: 'image-1',
      generationId: 'task-1',
      sequence: 0,
      status: 'PENDING',
      retryCount: 0,
      width: null,
      height: null,
      imageUrl: null,
      imageKey: null,
      cost: null,
      errorMessage: null,
    },
  ];
  const imageGenerationImage = {
    findMany: jest.fn().mockImplementation(async () => imageRecords),
    createMany: jest.fn().mockImplementation(async ({ data }) => {
      for (const item of data) {
        imageRecords.push({
          id: `image-${imageRecords.length + 1}`,
          generationId: item.generationId,
          sequence: item.sequence,
          status: 'PENDING',
          retryCount: 0,
          width: null,
          height: null,
          imageUrl: null,
          imageKey: null,
          cost: null,
          errorMessage: null,
        });
      }
    }),
    updateMany: jest.fn().mockImplementation(async ({ where, data }) => {
      const matches = imageRecords.filter((record) => {
        if (where.id && record.id !== where.id) return false;
        if (where.generationId && record.generationId !== where.generationId) return false;
        if (where.status?.in && !where.status.in.includes(record.status)) return false;
        return true;
      });
      matches.forEach((record) => Object.assign(record, data));
      return { count: matches.length };
    }),
    update: jest.fn().mockImplementation(async ({ where, data }) => {
      const record = imageRecords.find((item) => item.id === where.id);
      if (record) Object.assign(record, data);
      return record;
    }),
  };
  const prisma = {
    platformModel: {
      findMany: jest.fn().mockResolvedValue([imageModel]),
    },
    imageGeneration: {
      create: jest.fn().mockResolvedValue(queuedTask),
      findUnique: jest.fn().mockResolvedValue(queuedTask),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    imageGenerationImage,
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (callback) => callback(prisma));
  const wallet = {
    assertAvailableBalance: jest.fn().mockResolvedValue(undefined),
    preDeduct: jest.fn(),
    refund: jest.fn(),
    settle: jest.fn(),
  };
  const providers = {
    getPlatformModelByName: jest.fn().mockResolvedValue(imageModel),
    resolveUpstream: jest.fn(),
  };
  const adapter = { chat: jest.fn() };
  const adapterFactory = {
    createAdapter: jest.fn().mockReturnValue(adapter),
  };
  const settings = {
    getPromptOptimizerModel: jest.fn().mockResolvedValue(null),
  };
  const minio = {
    upload: jest.fn(),
    download: jest.fn().mockResolvedValue(referenceBuffer),
    delete: jest.fn().mockResolvedValue(undefined),
    getPresignedUrl: jest.fn().mockResolvedValue('https://minio.test/image.png'),
  };
  const queue = {
    enqueue: jest.fn().mockResolvedValue(undefined),
    ensureEnqueued: jest.fn().mockResolvedValue(undefined),
    processingBatch: jest.fn().mockResolvedValue([]),
    take: jest.fn(),
    acknowledge: jest.fn(),
  };

  const service = new ImageService(
    prisma as unknown as PrismaService,
    wallet as unknown as WalletService,
    providers as unknown as ProvidersService,
    adapterFactory as unknown as AdapterFactory,
    minio as unknown as ObjectStorageService,
    queue as unknown as ImageQueueService,
    settings as unknown as SettingsService,
    { get: jest.fn().mockReturnValue('example.test') } as unknown as ConfigService,
  );

  return { service, prisma, wallet, providers, minio, queue, adapter, settings, imageRecords };
}

describe('ImageService result references', () => {
  it('only reads the requested successful result, with a bounded download and detected type', async () => {
    const { service, prisma, minio } = createService();
    prisma.imageGeneration.findUnique.mockResolvedValue({
      ...queuedTask, status: 'SUCCESS', imageKey: 'first.png',
      images: [
        { sequence: 0, status: 'FAILED', imageKey: 'failed.png' },
        { sequence: 1, status: 'SUCCESS', imageKey: 'first.png' },
        { sequence: 2, status: 'SUCCESS', imageKey: 'second.png' },
      ],
    });
    await expect(service.getResultReference('other', 'task-1', 2)).rejects.toThrow('作品不存在');
    for (const sequence of [0, 3, -1]) {
      await expect(service.getResultReference('user-1', 'task-1', sequence)).rejects.toThrow('不可用');
    }
    expect(minio.download).not.toHaveBeenCalled();
    minio.download.mockResolvedValue(Buffer.from('ffd8ff', 'hex'));
    expect((await service.getResultReference('user-1', 'task-1', 2)).type).toBe('image/jpeg');
    expect(minio.download).toHaveBeenCalledWith('second.png', 5 * 1024 * 1024);
  });

  it('supports stored legacy images but never reads a URL or an unknown format', async () => {
    const { service, prisma, minio } = createService();
    const legacy = { ...queuedTask, status: 'SUCCESS', imageUrl: 'https://example.test/legacy' };
    prisma.imageGeneration.findUnique.mockResolvedValue(legacy);
    await expect(service.getResultReference('user-1', 'task-1', 0)).rejects.toThrow('不可用');
    expect(minio.download).not.toHaveBeenCalled();
    prisma.imageGeneration.findUnique.mockResolvedValue({ ...legacy, imageKey: 'legacy.png' });
    await expect(service.getResultReference('user-1', 'task-1', 0)).resolves.toEqual({ buffer: referenceBuffer, type: 'image/png' });
    minio.download.mockResolvedValue(Buffer.from('not an image'));
    await expect(service.getResultReference('user-1', 'task-1', 0)).rejects.toThrow('JPEG');
  });
});

describe('ImageService durable queue integration', () => {
  it('cleans terminal or deleted processing entries without touching live tasks', async () => {
    const { service, prisma, queue } = createService();
    queue.processingBatch.mockResolvedValue(['running', 'waiting', 'done', 'failed', 'gone', 'done']);
    prisma.imageGeneration.findMany.mockResolvedValue([
      { id: 'running', status: 'PROCESSING' },
      { id: 'waiting', status: 'PENDING' },
      { id: 'done', status: 'SUCCESS' },
      { id: 'failed', status: 'FAILED' },
    ]);
    await (service as any).cleanFinishedProcessingEntries();
    expect(queue.processingBatch).toHaveBeenCalledWith(256);
    expect(queue.acknowledge.mock.calls.map(([id]) => id)).toEqual(['done', 'failed', 'gone']);
    expect(prisma.imageGeneration.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['running', 'waiting', 'done', 'failed', 'gone'] } },
      select: { id: true, status: true },
    });
  });
  it('renews a running task lease while work is in progress', async () => {
    jest.useFakeTimers();
    const { service, prisma } = createService();
    let finish!: () => void;
    let started!: () => void;
    const workStarted = new Promise<void>((resolve) => { started = resolve; });
    jest.spyOn(service as any, 'processImageTask').mockImplementation(() => {
      started();
      return new Promise<void>((resolve) => { finish = resolve; });
    });
    try {
      const work = service.processQueuedTask('task-1');
      await workStarted;
      await jest.advanceTimersByTimeAsync(30_000);
      expect(prisma.imageGeneration.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ id: 'task-1', status: 'PROCESSING', leaseToken: expect.any(String) }),
        data: { updatedAt: expect.any(Date) },
      }));
      finish();
      await work;
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
  it('periodically checks for stalled work without overlapping scans', async () => {
    const { service } = createService();
    let finish!: () => void;
    const recover = jest.spyOn(service as any, 'recoverQueuedTasks').mockImplementation(
      () => new Promise<void>((resolve) => { finish = resolve; }),
    );
    const first = (service as any).scheduleRecovery();
    await (service as any).scheduleRecovery();
    expect(recover).toHaveBeenCalledTimes(1);
    finish();
    await first;
    recover.mockResolvedValueOnce(undefined);
    await (service as any).scheduleRecovery();
    expect(recover).toHaveBeenCalledTimes(2);
  });

  it('uses a stale timestamp predicate and atomically restores abandoned tasks', async () => {
    const { service, prisma, queue } = createService();
    prisma.imageGeneration.findMany
      .mockResolvedValueOnce([{ id: 'pending' }])
      .mockResolvedValueOnce([{ id: 'stalled', parameters: { retryCount: 0 } }]);
    await (service as any).recoverQueuedTasks();
    expect(prisma.imageGeneration.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'stalled', status: 'PROCESSING', updatedAt: { lt: expect.any(Date) } }),
      data: expect.objectContaining({ status: 'PENDING', leaseToken: null }),
    }));
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(queue.ensureEnqueued).toHaveBeenCalledWith('stalled');
    expect(queue.ensureEnqueued).toHaveBeenCalledWith('pending');
  });

  it('does not retry when a heartbeat wins the stale-task race', async () => {
    const { service, prisma, queue } = createService();
    prisma.imageGeneration.updateMany.mockResolvedValueOnce({ count: 0 });
    await (service as any).retryOrFail('task-1', {}, 'stale', new Date());
    expect(prisma.imageGenerationImage.updateMany).not.toHaveBeenCalled();
    expect(queue.ensureEnqueued).not.toHaveBeenCalled();
  });

  it('prevents an expired worker from storing, charging or refunding after the upstream response', async () => {
    const { service, prisma, wallet, providers, minio } = createService();
    let activeLease = true;
    prisma.imageGeneration.updateMany.mockImplementation(async ({ where }) => ({
      count: where.leaseToken && !activeLease ? 0 : 1,
    }));
    providers.resolveUpstream.mockResolvedValue({
      provider: { name: 'provider-1', config: {}, apiFormat: 'openai_image' },
      upstreamModel: { upstreamModelId: 'upstream-image' },
      recordResult: jest.fn().mockResolvedValue(undefined),
    });
    let releaseUpstream!: (value: unknown) => void;
    let upstreamStarted!: () => void;
    const started = new Promise<void>((resolve) => { upstreamStarted = resolve; });
    (service as any).callOpenAIImage = jest.fn().mockImplementation(() => {
      upstreamStarted();
      return new Promise((resolve) => { releaseUpstream = resolve; });
    });
    const work = service.processQueuedTask('task-1');
    await started;
    activeLease = false;
    releaseUpstream({ imageBuffer: Buffer.from('image') });
    await work;
    expect(minio.upload).not.toHaveBeenCalled();
    expect(wallet.settle).not.toHaveBeenCalled();
    expect(wallet.refund).not.toHaveBeenCalled();
    expect(prisma.imageGenerationImage.update).not.toHaveBeenCalled();
  });

  it('rejects insufficient funds or a full queue before storing a reference image', async () => {
    const { service, prisma, providers, minio, wallet } = createService();
    providers.getPlatformModelByName.mockResolvedValue({ ...imageModel, supportsReferenceImage: true });
    wallet.assertAvailableBalance.mockRejectedValueOnce(new Error('余额不足'));
    await expect(service.createImageTask('user-1', { prompt: 'edit', model: 'image-model' }, referenceImage)).rejects.toThrow('余额不足');
    expect(minio.upload).not.toHaveBeenCalled();
    prisma.imageGeneration.count.mockResolvedValue(5);
    await expect(service.createImageTask('user-1', { prompt: 'edit', model: 'image-model' }, referenceImage)).rejects.toThrow('已达上限');
    expect(minio.upload).not.toHaveBeenCalled();
  });

  it('cleans up a reference when the quota fills concurrently after upload', async () => {
    const { service, prisma, providers, minio, queue } = createService();
    providers.getPlatformModelByName.mockResolvedValue({ ...imageModel, supportsReferenceImage: true });
    prisma.imageGeneration.count.mockResolvedValueOnce(4).mockResolvedValueOnce(5);
    await expect(service.createImageTask('user-1', { prompt: 'edit', model: 'image-model' }, referenceImage)).rejects.toThrow('已达上限');
    expect(minio.delete).toHaveBeenCalledWith(minio.upload.mock.calls[0][0]);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });
  it('rejects references on models without the capability before storage or billing', async () => {
    const { service, prisma, minio, wallet } = createService();
    await expect(service.createImageTask('user-1', { prompt: 'edit', model: 'image-model' }, referenceImage)).rejects.toThrow('不支持参考图');
    expect(prisma.imageGeneration.create).not.toHaveBeenCalled();
    expect(minio.upload).not.toHaveBeenCalled();
    expect(wallet.preDeduct).not.toHaveBeenCalled();
  });

  it.each([
    { ...referenceImage, buffer: Buffer.from('invalid') },
    { ...referenceImage, mimetype: 'image/jpeg' },
    { ...referenceImage, size: 5 * 1024 * 1024 + 1 },
  ])('rejects invalid reference contents, MIME types, or size', async (file) => {
    const { service, providers, minio } = createService();
    providers.getPlatformModelByName.mockResolvedValue({ ...imageModel, supportsReferenceImage: true });
    await expect(service.createImageTask('user-1', { prompt: 'edit', model: 'image-model' }, file)).rejects.toThrow();
    expect(minio.upload).not.toHaveBeenCalled();
  });

  it('stores reference metadata before enqueueing and refreshes history URLs', async () => {
    const { service, prisma, providers, minio, queue } = createService();
    providers.getPlatformModelByName.mockResolvedValue({ ...imageModel, supportsReferenceImage: true });
    prisma.imageGeneration.create.mockImplementation(async ({ data }) => ({ ...queuedTask, ...data }));
    const task = await service.createImageTask('user-1', { prompt: 'edit', model: 'image-model' }, referenceImage);
    const key = minio.upload.mock.calls[0][0];
    expect(key).toMatch(/^images\/references\/user-1\/.+\.png$/);
    expect(prisma.imageGeneration.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ referenceImageKey: key, referenceImageMimeType: 'image/png', referenceImageSize: 8 }),
    }));
    expect(queue.enqueue).toHaveBeenCalledWith('task-1');
    expect(task.referenceImage).toEqual({ url: 'https://minio.test/image.png', mimeType: 'image/png', size: 8 });
    expect(task).not.toHaveProperty('referenceImageKey');
    minio.getPresignedUrl.mockResolvedValue('https://minio.test/refreshed');
    prisma.imageGeneration.findUnique.mockResolvedValue({ ...queuedTask, referenceImageKey: key, referenceImageMimeType: 'image/png', referenceImageSize: 8 });
    expect((await service.getTask('user-1', 'task-1')).referenceImage?.url).toBe('https://minio.test/refreshed');
  });

  it('cleans up an uploaded reference if task persistence fails', async () => {
    const { service, prisma, providers, minio, queue } = createService();
    providers.getPlatformModelByName.mockResolvedValue({ ...imageModel, supportsReferenceImage: true });
    prisma.imageGeneration.create.mockRejectedValue(new Error('database unavailable'));
    await expect(service.createImageTask('user-1', { prompt: 'edit', model: 'image-model' }, referenceImage)).rejects.toThrow('database unavailable');
    expect(minio.delete).toHaveBeenCalledWith(minio.upload.mock.calls[0][0]);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  it('reloads the persisted reference and sends it to every image in a queued task', async () => {
    const { service, prisma, providers, minio } = createService();
    prisma.imageGeneration.findUnique.mockResolvedValue({ ...queuedTask,
      referenceImageKey: 'reference.png', referenceImageMimeType: 'image/png',
      parameters: { ...queuedTask.parameters, imageCount: 2 },
    });
    providers.resolveUpstream.mockResolvedValue({
      provider: { name: 'provider', config: {}, apiFormat: 'openai_image' },
      upstreamModel: { upstreamModelId: 'upstream-image' },
      recordResult: jest.fn().mockResolvedValue(undefined),
    });
    const callImage = jest.spyOn(service as any, 'callOpenAIImage').mockResolvedValue({ imageBuffer: Buffer.from('result') });
    await service.processQueuedTask('task-1');
    expect(minio.download).toHaveBeenCalledWith('reference.png');
    expect(callImage).toHaveBeenCalledTimes(2);
    for (const call of callImage.mock.calls) {
      expect(call[5]).toMatchObject({ buffer: referenceBuffer, mimetype: 'image/png' });
    }
  });

  it('sends multipart OpenAI edits with the reference bytes and idempotency key', async () => {
    const { service } = createService();
    const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: { data: [{ b64_json: 'aW1hZ2U=' }] } });
    try {
      await (service as any).callOpenAIImage({}, 'gpt-image-1', 'edit', { width: 1024, height: 1024 }, 'ref-key', referenceImage);
      const [url, body, options] = post.mock.calls[0];
      const form = body as FormData;
      expect(url).toBe('https://api.openai.com/v1/images/edits');
      expect(form).toBeInstanceOf(FormData);
      expect(form.get('prompt')).toBe('edit');
      expect(form.has('response_format')).toBe(false);
      expect(Buffer.from(await (form.get('image') as Blob).arrayBuffer())).toEqual(referenceBuffer);
      expect(options?.headers?.['Idempotency-Key']).toBe('ref-key');
    } finally { post.mockRestore(); }
  });

  it('sends the reference and image-to-image parameters to Stability', async () => {
    const { service } = createService();
    const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: Buffer.from('result'), headers: { 'content-type': 'image/png' } });
    try {
      await (service as any).callStabilityImage({}, 'sd3', 'edit', 'blur', { width: 1024, height: 1024 }, 'ref-key', referenceImage);
      const form = post.mock.calls[0][1] as FormData;
      expect(form.get('mode')).toBe('image-to-image');
      expect(form.get('strength')).toBe('0.7');
      expect(form.get('negative_prompt')).toBe('blur');
      expect(Buffer.from(await (form.get('image') as Blob).arrayBuffer())).toEqual(referenceBuffer);
    } finally { post.mockRestore(); }
  });

  it('allows GPT Image text-only generation without unsupported response_format', async () => {
    const { service } = createService();
    const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: { data: [{ b64_json: 'aW1hZ2U=' }] } });
    try {
      await (service as any).callOpenAIImage({}, 'gpt-image-1', 'draw', { width: 1024, height: 1024 }, 'text-key');
      expect(post.mock.calls[0][0]).toBe('https://api.openai.com/v1/images/generations');
      expect(post.mock.calls[0][1]).not.toHaveProperty('response_format');
    } finally { post.mockRestore(); }
  });

  it('uses the configured existing chat model to optimize a prompt and settle actual usage', async () => {
    const { service, wallet, providers, adapter, settings } = createService();
    const recordResult = jest.fn().mockResolvedValue(undefined);
    settings.getPromptOptimizerModel.mockResolvedValue(promptOptimizerModel);
    providers.resolveUpstream.mockResolvedValue({
      provider: {
        name: 'chat-provider',
        config: { apiKey: 'test-key' },
        apiFormat: 'openai_compatible',
      },
      upstreamModel: { upstreamModelId: 'upstream-chat-model' },
      recordResult,
    });
    adapter.chat.mockResolvedValue({
      content: 'expanded prompt',
      inputTokens: 10,
      outputTokens: 20,
    });

    const result = await service.optimizePrompt('user-1', '一只猫');
    const idempotencyKey = wallet.preDeduct.mock.calls[0][2];

    expect(result).toEqual({ optimizedPrompt: 'expanded prompt', cost: 0.0005 });
    expect(providers.resolveUpstream).toHaveBeenCalledWith('chat-model');
    expect(adapter.chat).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'upstream-chat-model',
        stream: false,
        maxTokens: 300,
      }),
    );
    expect(wallet.preDeduct).toHaveBeenCalledWith(
      'user-1',
      0.01,
      expect.stringMatching(/^prompt-opt:user-1:/),
    );
    expect(wallet.settle).toHaveBeenCalledWith(
      'user-1',
      0.0005,
      idempotencyKey,
      '提示词优化: chat-model',
      { inputTokens: 10, outputTokens: 20, model: 'chat-model', usageEstimated: false },
    );
    expect(recordResult).toHaveBeenCalledWith(true);
  });

  it('estimates missing prompt optimizer usage and keeps a settled result successful if provider status recording fails', async () => {
    const { service, wallet, providers, adapter, settings } = createService();
    const recordResult = jest.fn().mockRejectedValue(new Error('redis unavailable'));
    settings.getPromptOptimizerModel.mockResolvedValue(promptOptimizerModel);
    providers.resolveUpstream.mockResolvedValue({
      provider: { name: 'chat-provider', config: {}, apiFormat: 'openai_compatible' },
      upstreamModel: { upstreamModelId: 'upstream-chat-model' },
      recordResult,
    });
    adapter.chat.mockResolvedValue({ content: 'expanded prompt', inputTokens: 0, outputTokens: 0 });

    await expect(service.optimizePrompt('user-1', '一只猫')).resolves.toMatchObject({
      optimizedPrompt: 'expanded prompt',
      cost: expect.any(Number),
    });

    expect(wallet.settle).toHaveBeenCalledWith(
      'user-1',
      expect.any(Number),
      expect.stringMatching(/^prompt-opt:user-1:/),
      '提示词优化: chat-model',
      expect.objectContaining({
        model: 'chat-model',
        usageEstimated: true,
        inputTokens: expect.any(Number),
        outputTokens: expect.any(Number),
      }),
    );
    expect(wallet.refund).not.toHaveBeenCalled();
    expect(recordResult).toHaveBeenCalledTimes(1);
    expect(recordResult).toHaveBeenCalledWith(true);
  });

  it('stores a pricing snapshot and enqueues only after the task has been created', async () => {
    const { service, prisma, queue } = createService();
    const publicTask: Record<string, unknown> = { ...queuedTask };
    delete publicTask.model;

    await expect(
      service.createImageTask('user-1', {
        prompt: 'a blue house',
        model: 'image-model',
        aspectRatio: '16:9',
      }),
    ).resolves.toEqual({
      ...publicTask,
      modelDisplayName: '图片模型',
      referenceImage: null,
    });

    expect(prisma.imageGeneration.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'PENDING',
          parameters: {
            aspectRatio: '16:9',
            perImagePrice: 0.5,
            imageCount: 1,
            retryCount: 0,
          },
        }),
      }),
    );
    expect(queue.enqueue).toHaveBeenCalledWith('task-1');
  });

  it('refreshes expired image URLs from object keys when loading history', async () => {
    const { service, prisma, minio } = createService();
    const historyTask = {
      ...queuedTask,
      status: 'SUCCESS',
      imageUrl: 'https://minio.test/expired-url',
      imageKey: 'images/task-1/0.png',
      images: [
        {
          id: 'image-1',
          sequence: 0,
          status: 'SUCCESS',
          width: 1024,
          height: 1024,
          imageUrl: 'https://minio.test/expired-url',
          imageKey: 'images/task-1/0.png',
          cost: 0.5,
          errorMessage: null,
          createdAt: '2026-09-28T00:00:00.000Z',
          updatedAt: '2026-09-28T00:00:00.000Z',
        },
      ],
    };
    prisma.imageGeneration.findMany.mockResolvedValue([historyTask]);
    prisma.imageGeneration.count.mockResolvedValue(1);
    minio.getPresignedUrl.mockImplementation(async (imageKey: string) =>
      `https://minio.test/${imageKey}?fresh=true`,
    );

    const result = await service.getHistory('user-1');

    expect(result.items[0].imageUrl).toBe(
      'https://minio.test/images/task-1/0.png?fresh=true',
    );
    expect(result.items[0].images[0].imageUrl).toBe(
      'https://minio.test/images/task-1/0.png?fresh=true',
    );
    expect(result.items[0].modelDisplayName).toBe('图片模型');
    expect(minio.getPresignedUrl).toHaveBeenCalledTimes(1);
    expect(minio.getPresignedUrl).toHaveBeenCalledWith('images/task-1/0.png');
  });

  it('does not process a duplicate queue message that cannot claim the task', async () => {
    const { service, prisma, wallet, providers } = createService();
    prisma.imageGeneration.updateMany.mockResolvedValue({ count: 0 });

    await service.processQueuedTask('task-1');

    expect(wallet.preDeduct).not.toHaveBeenCalled();
    expect(providers.resolveUpstream).not.toHaveBeenCalled();
  });

  it('returns a failed pre-deduction to PENDING and enqueues one bounded retry', async () => {
    const { service, prisma, wallet, queue } = createService();
    wallet.preDeduct.mockRejectedValue(new Error('余额不足'));

    await service.processQueuedTask('task-1');

    expect(prisma.imageGeneration.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PENDING', cost: 0 }),
      }),
    );
    expect(queue.enqueue).toHaveBeenCalledWith('task-1');
  });

  it('uses the minimum charge consistently when an image price is zero', async () => {
    const { service, prisma, wallet, providers } = createService();
    const recordResult = jest.fn().mockResolvedValue(undefined);
    providers.resolveUpstream.mockResolvedValue({
      provider: { name: 'provider-1', config: {}, apiFormat: 'openai_image' },
      upstreamModel: { upstreamModelId: 'upstream-image' },
      recordResult,
    });
    prisma.imageGeneration.update.mockResolvedValue({});
    (service as any).callOpenAIImage = jest.fn().mockResolvedValue({
      imageBuffer: Buffer.from('image'),
    });

    await (service as any).processImageTask(
      'user-1',
      'task-1',
      'a blue house',
      undefined,
      'image-model',
      '1:1',
      0,
      { retryCount: 0 },
    );

    expect(wallet.preDeduct).toHaveBeenCalledWith('user-1', 0.01, 'image:task-1:0');
    expect(wallet.settle).toHaveBeenCalledWith(
      'user-1',
      0.01,
      'image:task-1:0',
      '生图: image-model',
      {
        taskId: 'task-1',
        imageId: 'image-1',
        sequence: 0,
        imageCount: 1,
        chargedImageCount: 1,
        perImageCost: 0.01,
        model: 'image-model',
      },
    );
    expect((service as any).callOpenAIImage).toHaveBeenCalledWith(
      {},
      'upstream-image',
      'a blue house',
      { width: 1024, height: 1024 },
      'image:task-1:0',
      undefined,
    );
    expect(prisma.imageGeneration.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'SUCCESS', cost: 0.01 }),
      }),
    );
    expect(recordResult).toHaveBeenCalledWith(true);
    expect(recordResult).not.toHaveBeenCalledWith(false);
  });

  it('passes the stable task key to OpenAI and Stability image requests', async () => {
    const { service } = createService();
    const imageResponse = {
      data: { data: [{ b64_json: Buffer.from('image').toString('base64') }] },
    };
    const axiosPost = jest
      .spyOn(axios, 'post')
      .mockResolvedValueOnce(imageResponse as any)
      .mockResolvedValueOnce({ data: Buffer.from('image'), headers: { 'content-type': 'image/png' } } as any);

    await (service as any).callOpenAIImage(
      { apiKey: 'openai-key', baseUrl: 'https://openai.test/v1' },
      'openai-image',
      'a blue house',
      { width: 1024, height: 1024 },
      'image:task-1',
    );
    await (service as any).callStabilityImage(
      { apiKey: 'stability-key', baseUrl: 'https://stability.test' },
      'stable-image',
      'a blue house',
      undefined,
      { width: 1024, height: 1024 },
      'image:task-1',
    );

    expect(axiosPost).toHaveBeenNthCalledWith(
      1,
      'https://openai.test/v1/images/generations',
      expect.objectContaining({ model: 'openai-image' }),
      expect.objectContaining({
        maxContentLength: expect.any(Number),
        headers: expect.objectContaining({
          'Idempotency-Key': 'image:task-1',
        }),
      }),
    );
    expect(axiosPost).toHaveBeenNthCalledWith(
      2,
      'https://stability.test/v2beta/stable-image/generate/stable-image',
      expect.any(FormData),
      expect.objectContaining({
        maxContentLength: 20 * 1024 * 1024,
        headers: expect.objectContaining({
          'Idempotency-Key': 'image:task-1',
        }),
      }),
    );
    axiosPost.mockRestore();
  });

  it('rejects oversized and malformed base64 images before decoding', async () => {
    const { service } = createService();
    const post = jest.spyOn(axios, 'post')
      .mockResolvedValueOnce({ data: { data: [{ b64_json: 'A'.repeat(Math.ceil(20 * 1024 * 1024 / 3) * 4 + 4) }] } } as any)
      .mockResolvedValueOnce({ data: { data: [{ b64_json: '%%%%' }] } } as any);
    const invoke = () => (service as any).callOpenAIImage(
      { apiKey: 'key', baseUrl: 'https://openai.test/v1' }, 'model', 'prompt',
      { width: 1024, height: 1024 }, 'key',
    );
    try {
      await expect(invoke()).rejects.toThrow('Base64 图片格式不合法或超过 20 MiB');
      await expect(invoke()).rejects.toThrow('Base64 图片格式不合法或超过 20 MiB');
    } finally {
      post.mockRestore();
    }
  });

  it('limits downloaded images and rejects a non-image content type', async () => {
    const { service } = createService();
    const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: { data: [{ url: 'https://example.test/image' }] } } as any);
    const get = jest.spyOn(axios, 'get').mockResolvedValue({
      data: Buffer.from('not an image'), headers: { 'content-type': 'text/html' },
    } as any);
    const agent = jest.spyOn(imageDownload, 'createImageDownloadAgent').mockResolvedValue(new Agent());
    try {
      await expect((service as any).callOpenAIImage(
        { apiKey: 'key' }, 'model', 'prompt', { width: 1024, height: 1024 }, 'key',
      )).rejects.toThrow('图片类型不受支持');
      expect(get).toHaveBeenCalledWith('https://example.test/image', expect.objectContaining({
        maxContentLength: 20 * 1024 * 1024,
        maxRedirects: 0,
        proxy: false,
      }));
    } finally {
      post.mockRestore();
      get.mockRestore();
      agent.mockRestore();
    }
  });

  it('aborts a real image download that exceeds the byte limit', async () => {
    const { service } = createService();
    // The HTTPS/host policy is exercised separately; this test isolates Axios'
    // response-size enforcement against a temporary local HTTP server.
    const agent = jest.spyOn(imageDownload, 'createImageDownloadAgent').mockResolvedValue(new Agent());
    const server = createServer((request, response) => {
      if (request.method === 'POST') {
        const address = server.address() as AddressInfo;
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ data: [{ url: `http://127.0.0.1:${address.port}/image` }] }));
      } else {
        response.setHeader('Content-Type', 'image/png');
        response.end(Buffer.alloc(20 * 1024 * 1024 + 1));
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address() as AddressInfo;
      await expect((service as any).callOpenAIImage(
        { apiKey: 'key', baseUrl: `http://127.0.0.1:${address.port}` },
        'model', 'prompt', { width: 1024, height: 1024 }, 'key',
      )).rejects.toThrow('maxContentLength');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      agent.mockRestore();
    }
  }, 20000);

  it('settles each successful image separately and only charges completed images', async () => {
    const { service, prisma, wallet, providers, imageRecords, queue } = createService();
    imageRecords.push({
      id: 'image-2',
      generationId: 'task-1',
      sequence: 1,
      status: 'PENDING',
      retryCount: 0,
      width: null,
      height: null,
      imageUrl: null,
      imageKey: null,
      cost: null,
      errorMessage: null,
    });
    const recordResult = jest.fn().mockResolvedValue(undefined);
    providers.resolveUpstream.mockResolvedValue({
      provider: { name: 'provider-1', config: {}, apiFormat: 'openai_image' },
      upstreamModel: { upstreamModelId: 'upstream-image' },
      recordResult,
    });
    (service as any).callOpenAIImage = jest
      .fn()
      .mockResolvedValueOnce({ imageBuffer: Buffer.from('image-1') })
      .mockRejectedValueOnce(new Error('上游拒绝第二张图片'));

    await (service as any).processImageTask(
      'user-1',
      'task-1',
      'a blue house',
      undefined,
      'image-model',
      '1:1',
      0.5,
      { retryCount: 0, imageCount: 2 },
    );

    expect(wallet.preDeduct).toHaveBeenNthCalledWith(1, 'user-1', 0.5, 'image:task-1:0');
    expect(wallet.preDeduct).toHaveBeenNthCalledWith(2, 'user-1', 0.5, 'image:task-1:1');
    expect(wallet.settle).toHaveBeenCalledTimes(1);
    expect(wallet.settle).toHaveBeenCalledWith(
      'user-1',
      0.5,
      'image:task-1:0',
      '生图: image-model',
      {
        taskId: 'task-1',
        imageId: 'image-1',
        sequence: 0,
        imageCount: 2,
        chargedImageCount: 1,
        perImageCost: 0.5,
        model: 'image-model',
      },
    );
    expect(wallet.refund).toHaveBeenCalledWith(
      'user-1',
      'image:task-1:1',
      expect.stringContaining('上游拒绝第二张图片'),
    );
    expect(prisma.imageGeneration.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PENDING', cost: 0.5 }),
      }),
    );
    expect(imageRecords.find((image) => image.id === 'image-2')).toMatchObject({
      status: 'PENDING',
      retryCount: 1,
    });
    expect(queue.enqueue).toHaveBeenCalledWith('task-1');
  });

  it('retries each failed image independently up to three times and preserves upstream 400 details', async () => {
    const { service, prisma, wallet, providers, queue, imageRecords } = createService();
    const recordResult = jest.fn().mockResolvedValue(undefined);
    providers.resolveUpstream.mockResolvedValue({
      provider: { name: 'provider-1', config: {}, apiFormat: 'openai_image' },
      upstreamModel: { upstreamModelId: 'upstream-image' },
      recordResult,
    });
    const upstreamError = Object.assign(new Error('Request failed with status code 400'), {
      isAxiosError: true,
      response: {
        status: 400,
        data: {
          message:
            '非常抱歉，生成的图片可能违反了关于裸露、色情或情色内容的防护限制。如果你认为此判断有误，请重试或修改提示语。',
        },
      },
    });
    (service as any).callOpenAIImage = jest.fn().mockRejectedValue(upstreamError);

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await (service as any).processImageTask(
        'user-1',
        'task-1',
        'a blue house',
        undefined,
        'image-model',
        '1:1',
        0.5,
        { retryCount: 0, imageCount: 1 },
      );
    }

    expect((service as any).callOpenAIImage).toHaveBeenCalledTimes(4);
    expect(wallet.preDeduct).toHaveBeenCalledTimes(4);
    expect(wallet.refund).toHaveBeenCalledTimes(4);
    expect(queue.enqueue).toHaveBeenCalledTimes(3);
    expect(imageRecords[0]).toMatchObject({ status: 'FAILED', retryCount: 3 });
    expect(imageRecords[0].errorMessage).toContain(
      'status_code=400, 非常抱歉，生成的图片可能违反了关于裸露、色情或情色内容的防护限制。如果你认为此判断有误，请重试或修改提示语。',
    );
    expect(prisma.imageGeneration.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', cost: 0 }),
      }),
    );
  });

  it('does not mark the provider as failed when settlement fails after upstream success', async () => {
    const { service, prisma, wallet, providers } = createService();
    const recordResult = jest.fn().mockResolvedValue(undefined);
    providers.resolveUpstream.mockResolvedValue({
      provider: { name: 'provider-1', config: {}, apiFormat: 'openai_image' },
      upstreamModel: { upstreamModelId: 'upstream-image' },
      recordResult,
    });
    wallet.settle.mockRejectedValue(new Error('结算失败'));
    prisma.imageGeneration.update.mockResolvedValue({});
    (service as any).callOpenAIImage = jest.fn().mockResolvedValue({
      imageBuffer: Buffer.from('image'),
    });

    await (service as any).processImageTask(
      'user-1',
      'task-1',
      'a blue house',
      undefined,
      'image-model',
      '1:1',
      0.5,
      { retryCount: 0 },
    );

    expect(wallet.refund).toHaveBeenCalledWith(
      'user-1',
      'image:task-1:0',
      '生图失败: 阶段=钱包结算; Error: 结算失败',
    );
    expect(recordResult).not.toHaveBeenCalledWith(false);
    expect(prisma.imageGeneration.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'PENDING' }),
      }),
    );
  });

  it('keeps the processing stage when object storage returns an empty error message', async () => {
    const { service, prisma, wallet, providers, minio, queue, imageRecords } = createService();
    const recordResult = jest.fn().mockResolvedValue(undefined);
    providers.resolveUpstream.mockResolvedValue({
      provider: { name: 'provider-1', config: {}, apiFormat: 'openai_image' },
      upstreamModel: { upstreamModelId: 'upstream-image' },
      recordResult,
    });
    prisma.imageGeneration.update.mockResolvedValue({});
    (service as any).callOpenAIImage = jest.fn().mockResolvedValue({
      imageBuffer: Buffer.from('image'),
    });
    minio.getPresignedUrl.mockRejectedValue(
      Object.assign(new Error(), { name: 'S3Error', code: 'NotFound' }),
    );

    await (service as any).processImageTask(
      'user-1',
      'task-1',
      'a blue house',
      undefined,
      'image-model',
      '1:1',
      0.5,
      { retryCount: 0 },
    );

    expect(prisma.imageGeneration.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'PENDING',
          errorMessage: '部分图片生成失败，正在重试',
        }),
      }),
    );
    expect(imageRecords[0]).toMatchObject({ status: 'PENDING', retryCount: 1 });
    expect(imageRecords[0].errorMessage).toContain(
      '阶段=对象存储生成预签名 URL; S3Error: 未提供错误消息, code=NotFound',
    );
    expect(queue.enqueue).toHaveBeenCalledWith('task-1');
    expect(wallet.refund).toHaveBeenCalledWith(
      'user-1',
      'image:task-1:0',
      '生图失败: 阶段=对象存储生成预签名 URL; S3Error: 未提供错误消息, code=NotFound',
    );
    expect(recordResult).not.toHaveBeenCalledWith(false);
  });
});
