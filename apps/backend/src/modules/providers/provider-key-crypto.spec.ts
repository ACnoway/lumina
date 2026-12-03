import { ConfigService } from '@nestjs/config';
import { ProviderKeyCrypto } from './provider-key-crypto';

describe('provider API key encryption', () => {
  const crypto = new ProviderKeyCrypto(new ConfigService({ PROVIDER_CONFIG_ENCRYPTION_KEY: 'independent-secret-with-at-least-32-characters' }));

  it('encrypts with random nonces and reads legacy plaintext', () => {
    const first = crypto.encrypt('sk-example');
    const second = crypto.encrypt('sk-example');
    expect(first).not.toContain('sk-example');
    expect(first).not.toBe(second);
    expect(crypto.decrypt(first)).toBe('sk-example');
    expect(crypto.decrypt('legacy-key')).toBe('legacy-key');
  });

  it('rejects tampered ciphertext and incorrect keys', () => {
    const encrypted = crypto.encrypt('sk-example');
    const wrong = new ProviderKeyCrypto(new ConfigService({ PROVIDER_CONFIG_ENCRYPTION_KEY: 'other-independent-secret-at-least-32-characters' }));
    expect(() => wrong.decrypt(encrypted)).toThrow();
    const parts = encrypted.split('.');
    parts[1] = Buffer.alloc(16).toString('base64');
    expect(() => crypto.decrypt(parts.join('.'))).toThrow();
  });

  it('rejects missing encryption keys when writing secrets', () => {
    const missing = new ProviderKeyCrypto(new ConfigService({}));
    expect(() => missing.encrypt('sk-example')).toThrow('PROVIDER_CONFIG_ENCRYPTION_KEY');
  });
});
