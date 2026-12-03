import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { CreateProviderDto, UpdateProviderDto } from './dto/providers.dto';
import { ProvidersService } from './providers.service';
import { assertValidProviderConfig, getProviderConfigError } from './provider-config';
import { ProviderKeyCrypto } from './provider-key-crypto';

const secret = 'provider-test-key-with-at-least-32-characters';

const validProviderConfig = {
  apiKey: 'sk-test',
  baseUrl: 'https://api.example.com/v1',
  timeout: 30000,
  rateLimit: 60,
};

describe('provider configuration validation', () => {
  it('accepts the structured provider configuration', async () => {
    const errors = await validate(
      plainToInstance(CreateProviderDto, {
        name: 'example-provider',
        apiFormat: 'openai_chat',
        config: validProviderConfig,
      }),
    );

    expect(errors).toHaveLength(0);
  });

  it('accepts provider edits without repeating the existing API key', async () => {
    const errors = await validate(
      plainToInstance(UpdateProviderDto, {
        name: 'updated-provider',
        config: {
          baseUrl: 'https://api.example.com/v2',
          timeout: 60000,
          rateLimit: 120,
        },
      }),
    );

    expect(errors).toHaveLength(0);
  });

  it.each([
    [{ ...validProviderConfig, apiKey: '  ' }],
    [{ ...validProviderConfig, baseUrl: 'ftp://api.example.com' }],
    [{ ...validProviderConfig, timeout: 1.5 }],
    [{ ...validProviderConfig, rateLimit: 0 }],
    [{ ...validProviderConfig, unexpected: true }],
  ])('rejects invalid provider configuration: %j', async (config) => {
    const errors = await validate(
      plainToInstance(CreateProviderDto, {
        name: 'invalid-provider',
        apiFormat: 'openai_chat',
        config,
      }),
    );

    expect(errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ property: 'config' })]),
    );
  });

  it('returns safe errors and protects direct service callers', async () => {
    expect(getProviderConfigError({ apiKey: 'test', timeout: -1 })).toContain('超时');
    expect(() => assertValidProviderConfig({ apiKey: '' })).toThrow(BadRequestException);

    const provider = {
      findUnique: jest.fn(),
      create: jest.fn(),
    };
    const service = new ProvidersService(
      { provider, platformModel: {} } as unknown as PrismaService,
      {} as RedisService,
      {
        get: jest.fn((key: string, defaultValue: number) => key === 'PROVIDER_CONFIG_ENCRYPTION_KEY' ? secret : defaultValue),
      } as unknown as ConfigService,
    );

    await expect(
      service.createProvider({
        name: 'invalid-service-provider',
        apiFormat: 'openai_chat',
        config: { apiKey: '' },
      }),
    ).rejects.toThrow(BadRequestException);
    expect(provider.findUnique).not.toHaveBeenCalled();
    expect(provider.create).not.toHaveBeenCalled();
  });

  it('retains the stored key only when the endpoint and API format stay unchanged', async () => {
    const provider = {
      findUnique: jest.fn().mockResolvedValue({
        id: 'provider-1',
        name: 'example-provider',
        apiFormat: 'openai_chat',
        config: validProviderConfig,
      }),
      update: jest.fn().mockResolvedValue({ id: 'provider-1' }),
    };
    const service = new ProvidersService(
      { provider, platformModel: {} } as unknown as PrismaService,
      {} as RedisService,
      {
        get: jest.fn((key: string, defaultValue: number) => key === 'PROVIDER_CONFIG_ENCRYPTION_KEY' ? secret : defaultValue),
      } as unknown as ConfigService,
    );

    await service.updateProvider('provider-1', {
      config: {
        timeout: 60000,
      },
    });

    const firstConfig = provider.update.mock.calls[0][0].data.config;
    const crypto = new ProviderKeyCrypto(new ConfigService({ PROVIDER_CONFIG_ENCRYPTION_KEY: secret }));
    expect(firstConfig).toMatchObject({ baseUrl: validProviderConfig.baseUrl, timeout: 60000 });
    expect(firstConfig.apiKey).not.toBe(validProviderConfig.apiKey);
    expect(crypto.decrypt(firstConfig.apiKey)).toBe(validProviderConfig.apiKey);

    await expect(service.updateProvider('provider-1', {
      config: { baseUrl: 'https://other.example.com/v1' },
    })).rejects.toThrow('必须重新填写 API Key');
    await expect(service.updateProvider('provider-1', {
      apiFormat: 'anthropic_messages',
    })).rejects.toThrow('必须重新填写 API Key');
    expect(provider.update).toHaveBeenCalledTimes(1);

    await service.updateProvider('provider-1', {
      config: { baseUrl: 'https://other.example.com/v1', apiKey: 'new-key' },
    });
    const updatedConfig = provider.update.mock.calls[1][0].data.config;
    expect(updatedConfig.baseUrl).toBe('https://other.example.com/v1');
    expect(updatedConfig.apiKey).not.toBe('new-key');
    expect(crypto.decrypt(updatedConfig.apiKey)).toBe('new-key');
  });

  it('encrypts newly created keys and decrypts them only for upstream routing', async () => {
    const config = new ConfigService({ PROVIDER_CONFIG_ENCRYPTION_KEY: secret });
    const crypto = new ProviderKeyCrypto(config);
    const provider = { id: 'provider-1', name: 'example', isActive: true, config: validProviderConfig };
    const prisma = {
      provider: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async ({ data }) => ({ ...provider, ...data })),
      },
      platformModel: { findUnique: jest.fn() },
    };
    const redis = { get: jest.fn().mockResolvedValue(null), isRateLimited: jest.fn().mockResolvedValue(false) };
    const service = new ProvidersService(prisma as unknown as PrismaService, redis as unknown as RedisService, config);
    const created = await service.createProvider({ name: 'example', apiFormat: 'openai_chat', config: validProviderConfig });
    const stored = created.config as Record<string, string>;
    expect(stored.apiKey).not.toBe(validProviderConfig.apiKey);
    expect(crypto.decrypt(stored.apiKey)).toBe(validProviderConfig.apiKey);
    prisma.platformModel.findUnique.mockResolvedValue({
      isActive: true,
      upstreamModels: [{ id: 'upstream-1', providerId: provider.id, provider: created, priority: 1, weight: 1 }],
    });
    const resolved = await service.resolveUpstream('model');
    expect((resolved.provider.config as Record<string, string>).apiKey).toBe(validProviderConfig.apiKey);
    expect((resolved.upstreamModel.provider.config as Record<string, string>).apiKey).toBe(validProviderConfig.apiKey);
    expect(stored.apiKey).not.toBe(validProviderConfig.apiKey);
  });
});
