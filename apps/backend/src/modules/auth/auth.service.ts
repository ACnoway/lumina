import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import * as bcrypt from 'bcrypt';
import { Prisma, User } from '@prisma/client';
import { createHash, randomInt } from 'crypto';
import { RedisService } from '../../redis/redis.service';
import { UsersService } from '../users/users.service';
import { SmsChannelService } from '../sms/services/sms-channel.service';
import { SmsChannelError, SmsErrorCode } from '../sms/core/sms.errors';
import {
  AuthCodePurpose,
  IP_RATE_LIMIT,
  IP_RATE_LIMIT_TTL_SECONDS,
  PHONE_RATE_LIMIT,
  PHONE_RATE_LIMIT_TTL_SECONDS,
  SEND_COOLDOWN_TTL_SECONDS,
  VERIFICATION_CODE_LENGTH,
  VERIFICATION_CODE_TTL_SECONDS,
  getEmailCodeKey,
  getEmailCooldownKey,
  getSmsCodeKey,
  getSmsCooldownKey,
  getSmsIpRateKey,
  getSmsPhoneRateKey,
} from './auth.constants';
import { isValidPhone, normalizePhone } from './phone.util';

const BCRYPT_ROUNDS = 12;

function parseBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0' || normalized === '') return false;
  }
  return fallback;
}

