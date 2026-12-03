import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { User } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import * as nodemailer from 'nodemailer';
import { RedisService } from '../../redis/redis.service';
import { UsersService } from '../users/users.service';
import { SmsChannelService } from '../sms/services/sms-channel.service';
import { SmsChannelError, SmsErrorCode } from '../sms/core/sms.errors';
import { AuthService } from './auth.service';

jest.mock('nodemailer', () => ({
  createTransport: jest.fn(),
}));

class InMemoryAuthRedis {
  private readonly values = new Map<string, string>();
  private readonly expiresAt = new Map<string, number>();
  isRateLimited = jest.fn().mockResolvedValue(false);

  async get(key: string): Promise<string | null> {
    this.removeIfExpired(key);
    return this.values.get(key) || null;
  }

  async set(key: string, value: string, ttl?: number): Promise<void> {
    this.values.set(key, value);
    if (ttl) this.expiresAt.set(key, Date.now() + ttl * 1000);
  }

  async setNX(key: string, value: string, ttl?: number): Promise<boolean> {
    this.removeIfExpired(key);
    if (this.values.has(key)) return false;

    await this.set(key, value, ttl);
    return true;
  }

  async del(key: string): Promise<void> {
    this.values.delete(key);
    this.expiresAt.delete(key);
  }

  async ttl(key: string): Promise<number> {
    this.removeIfExpired(key);
    const expiresAt = this.expiresAt.get(key);
    if (!this.values.has(key) || expiresAt === undefined) return -2;
    return Math.ceil((expiresAt - Date.now()) / 1000);
  }

  async consumeVerificationCode(
    key: string,
    expected: string,
  ): Promise<'matched' | 'mismatch' | 'missing'> {
    const stored = await this.get(key);
    if (!stored) return 'missing';
    const [code, previousFailures] = stored.split(':');
    if (code === expected) {
      await this.del(key);
      return 'matched';
    }
    const failures = Number(previousFailures || 0) + 1;
    if (failures >= 5) await this.del(key);
    else this.values.set(key, `${code}:${failures}`);
    return 'mismatch';
  }

  private removeIfExpired(key: string): void {
    const expiresAt = this.expiresAt.get(key);
    if (expiresAt !== undefined && expiresAt <= Date.now()) {
      this.values.delete(key);
      this.expiresAt.delete(key);
    }
  }
}

function createUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    email: 'user@example.com',
    phone: null,
    phoneVerifiedAt: null,
    password: null,
    sessionVersion: 0,
    nickname: null,
    avatar: null,
    role: 'USER',
    status: 'ACTIVE',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function createService(existingUser: User | null = null) {
  const redis = new InMemoryAuthRedis();
  const sendMail = jest.fn().mockResolvedValue({ messageId: 'message-1' });
  const createTransport = nodemailer.createTransport as jest.Mock;
  createTransport.mockReturnValue({ sendMail });

  const config = {
    get: jest.fn((key: string, fallback?: unknown) => {
      const values: Record<string, unknown> = {
        SMTP_HOST: 'smtp.test.local',
        SMTP_PORT: 2525,
        SMTP_SECURE: 'false',
        SMTP_USER: 'test-user',
        SMTP_PASSWORD: 'test-password',
        SMTP_FROM: 'Lumina <no-reply@test.local>',
      };
      return values[key] ?? fallback;
    }),
  } as unknown as ConfigService;

  const users = {
    findByEmail: jest.fn().mockResolvedValue(existingUser),
    findByPhone: jest.fn().mockResolvedValue(existingUser),
    bindPhone: jest.fn().mockResolvedValue(existingUser),
    create: jest.fn().mockImplementation(async (data: Partial<User>) =>
      createUser({
        email: data.email,
        phone: data.phone,
        phoneVerifiedAt: data.phoneVerifiedAt,
        nickname: data.nickname ?? null,
        password: data.password ?? null,
      }),
    ),
  } as unknown as UsersService;

  const jwt = {
    sign: jest.fn().mockReturnValue('jwt-token'),
  } as unknown as JwtService;
  const smsChannels = { sendVerificationCode: jest.fn().mockResolvedValue(undefined) };

  return {
    service: new AuthService(redis as unknown as RedisService, users, jwt, config, smsChannels as unknown as SmsChannelService),
    redis,
    sendMail,
    users,
    jwt,
    smsChannels,
  };
}

