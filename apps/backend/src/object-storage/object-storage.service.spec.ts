import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from './object-storage.service';
import { Readable } from 'stream';

const bucketExists = jest.fn();
const putObject = jest.fn();
const statObject = jest.fn();
const getObject = jest.fn();
const removeObject = jest.fn();
const listObjectsV2 = jest.fn();

jest.mock('minio', () => ({
  Client: jest.fn().mockImplementation(() => ({
    bucketExists,
    putObject,
    statObject,
    getObject,
    removeObject,
    listObjectsV2,
    presignedGetObject: jest.fn().mockResolvedValue('https://storage.test/signed'),
  })),
}));

function createService() {
  const coordination = { migrating: false, writes: new Set<string>() };
  const systemConfig = {
    findUnique: jest.fn().mockResolvedValue(null),
    upsert: jest.fn().mockResolvedValue(undefined),
  };
  const prisma = {
    systemConfig,
    imageGeneration: { findMany: jest.fn().mockResolvedValue([]) },
    imageGenerationImage: { findMany: jest.fn().mockResolvedValue([]) },
    chatAttachment: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn(async (strings: TemplateStringsArray) => strings.join('').includes('COUNT(*)')
      ? [{ count: coordination.writes.size }] : [{ migrating: coordination.migrating }]),
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...values: string[]) => {
      const sql = strings.join('');
      if (sql.includes('SET "migrating" = true')) coordination.migrating = true;
      if (sql.includes('SET "migrating" = false')) coordination.migrating = false;
      if (sql.includes('INSERT INTO "object_storage_writes"')) coordination.writes.add(values[0]);
      if (sql.includes('DELETE FROM "object_storage_writes"')) coordination.writes.delete(values[0]);
      return 1;
    }),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (callback) => callback(prisma));
  const config = {
    get: jest.fn().mockReturnValue('test-object-storage-root-key'),
  };
  return {
    service: new ObjectStorageService(
      prisma as unknown as PrismaService,
      config as unknown as ConfigService,
    ),
    prisma,
    coordination,
  };
}

const input = {
  endpoint: 'https://s3.example.com',
  publicEndpoint: 'https://cdn.example.com',
  region: 'us-east-1',
  bucket: 'lumina-images',
  forcePathStyle: false,
  accessKey: 'access-key',
  secretKey: 'secret-key',
  isActive: true,
};