type AuthTarget = { type: 'email'; value: string } | { type: 'phone'; value: string };

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly transporter: nodemailer.Transporter;

  constructor(
    private readonly redis: RedisService,
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
    @Optional() private readonly smsChannels?: SmsChannelService,
  ) {
    const smtpUser = this.config.get<string>('SMTP_USER')?.trim();
    const smtpPassword = this.config.get<string>('SMTP_PASSWORD');
    this.transporter = nodemailer.createTransport({
      host: this.config.get<string>('SMTP_HOST'),
      port: this.config.get<number>('SMTP_PORT', 587),
      secure: parseBoolean(this.config.get('SMTP_SECURE', false), false),
      ...(smtpUser && smtpPassword ? { auth: { user: smtpUser, pass: smtpPassword } } : {}),
    });
  }

  private generateCode(): string {
    return randomInt(10 ** (VERIFICATION_CODE_LENGTH - 1), 10 ** VERIFICATION_CODE_LENGTH).toString();
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  private getEmailTarget(email: string): string {
    const normalized = this.normalizeEmail(email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      throw new BadRequestException('请输入有效的邮箱地址');
    }
    return normalized;
  }

  private resolveTarget(input: { email?: string; phone?: string; account?: string }): AuthTarget {
    const raw = input.account?.trim() || input.email?.trim() || input.phone?.trim();
    if (!raw) throw new BadRequestException('请输入邮箱或手机号');
    if (raw.includes('@')) return { type: 'email', value: this.getEmailTarget(raw) };
    const phone = normalizePhone(raw);
    if (!isValidPhone(phone)) throw new BadRequestException('请输入有效的手机号');
    return { type: 'phone', value: phone };
  }

  private async reserveSendCooldown(key: string): Promise<number | null> {
    if (await this.redis.setNX(key, '1', SEND_COOLDOWN_TTL_SECONDS)) return null;
    let ttl = await this.redis.ttl(key);
    if (ttl <= 0 && await this.redis.setNX(key, '1', SEND_COOLDOWN_TTL_SECONDS)) return null;
    if (ttl <= 0) ttl = await this.redis.ttl(key);
    return Math.max(1, ttl);
  }

  private async clearSendState(codeKey: string, cooldownKey: string): Promise<void> {
    await Promise.allSettled([this.redis.del(codeKey), this.redis.del(cooldownKey)]);
  }

  private async sendEmailCode(email: string, purpose: AuthCodePurpose, ip: string): Promise<void> {
    const normalizedEmail = this.getEmailTarget(email);
    if (await this.redis.isRateLimited(`auth:email:rate:ip:${ip || 'unknown'}`, 20, 3600)) {
      throw new BadRequestException('请求过于频繁，请稍后再试');
    }

    const codeKey = getEmailCodeKey(normalizedEmail, purpose);
    const cooldownKey = getEmailCooldownKey(normalizedEmail, purpose);
    const retryAfterSeconds = await this.reserveSendCooldown(cooldownKey);
    if (retryAfterSeconds !== null) throw new BadRequestException(`验证码已发送，请在 ${retryAfterSeconds} 秒后重试`);
    if (await this.redis.isRateLimited('auth:email:rate:global', 500, 3600)) {
      throw new BadRequestException('请求过于频繁，请稍后再试');
    }

    const existingUser = await this.usersService.findByEmail(normalizedEmail);
    if ((purpose === 'register' && existingUser) || (purpose === 'login' && !existingUser)) return;

    const code = this.generateCode();
    try {
      await this.transporter.sendMail({
        from: this.config.get<string>('SMTP_FROM'),
        to: normalizedEmail,
        subject: purpose === 'register' ? '【Lumina】注册验证码' : purpose === 'bind' ? '【Lumina】绑定验证邮箱验证码' : '【Lumina】登录验证码',
        html: `<div style="font-family:Arial,sans-serif;padding:20px"><h2>Lumina 验证码</h2><p>验证码为：</p><div style="font-size:32px;font-weight:bold;color:#C4612F;letter-spacing:8px;margin:20px 0">${code}</div><p style="color:#666">验证码5分钟内有效，请勿泄露给他人。</p></div>`,
      });
      await this.redis.set(codeKey, code, VERIFICATION_CODE_TTL_SECONDS);
      this.logger.log(`Verification email sent to ${normalizedEmail}`);
    } catch (error) {
      await this.redis.del(codeKey);
      this.logger.error(`Failed to send verification email: ${String(error)}`);
    }
  }

  /** Legacy-compatible email verification-code endpoint. */
  async sendCode(email: string, purpose: AuthCodePurpose = 'login', ip = 'unknown'): Promise<void> {
    return this.sendEmailCode(email, purpose, ip);
  }

  async sendSmsCode(phone: string, purpose: AuthCodePurpose = 'login', ip = 'unknown', ownerId?: string): Promise<void> {
    const normalizedPhone = normalizePhone(phone);
    if (!isValidPhone(normalizedPhone)) throw new BadRequestException('请输入有效的手机号');
    if (await this.redis.isRateLimited(getSmsPhoneRateKey(normalizedPhone), PHONE_RATE_LIMIT, PHONE_RATE_LIMIT_TTL_SECONDS)) {
      throw new BadRequestException('该手机号发送次数过多，请稍后再试');
    }
    if (await this.redis.isRateLimited(getSmsIpRateKey(ip || 'unknown'), IP_RATE_LIMIT, IP_RATE_LIMIT_TTL_SECONDS)) {
      throw new BadRequestException('请求过于频繁，请稍后再试');
    }

    const existingUser = await this.usersService.findByPhone(normalizedPhone);
    if (purpose === 'register' && existingUser) throw new ConflictException('该手机号已注册，请直接登录');
    if (purpose === 'bind' && existingUser && existingUser.id !== ownerId) throw new ConflictException('该手机号已被使用');
    // Login intentionally returns generic success for unknown phone numbers.
    if (purpose === 'login' && (!existingUser || !existingUser.phoneVerifiedAt)) return;
    if (!this.smsChannels) throw new BadRequestException('短信服务尚未配置，请联系管理员');

    const codeKey = getSmsCodeKey(normalizedPhone, purpose);
    const cooldownKey = getSmsCooldownKey(normalizedPhone, purpose);
    const retryAfterSeconds = await this.reserveSendCooldown(cooldownKey);
    if (retryAfterSeconds !== null) throw new BadRequestException(`验证码已发送，请在 ${retryAfterSeconds} 秒后重试`);
    const code = this.generateCode();
    try {
      await this.smsChannels.sendVerificationCode(normalizedPhone, code, purpose);
      await this.redis.set(codeKey, code, VERIFICATION_CODE_TTL_SECONDS);
      this.logger.log(`Verification SMS sent to ${normalizedPhone.slice(0, 3)}****${normalizedPhone.slice(-4)}`);
    } catch (error) {
      await this.clearSendState(codeKey, cooldownKey);
      this.logger.error(`Failed to send verification SMS: ${String(error)}`);
      const templateMismatch = error instanceof SmsChannelError
        && (error.code === SmsErrorCode.TEMPLATE_MISMATCH || error.code === SmsErrorCode.INVALID_CHANNEL_CONFIG);
      throw new ServiceUnavailableException({
        code: templateMismatch ? 'SMS_CONFIG_INVALID' : 'SMS_UNAVAILABLE',
        message: templateMismatch ? '短信模板配置有误，请联系管理员' : '短信服务暂不可用，请稍后重试',
      });
    }
  }

  private async verifyCode(key: string, code: string): Promise<void> {
    const result = await this.redis.consumeVerificationCode(key, code);
    if (result !== 'matched') throw new UnauthorizedException('验证码错误或已过期');
  }

  async verifySmsCode(phone: string, code: string, purpose: AuthCodePurpose): Promise<void> {
    await this.verifyCode(getSmsCodeKey(normalizePhone(phone), purpose), code);
  }

  private ensureActive(user: User): void {
    if (user.status !== 'ACTIVE') throw new UnauthorizedException('账号已被停用');
  }

  private issueToken(user: User): { accessToken: string; user: User } {
    this.ensureActive(user);
    const payload: { sub: string; sessionVersion: number; email?: string; phone?: string } = {
      sub: user.id,
      sessionVersion: user.sessionVersion,
    };
    if (user.email) payload.email = user.email;
    if (user.phone) payload.phone = user.phone;
    return { accessToken: this.jwtService.sign(payload), user };
  }

  private async findByTarget(target: AuthTarget): Promise<User | null> {
    return target.type === 'email'
      ? this.usersService.findByEmail(target.value)
      : this.usersService.findByPhone(target.value);
  }

  async login(account: string, code: string): Promise<{ accessToken: string; user: User }> {
    const target = this.resolveTarget({ account });
    if (target.type === 'email') await this.verifyCode(getEmailCodeKey(target.value, 'login'), code);
    else await this.verifySmsCode(target.value, code, 'login');
    const user = await this.findByTarget(target);
    if (!user) {
      throw new BadRequestException(target.type === 'email' ? '该邮箱尚未注册，请先注册' : '该账号尚未注册，请先注册');
    }
    if (target.type === 'phone' && !user.phoneVerifiedAt) throw new BadRequestException('手机号尚未验证，请先绑定');
    return this.issueToken(user);
  }

  async passwordLogin(account: string, password: string, ip = 'unknown'): Promise<{ accessToken: string; user: User }> {
    const target = this.resolveTarget({ account });
    const accountHash = createHash('sha256').update(`${target.type}:${target.value}`).digest('hex');
    if (await this.redis.isRateLimited(`auth:password:rate:ip:${ip || 'unknown'}`, 50, 900) ||
        await this.redis.isRateLimited(`auth:password:rate:account:${accountHash}`, 10, 900)) {
      throw new BadRequestException('请求过于频繁，请稍后再试');
    }
    const user = await this.findByTarget(target);
    if (!user?.password || !(await bcrypt.compare(password, user.password))) throw new UnauthorizedException('邮箱或密码错误');
    return this.issueToken(user);
  }

  async register(data: {
    email?: string;
    phone?: string;
    verificationMethod?: 'email' | 'sms';
    code: string;
    password: string;
    confirmPassword: string;
    nickname?: string;
  }): Promise<{ accessToken: string; user: User }> {
    if (data.password !== data.confirmPassword) throw new BadRequestException('两次输入的密码不一致');
    const email = data.email?.trim() ? this.getEmailTarget(data.email) : undefined;
    const phone = data.phone?.trim() ? normalizePhone(data.phone) : undefined;
    const method = data.verificationMethod ?? (email ? 'email' : 'sms');
    let verifiedEmail: string | undefined;
    let verifiedPhone: string | undefined;
    if (method === 'email') {
      if (!email) throw new BadRequestException('邮箱注册需要填写邮箱');
      await this.verifyCode(getEmailCodeKey(email, 'register'), data.code);
      verifiedEmail = email;
    } else {
      if (!phone) throw new BadRequestException('短信注册需要填写手机号');
      if (!isValidPhone(phone)) throw new BadRequestException('请输入有效的手机号');
      await this.verifySmsCode(phone, data.code, 'register');
      verifiedPhone = phone;
    }

    const [existingEmail, existingPhone] = await Promise.all([
      verifiedEmail ? this.usersService.findByEmail(verifiedEmail) : Promise.resolve(null),
      verifiedPhone ? this.usersService.findByPhone(verifiedPhone) : Promise.resolve(null),
    ]);
    if (existingEmail || existingPhone) throw new ConflictException('邮箱或手机号已注册，请直接登录');

    const passwordHash = await bcrypt.hash(data.password, BCRYPT_ROUNDS);
    try {
      const user = await this.usersService.create({
        email: verifiedEmail,
        phone: verifiedPhone,
        phoneVerifiedAt: verifiedPhone ? new Date() : undefined,
        nickname: data.nickname?.trim() || undefined,
        password: passwordHash,
      });
      return this.issueToken(user);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('邮箱或手机号已注册，请直接登录');
      throw error;
    }
  }

  async sendReauthCode(user: User, method: 'email' | 'sms', ip: string): Promise<void> {
    if (method === 'email' && user.email) return this.sendCode(user.email, 'login', ip);
    if (method === 'sms' && user.phone && user.phoneVerifiedAt) return this.sendSmsCode(user.phone, 'login', ip);
    throw new BadRequestException('该账号没有可用的对应验证方式');
  }

  async bindPhone(
    user: User,
    phone: string,
    code: string,
    method: 'password' | 'email' | 'sms',
    currentPassword: string | undefined,
    reauthCode: string | undefined,
    ip: string,
  ): Promise<User> {
    if (await this.redis.isRateLimited(`auth:reauth:ip:${ip || 'unknown'}`, 50, 900) ||
        await this.redis.isRateLimited(`auth:reauth:user:${user.id}`, 10, 900)) {
      throw new BadRequestException('请求过于频繁，请稍后再试');
    }
    try {
      if (method === 'password') {
        if (!user.password || !currentPassword || !(await bcrypt.compare(currentPassword, user.password))) {
          throw new BadRequestException('当前密码错误或账号未设置密码');
        }
      } else if (method === 'email' && user.email && reauthCode) {
        await this.verifyCode(getEmailCodeKey(this.getEmailTarget(user.email), 'login'), reauthCode);
      } else if (method === 'sms' && user.phone && user.phoneVerifiedAt && reauthCode) {
        await this.verifySmsCode(user.phone, reauthCode, 'login');
      } else {
        throw new BadRequestException('该账号没有可用的对应验证方式');
      }
      const normalized = normalizePhone(phone);
      await this.verifySmsCode(normalized, code, 'bind');
      return await this.usersService.bindPhone(user.id, normalized, user.sessionVersion);
    } catch (error) {
      if (error instanceof UnauthorizedException && error.message === '验证码错误或已过期') {
        throw new BadRequestException('验证码错误或已过期');
      }
      throw error;
    }
  }

  async validateUser(userId: string): Promise<User | null> {
    return this.usersService.findById(userId);
  }
}
