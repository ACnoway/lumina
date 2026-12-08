import { ConfigService } from '@nestjs/config';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from './object-storage.service';

// Only point this at an isolated test PostgreSQL database; the test creates and
// drops a uniquely named schema and never touches the application's schema.
const databaseUrl = process.env.TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase('object storage coordination with PostgreSQL', () => {
  const schema = `storage_test_${randomUUID().replace(/-/g, '')}`;
  let root: PrismaClient;
  let db1: PrismaClient;
  let db2: PrismaClient;
  let service1: ObjectStorageService;
  let service2: ObjectStorageService;

  beforeAll(async () => {
    root = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    const url = new URL(databaseUrl!);
    url.searchParams.set('schema', schema);
    db1 = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    db2 = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    await db1.$executeRawUnsafe('CREATE TABLE "object_storage_migration_state" ("id" INTEGER PRIMARY KEY, "migrating" BOOLEAN NOT NULL DEFAULT false)');
    await db1.$executeRawUnsafe('CREATE TABLE "object_storage_writes" ("id" TEXT PRIMARY KEY, "objectKey" TEXT NOT NULL, "operation" TEXT NOT NULL, "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)');
    await db1.$executeRawUnsafe('INSERT INTO "object_storage_migration_state" ("id") VALUES (1)');
    service1 = new ObjectStorageService(db1 as unknown as PrismaService, {} as ConfigService);
    service2 = new ObjectStorageService(db2 as unknown as PrismaService, {} as ConfigService);
    for (const service of [service1, service2]) {
      jest.spyOn(service as any, 'getStoredConfig').mockResolvedValue({ isActive: true });
      jest.spyOn(service as any, 'createClients').mockReturnValue({});
    }
  });

  afterAll(async () => {
    await db1?.$disconnect();
    await db2?.$disconnect();
    if (root) {
      await root.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await root.$disconnect();
    }
  });

  it('coordinates writes, migration and recovery across independent clients', async () => {
    let release!: () => void;
    let started!: () => void;
    const running = new Promise<void>((resolve) => { started = resolve; });
    const pending = (service1 as any).withTrackedWrite('upload', 'images/test', async () => {
      started();
      await new Promise<void>((resolve) => { release = resolve; });
    });
    await running;
    await expect((service2 as any).enterMaintenance()).rejects.toBeInstanceOf(ConflictException);
    release();
    await pending;

    await (service2 as any).enterMaintenance();
    await expect((service1 as any).withTrackedWrite('upload', 'images/test', async () => undefined)).rejects.toBeInstanceOf(ServiceUnavailableException);
    // Simulate operator recovery after checking all old workers have stopped.
    await db2.$executeRaw`UPDATE "object_storage_migration_state" SET "migrating" = false WHERE "id" = 1`;
    await expect((service1 as any).withTrackedWrite('upload', 'images/test', async () => 'ok')).resolves.toBe('ok');
  });
});