describe('AuthService verification codes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('normalizes registration email and stores a purpose-scoped code after delivery', async () => {
    const store = createService();

    await store.service.sendCode('  User@Example.COM ', 'register');

    expect(store.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'user@example.com',
        subject: '【Lumina】注册验证码',
      }),
    );
    await expect(store.redis.get('auth:code:register:user@example.com')).resolves.toMatch(/^\d{6}$/);
    await expect(store.redis.ttl('auth:code:register:user@example.com')).resolves.toBe(300);
    await expect(store.redis.ttl('auth:code:cooldown:register:user@example.com')).resolves.toBe(60);
  });

  it('stores a six-digit SMS registration code for five minutes only after delivery', async () => {
    const store = createService();
    await store.service.sendSmsCode('13800000000', 'register', '192.0.2.10');

    const code = await store.redis.get('auth:sms:code:register:+8613800000000');
    expect(code).toMatch(/^\d{6}$/);
    expect(store.smsChannels.sendVerificationCode).toHaveBeenCalledWith('+8613800000000', code, 'register');
    await expect(store.redis.ttl('auth:sms:code:register:+8613800000000')).resolves.toBe(300);
    expect(store.redis.isRateLimited).toHaveBeenCalledWith('auth:sms:rate:ip:192.0.2.10', 30, 3600);
  });

  it.each([
    [SmsErrorCode.TEMPLATE_MISMATCH, 'SMS_CONFIG_INVALID'],
    [SmsErrorCode.CHANNEL_REQUEST_FAILED, 'SMS_UNAVAILABLE'],
  ])('clears failed SMS state and allows retry after %s', async (providerCode, responseCode) => {
    const store = createService();
    store.smsChannels.sendVerificationCode.mockRejectedValueOnce(new SmsChannelError(providerCode, 'provider-only diagnostics'));
    await expect(store.service.sendSmsCode('13800000000', 'register', '192.0.2.10')).rejects.toMatchObject({
      status: 503,
      response: { code: responseCode },
    });
    await expect(store.redis.get('auth:sms:code:register:+8613800000000')).resolves.toBeNull();
    await expect(store.redis.get('auth:sms:cooldown:register:+8613800000000')).resolves.toBeNull();

    await store.service.sendSmsCode('13800000000', 'register', '192.0.2.10');
    expect(store.smsChannels.sendVerificationCode).toHaveBeenCalledTimes(2);
    await expect(store.redis.get('auth:sms:code:register:+8613800000000')).resolves.toMatch(/^\d{6}$/);
  });

  it('only sends login codes to existing users', async () => {
    const unknownUser = createService();
    await expect(unknownUser.service.sendCode('user@example.com', 'login')).resolves.toBeUndefined();
    expect(unknownUser.sendMail).not.toHaveBeenCalled();

    const existingUser = createService(createUser());
    await expect(existingUser.service.sendCode('user@example.com', 'login')).resolves.toBeUndefined();
  });

  it('returns the same response without sending registration codes to existing users', async () => {
    const store = createService(createUser());

    await expect(store.service.sendCode('user@example.com', 'register')).resolves.toBeUndefined();
    expect(store.sendMail).not.toHaveBeenCalled();
  });

  it('does not disclose delivery failure and retains the same cooldown', async () => {
    const store = createService();
    store.sendMail.mockRejectedValueOnce(new Error('SMTP unavailable'));

    await expect(store.service.sendCode('user@example.com', 'register')).resolves.toBeUndefined();

    await expect(store.redis.get('auth:code:register:user@example.com')).resolves.toBeNull();
    await expect(store.redis.get('auth:code:cooldown:register:user@example.com')).resolves.toBe('1');

    await expect(store.service.sendCode('user@example.com', 'register')).rejects.toThrow('验证码已发送');
    expect(store.sendMail).toHaveBeenCalledTimes(1);
  });

  it('limits email requests by source and globally before sending', async () => {
    const store = createService();
    store.redis.isRateLimited.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(store.service.sendCode('user@example.com', 'register', '192.0.2.10')).rejects.toThrow('请求过于频繁');
    expect(store.redis.isRateLimited).toHaveBeenNthCalledWith(1, 'auth:email:rate:ip:192.0.2.10', 20, 3600);
    expect(store.redis.isRateLimited).toHaveBeenNthCalledWith(2, 'auth:email:rate:global', 500, 3600);
    expect(store.sendMail).not.toHaveBeenCalled();
  });

  it('enforces a 60-second cooldown without sending another email', async () => {
    const store = createService();

    await store.service.sendCode('user@example.com', 'register');
    await expect(store.service.sendCode('USER@example.com', 'register')).rejects.toThrow(
      '验证码已发送，请在 60 秒后重试',
    );

    expect(store.sendMail).toHaveBeenCalledTimes(1);
  });
});

