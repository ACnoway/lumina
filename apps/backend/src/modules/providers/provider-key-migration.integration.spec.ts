import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { spawnSync } from 'child_process';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { ProviderKeyCrypto } from './provider-key-crypto';

const databaseUrl = process.env.TEST_PROVIDER_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;
const oldKey = 'old-provider-test-encryption-key-at-least-32-chars';
const newKey = 'new-provider-test-encryption-key-at-least-32-chars';

describeDatabase('provider key migration and rotation', () => {
  let prisma: PrismaClient;
  const name = `test-provider-${randomUUID()}`;
  const oldCrypto = new ProviderKeyCrypto(new ConfigService({ PROVIDER_CONFIG_ENCRYPTION_KEY: oldKey }));
  const newCrypto = new ProviderKeyCrypto(new ConfigService({ PROVIDER_CONFIG_ENCRYPTION_KEY: newKey }));

  function run(mode: string, environment: Record<string, string>) {
    return spawnSync(process.execPath, ['-r', 'ts-node/register', join(process.cwd(), 'src/scripts/provider-keys.ts'), mode], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: databaseUrl, ...environment },
      encoding: 'utf8',
      timeout: 30000,
    });
  }

  beforeAll(() => { prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } }); });

  afterEach(async () => { await prisma.provider.deleteMany({ where: { name: { startsWith: name } } }); });
  afterAll(async () => { await prisma.$disconnect(); });

  it('migrates plaintext, rejects an incorrect old key, and rotates without exposing secrets', async () => {
    await prisma.provider.create({ data: {
      name, apiFormat: 'openai_chat', config: { apiKey: 'legacy-secret', baseUrl: 'https://example.com' },
    } });
    const migrated = run('encrypt', { PROVIDER_CONFIG_ENCRYPTION_KEY: oldKey });
    expect(migrated.status).toBe(0);
    expect(migrated.stdout).not.toContain('legacy-secret');
    const initial = await prisma.provider.findUniqueOrThrow({ where: { name } });
    const initialConfig = initial.config as Record<string, string>;
    expect(initialConfig.apiKey).not.toBe('legacy-secret');
    expect(oldCrypto.decrypt(initialConfig.apiKey)).toBe('legacy-secret');

    const failed = run('rotate', {
      OLD_PROVIDER_CONFIG_ENCRYPTION_KEY: 'incorrect-provider-encryption-key-at-least-32-chars',
      NEW_PROVIDER_CONFIG_ENCRYPTION_KEY: newKey,
    });
    expect(failed.status).not.toBe(0);
    const afterFailure = await prisma.provider.findUniqueOrThrow({ where: { name } });
    expect(afterFailure.config).toEqual(initial.config);

    const rotated = run('rotate', { OLD_PROVIDER_CONFIG_ENCRYPTION_KEY: oldKey, NEW_PROVIDER_CONFIG_ENCRYPTION_KEY: newKey });
    expect(rotated.status).toBe(0);
    const result = await prisma.provider.findUniqueOrThrow({ where: { name } });
    expect(newCrypto.decrypt((result.config as Record<string, string>).apiKey)).toBe('legacy-secret');
    expect(() => oldCrypto.decrypt((result.config as Record<string, string>).apiKey)).toThrow();
  }, 120000);

  it('rolls back earlier writes when a later provider has invalid ciphertext', async () => {
    const suffix = randomUUID();
    await prisma.provider.create({ data: {
      id: `a-${suffix}`, name: `${name}-first`, apiFormat: 'openai_chat', config: { apiKey: 'still-plaintext' },
    } });
    await prisma.provider.create({ data: {
      id: `z-${suffix}`, name: `${name}-last`, apiFormat: 'openai_chat', config: { apiKey: 'lumina:provider-key:v1:invalid' },
    } });
    const failed = run('encrypt', { PROVIDER_CONFIG_ENCRYPTION_KEY: oldKey });
    expect(failed.status).not.toBe(0);
    const first = await prisma.provider.findUniqueOrThrow({ where: { name: `${name}-first` } });
    expect(first.config).toEqual({ apiKey: 'still-plaintext' });
  }, 120000);
});