describe('ObjectStorageService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    bucketExists.mockResolvedValue(true);
    putObject.mockResolvedValue(undefined);
    statObject.mockResolvedValue({});
    removeObject.mockResolvedValue(undefined);
    listObjectsV2.mockImplementation(() => Readable.from([]));
  });

  it('limits reference downloads across chunks without truncating valid images', async () => {
    const { service, prisma } = createService();
    await service.saveConfig(input);
    const config = prisma.systemConfig.upsert.mock.calls[0][0].create;
    prisma.systemConfig.findUnique.mockResolvedValue({ ...config, updatedAt: new Date() });
    getObject.mockImplementation(() => Readable.from([Buffer.from('abc'), Buffer.from('def')]));
    await expect(service.download('image', 6)).resolves.toEqual(Buffer.from('abcdef'));
    await expect(service.download('image', 5)).rejects.toThrow(BadRequestException);
  });

  it('migrates stored reference images when changing the bucket', async () => {
    const { service, prisma } = createService();
    await service.saveConfig(input);
    const savedConfig = prisma.systemConfig.upsert.mock.calls[0][0].create;
    prisma.systemConfig.findUnique.mockResolvedValue({ ...savedConfig, updatedAt: new Date() });
    prisma.imageGeneration.findMany.mockImplementation(async ({ select }) =>
      select.referenceImageKey ? [{ referenceImageKey: 'images/references/ref.png' }] : [],
    );
    let copied = false;
    getObject.mockImplementation(async (bucket: string) => {
      if (bucket === 'new-bucket' && !copied) throw Object.assign(new Error('missing'), { code: 'NoSuchKey' });
      return Readable.from([Buffer.from('reference')]);
    });
    putObject.mockImplementation(async () => { copied = true; });
    const result = await service.saveConfig({ ...input, bucket: 'new-bucket' });
    expect(result.migratedObjectCount).toBe(1);
    expect(putObject).toHaveBeenCalledWith('new-bucket', 'images/references/ref.png', Buffer.from('reference'), 9, undefined);
    expect(removeObject).not.toHaveBeenCalled();
  });

  it('copies app objects even before their database records exist', async () => {
    const { service, prisma } = createService();
    await service.saveConfig(input);
    prisma.systemConfig.findUnique.mockResolvedValue({ ...prisma.systemConfig.upsert.mock.calls[0][0].create, updatedAt: new Date() });
    listObjectsV2.mockImplementation((_bucket: string, prefix: string) => Readable.from(
      prefix === 'chat/' ? [{ name: 'chat/session/not-yet-in-db' }] : [],
    ));
    let copied = false;
    getObject.mockImplementation(async (bucket: string) => {
      if (bucket === 'new-bucket' && !copied) throw Object.assign(new Error('missing'), { code: 'NoSuchKey' });
      return Readable.from([Buffer.from('pending')]);
    });
    putObject.mockImplementation(async () => { copied = true; });
    await expect(service.saveConfig({ ...input, bucket: 'new-bucket' })).resolves.toMatchObject({ migratedObjectCount: 1 });
    expect(putObject).toHaveBeenCalledWith('new-bucket', 'chat/session/not-yet-in-db', Buffer.from('pending'), 7, undefined);
  });

  it('preserves and verifies image content type and cache headers', async () => {
    const { service, prisma } = createService();
    await service.saveConfig(input);
    prisma.systemConfig.findUnique.mockResolvedValue({ ...prisma.systemConfig.upsert.mock.calls[0][0].create, updatedAt: new Date() });
    listObjectsV2.mockImplementation((_bucket: string, prefix: string) => Readable.from(prefix === 'chat/' ? [{ name: 'chat/image' }] : []));
    statObject.mockResolvedValue({ metaData: { 'content-type': 'image/png', 'cache-control': 'private, max-age=60' } });
    let copied = false;
    getObject.mockImplementation(async (bucket: string) => {
      if (bucket === 'new-bucket' && !copied) throw Object.assign(new Error('missing'), { code: 'NoSuchKey' });
      return Readable.from([Buffer.from('image')]);
    });
    putObject.mockImplementation(async () => { copied = true; });
    await service.saveConfig({ ...input, bucket: 'new-bucket' });
    expect(putObject).toHaveBeenCalledWith('new-bucket', 'chat/image', Buffer.from('image'), 5, {
      'content-type': 'image/png', 'cache-control': 'private, max-age=60',
    });
    expect(statObject).toHaveBeenCalledWith('new-bucket', 'chat/image');
  });

  it('refuses migration while another instance has an unfinished write', async () => {
    const { service, prisma } = createService();
    await service.saveConfig(input);
    prisma.systemConfig.findUnique.mockResolvedValue({ ...prisma.systemConfig.upsert.mock.calls[0][0].create, updatedAt: new Date() });
    const other = new ObjectStorageService(prisma as unknown as PrismaService, { get: () => 'test-object-storage-root-key' } as unknown as ConfigService);
    let finish!: () => void;
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    putObject.mockImplementation(() => { started(); return new Promise<void>((resolve) => { finish = resolve; }); });
    const pending = other.upload('images/in-flight', Buffer.from('data'));
    await startedPromise;
    await expect(service.saveConfig({ ...input, bucket: 'new-bucket' })).rejects.toBeInstanceOf(ConflictException);
    finish();
    await pending;
    await expect(service.saveConfig(input)).resolves.toMatchObject({ migratedObjectCount: 0 });
  });

  it('fails closed after an interrupted migration until explicitly reconciled', async () => {
    const { service, prisma, coordination } = createService();
    await service.saveConfig(input);
    prisma.systemConfig.findUnique.mockResolvedValue({ ...prisma.systemConfig.upsert.mock.calls[0][0].create, updatedAt: new Date() });
    listObjectsV2.mockImplementation(() => { throw new Error('connection lost'); });
    await expect(service.saveConfig({ ...input, bucket: 'new-bucket' })).rejects.toThrow('无法枚举原对象');
    expect(coordination.migrating).toBe(true);
    await expect(service.upload('images/test', Buffer.from('data'))).rejects.toBeInstanceOf(ServiceUnavailableException);
    // Simulate the documented recovery after all old processes and transfers stop.
    coordination.migrating = false;
    await expect(service.upload('images/test', Buffer.from('data'))).resolves.toBe('images/test');
  });

  it('does not overwrite a different object already in the destination', async () => {
    const { service, prisma, coordination } = createService();
    await service.saveConfig(input);
    prisma.systemConfig.findUnique.mockResolvedValue({ ...prisma.systemConfig.upsert.mock.calls[0][0].create, updatedAt: new Date() });
    listObjectsV2.mockImplementation((_bucket: string, prefix: string) => Readable.from(prefix === 'images/' ? [{ name: 'images/same-key' }] : []));
    getObject.mockImplementation(async (bucket: string) => Readable.from([Buffer.from(bucket === 'new-bucket' ? 'different' : 'source')]));
    await expect(service.saveConfig({ ...input, bucket: 'new-bucket' })).rejects.toThrow('内容不同');
    expect(putObject).not.toHaveBeenCalled();
    expect(coordination.migrating).toBe(true);
  });

  it('validates an existing bucket without creating it', async () => {
    const { service } = createService();

    await expect(service.testConnection(input)).resolves.toEqual({
      ok: true,
      bucket: 'lumina-images',
      message: '对象存储连接成功，已验证 Bucket「lumina-images」存在。',
    });
    expect(bucketExists).toHaveBeenCalledWith('lumina-images');
    expect(putObject).not.toHaveBeenCalled();
  });

  it('returns a clear error when the bucket is missing', async () => {
    bucketExists.mockResolvedValue(false);
    const { service } = createService();

    await expect(service.testConnection(input)).rejects.toThrow(
      '系统不会自动创建 Bucket',
    );
  });

  it('masks credentials in the admin response', async () => {
    const { service, prisma } = createService();
    const encrypted = (service as any).encryptCredentials({
      accessKey: 'access-key',
      secretKey: 'secret-key',
    });
    prisma.systemConfig.findUnique.mockResolvedValue({
      objectStorageEndpoint: 'https://s3.example.com',
      objectStoragePublicEndpoint: null,
      objectStorageRegion: 'us-east-1',
      objectStorageBucket: 'lumina-images',
      objectStorageForcePathStyle: false,
      objectStorageCredentialsEncrypted: encrypted,
      objectStorageIsActive: true,
      updatedAt: new Date('2026-09-29T00:00:00.000Z'),
    });

    const result = await service.getAdminConfig();

    expect(result).toMatchObject({
      configured: true,
      enabled: true,
      accessKeyMasked: 'ac••••ey',
      secretKeyMasked: '••••••••',
    });
    expect(JSON.stringify(result)).not.toContain('secret-key');
  });

  it('does not accept an endpoint with a path because it breaks signatures', async () => {
    const { service } = createService();

    await expect(
      service.testConnection({ ...input, endpoint: 'https://s3.example.com/path' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
