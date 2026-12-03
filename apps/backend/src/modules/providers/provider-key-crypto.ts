import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

const PREFIX = 'lumina:provider-key:v1:';

export class ProviderKeyCrypto {
  constructor(private readonly config: ConfigService) {}

  isEncrypted(value: string): boolean {
    return value.startsWith(PREFIX);
  }

  encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return PREFIX + [iv.toString('base64'), cipher.getAuthTag().toString('base64'), encrypted.toString('base64')].join('.');
  }

  decrypt(value: string): string {
    if (!this.isEncrypted(value)) return value;
    const parts = value.slice(PREFIX.length).split('.');
    if (parts.length !== 3 || parts.some((part) => !part)) throw new Error('供应商密钥密文格式不合法');
    const decipher = createDecipheriv('aes-256-gcm', this.key(), Buffer.from(parts[0], 'base64'));
    decipher.setAuthTag(Buffer.from(parts[1], 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64')), decipher.final()]).toString('utf8');
  }

  private key(): Buffer {
    const secret = this.config.get<string>('PROVIDER_CONFIG_ENCRYPTION_KEY')?.trim();
    if (!secret || secret.length < 32 || /change_this|your_jwt_secret/i.test(secret)) {
      throw new Error('PROVIDER_CONFIG_ENCRYPTION_KEY 须为至少32字符的独立随机密钥');
    }
    return createHash('sha256').update(secret, 'utf8').digest();
  }
}
