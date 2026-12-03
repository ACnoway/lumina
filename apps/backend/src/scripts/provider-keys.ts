import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { ProviderKeyCrypto } from '../modules/providers/provider-key-crypto';

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function cryptoFor(secret: string): ProviderKeyCrypto {
  return new ProviderKeyCrypto(new ConfigService({ PROVIDER_CONFIG_ENCRYPTION_KEY: secret }));
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode !== 'encrypt' && mode !== 'rotate') throw new Error('Expected encrypt or rotate');
  const oldSecret = mode === 'rotate' ? required('OLD_PROVIDER_CONFIG_ENCRYPTION_KEY') : required('PROVIDER_CONFIG_ENCRYPTION_KEY');
  const newSecret = mode === 'rotate' ? required('NEW_PROVIDER_CONFIG_ENCRYPTION_KEY') : oldSecret;
  if (mode === 'rotate' && oldSecret === newSecret) throw new Error('New provider key must differ from the old key');
  const oldCrypto = cryptoFor(oldSecret);
  const newCrypto = cryptoFor(newSecret);
  // Validate both secrets before touching the database, even if there are no rows.
  oldCrypto.encrypt('key-check');
  newCrypto.encrypt('key-check');

  const prisma = new PrismaClient();
  try {
    const count = await prisma.$transaction(async (tx) => {
      const providers = await tx.provider.findMany({ select: { id: true, config: true }, orderBy: { id: 'asc' } });
      let updated = 0;
      for (const provider of providers) {
        const config = provider.config;
        if (!config || Array.isArray(config) || typeof config !== 'object') {
          throw new Error(`Invalid configuration for provider ${provider.id}`);
        }
        const apiKey = config.apiKey;
        if (typeof apiKey !== 'string' || !apiKey.trim()) {
          throw new Error(`Missing API key for provider ${provider.id}`);
        }
        if (mode === 'encrypt' && oldCrypto.isEncrypted(apiKey)) {
          oldCrypto.decrypt(apiKey);
          continue;
        }
        const nextConfig = { ...config, apiKey: newCrypto.encrypt(oldCrypto.decrypt(apiKey)) };
        const result = await tx.provider.updateMany({
          where: { id: provider.id, config: { equals: config as Prisma.InputJsonValue } },
          data: { config: nextConfig as Prisma.InputJsonValue },
        });
        if (result.count !== 1) throw new Error(`Provider ${provider.id} changed during key migration`);
        updated++;
      }
      return updated;
    }, { timeout: 60000 });
    console.log(`Updated encrypted keys for ${count} provider(s).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Provider key operation failed');
  process.exitCode = 1;
});