describe('AuthService login and registration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('logs an existing user in with a one-time code', async () => {
    const store = createService(createUser());
    await store.redis.set('auth:code:login:user@example.com', '123456', 300);

    const result = await store.service.login(' User@Example.COM ', '123456');

    expect(result.accessToken).toBe('jwt-token');
    expect(store.jwt.sign).toHaveBeenCalledWith({
      sub: 'user-1',
      sessionVersion: 0,
      email: 'user@example.com',
    });
    await expect(store.redis.get('auth:code:login:user@example.com')).resolves.toBeNull();
    await expect(store.service.login('user@example.com', '123456')).rejects.toThrow(
      new UnauthorizedException('验证码错误或已过期'),
    );
  });

  it('allows a correct code after an incorrect attempt, and consumes it once', async () => {
    const store = createService(createUser());
    await store.redis.set('auth:code:login:user@example.com', '123456', 300);

    await expect(store.service.login('user@example.com', '654321')).rejects.toThrow(
      new UnauthorizedException('验证码错误或已过期'),
    );
    await expect(store.redis.get('auth:code:login:user@example.com')).resolves.toBe('123456:1');
    await expect(store.service.login('user@example.com', '123456')).resolves.toMatchObject({ accessToken: 'jwt-token' });
    await expect(store.service.login('user@example.com', '123456')).rejects.toThrow('验证码错误或已过期');
  });

  it('invalidates a code after five wrong attempts', async () => {
    const store = createService(createUser());
    await store.redis.set('auth:code:login:user@example.com', '123456', 300);
    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(store.service.login('user@example.com', '654321')).rejects.toThrow('验证码错误或已过期');
    }
    await expect(store.service.login('user@example.com', '123456')).rejects.toThrow('验证码错误或已过期');
  });

  it('does not auto-create a user when a login code is presented', async () => {
    const store = createService();
    await store.redis.set('auth:code:login:user@example.com', '123456', 300);

    await expect(store.service.login('user@example.com', '123456')).rejects.toThrow(
      new BadRequestException('该邮箱尚未注册，请先注册'),
    );
    expect(store.users.create).not.toHaveBeenCalled();
  });

  it('registers with a verified code and stores only a password hash', async () => {
    const store = createService();
    await store.redis.set('auth:code:register:user@example.com', '123456', 300);

    const result = await store.service.register({
      email: ' User@Example.COM ',
      code: '123456',
      password: 'Password1',
      confirmPassword: 'Password1',
      nickname: ' Lumina User ',
    });

    expect(result.accessToken).toBe('jwt-token');
    expect(store.users.create).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'user@example.com',
        nickname: 'Lumina User',
        password: expect.any(String),
      }),
    );
    const password = (store.users.create as jest.Mock).mock.calls[0][0].password;
    expect(password).not.toBe('Password1');
    await expect(bcrypt.compare('Password1', password)).resolves.toBe(true);
  });

  it('does not attach an unverified email during SMS registration', async () => {
    const store = createService();
    await store.redis.set('auth:sms:code:register:+8613800000000', '123456', 300);

    await store.service.register({
      email: 'victim@example.com',
      phone: '13800000000',
      verificationMethod: 'sms',
      code: '123456',
      password: 'Password1',
      confirmPassword: 'Password1',
    });

    expect(store.users.create).toHaveBeenCalledWith(expect.objectContaining({
      email: undefined,
      phone: '+8613800000000',
      phoneVerifiedAt: expect.any(Date),
    }));
    expect(store.users.findByEmail).not.toHaveBeenCalled();
  });

  it('does not attach an unverified phone during email registration', async () => {
    const store = createService();
    await store.redis.set('auth:code:register:user@example.com', '123456', 300);

    await store.service.register({
      email: 'user@example.com',
      phone: '13800000000',
      verificationMethod: 'email',
      code: '123456',
      password: 'Password1',
      confirmPassword: 'Password1',
    });

    expect(store.users.create).toHaveBeenCalledWith(expect.objectContaining({
      email: 'user@example.com',
      phone: undefined,
      phoneVerifiedAt: undefined,
    }));
    expect(store.users.findByPhone).not.toHaveBeenCalled();
  });

  it('rejects registration when passwords do not match', async () => {
    const store = createService();

    await expect(
      store.service.register({
        email: 'user@example.com',
        code: '123456',
        password: 'Password1',
        confirmPassword: 'Password2',
      }),
    ).rejects.toThrow(new BadRequestException('两次输入的密码不一致'));
    expect(store.users.create).not.toHaveBeenCalled();
  });

  it('supports password login for registered password users', async () => {
    const password = await bcrypt.hash('Password1', 4);
    const store = createService(createUser({ password }));

    await expect(store.service.passwordLogin('USER@example.com', 'Password1')).resolves.toEqual(
      expect.objectContaining({ accessToken: 'jwt-token' }),
    );
    await expect(store.service.passwordLogin('user@example.com', 'wrong-password')).rejects.toThrow(
      new UnauthorizedException('邮箱或密码错误'),
    );
  });

  it('limits password attempts by client IP and normalized account', async () => {
    const store = createService();
    store.redis.isRateLimited.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(store.service.passwordLogin('USER@example.com', 'wrong', '192.0.2.10')).rejects.toThrow('请求过于频繁');
    expect(store.redis.isRateLimited).toHaveBeenNthCalledWith(1, 'auth:password:rate:ip:192.0.2.10', 50, 900);
    expect(store.redis.isRateLimited).toHaveBeenNthCalledWith(2, expect.stringMatching(/^auth:password:rate:account:[a-f0-9]{64}$/), 10, 900);
    expect(store.users.findByEmail).not.toHaveBeenCalled();
  });

  it('requires existing credentials and passes the current version when binding a new phone', async () => {
    const password = await bcrypt.hash('Password1', 4);
    const user = createUser({ password, sessionVersion: 2 });
    const store = createService(user);
    await store.redis.set('auth:sms:code:bind:+8613800000000', '123456', 300);
    await expect(store.service.bindPhone(user, '13800000000', '123456', 'password', 'wrong', undefined, '192.0.2.10'))
      .rejects.toThrow('当前密码错误');
    expect(store.users.bindPhone).not.toHaveBeenCalled();
    await store.service.bindPhone(user, '13800000000', '123456', 'password', 'Password1', undefined, '192.0.2.10');
    expect(store.users.bindPhone).toHaveBeenCalledWith(user.id, '+8613800000000', 2);
  });

  it('allows passwordless accounts to reauthenticate using an existing email code', async () => {
    const user = createUser();
    const store = createService(user);
    await store.redis.set('auth:code:login:user@example.com', '654321', 300);
    await store.redis.set('auth:sms:code:bind:+8613800000000', '123456', 300);
    await store.service.bindPhone(user, '13800000000', '123456', 'email', undefined, '654321', '192.0.2.10');
    expect(store.users.bindPhone).toHaveBeenCalledWith(user.id, '+8613800000000', 0);
    await expect(store.redis.get('auth:code:login:user@example.com')).resolves.toBeNull();
  });

  it('sends reauthentication codes only to an existing verified account destination', async () => {
    const user = createUser({ email: null, phone: '+8613900000000', phoneVerifiedAt: new Date() });
    const store = createService(user);
    await store.service.sendReauthCode(user, 'sms', '192.0.2.10');
    expect(store.smsChannels.sendVerificationCode).toHaveBeenCalledWith('+8613900000000', expect.any(String), 'login');
    await expect(store.service.sendReauthCode({ ...user, phoneVerifiedAt: null }, 'sms', '192.0.2.10'))
      .rejects.toThrow('没有可用的对应验证方式');
  });

  it('allows a verified old phone to reauthenticate a new phone', async () => {
    const user = createUser({ email: null, phone: '+8613900000000', phoneVerifiedAt: new Date() });
    const store = createService(user);
    await store.redis.set('auth:sms:code:login:+8613900000000', '654321', 300);
    await store.redis.set('auth:sms:code:bind:+8613800000000', '123456', 300);
    await store.service.bindPhone(user, '13800000000', '123456', 'sms', undefined, '654321', '192.0.2.10');
    expect(store.users.bindPhone).toHaveBeenCalledWith(user.id, '+8613800000000', 0);
  });

  it('rejects a wrong identity code without treating the session as expired', async () => {
    const user = createUser();
    const store = createService(user);
    await store.redis.set('auth:code:login:user@example.com', '654321', 300);
    await expect(store.service.bindPhone(user, '13800000000', '123456', 'email', undefined, '000000', '192.0.2.10'))
      .rejects.toMatchObject({ status: 400 });
    expect(store.users.bindPhone).not.toHaveBeenCalled();
  });
});
