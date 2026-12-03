import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Prisma, User, UserRole } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { normalizePhone } from '../auth/phone.util';

@Injectable()
export class UsersService implements OnModuleInit {
  private readonly logger = new Logger(UsersService.name);
  private readonly passwordHashRounds = 12;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /**
   * 若配置邮箱尚无账号，则初始化管理员账户；已有普通账号不会自动提权。
   *
   * 管理端仍可使用邮箱验证码登录，ADMIN_PASSWORD 作为账户初始化时的
   * 密码哈希同时支持密码登录。
   */
  async onModuleInit(): Promise<void> {
    const adminEmail = this.normalizeEmail(this.config.get<string>('ADMIN_EMAIL', ''));
    if (!adminEmail) {
      this.logger.warn('ADMIN_EMAIL 未配置，跳过管理员账户初始化');
      return;
    }

    const existing = await this.prisma.user.findUnique({
      where: { email: adminEmail },
    });

    if (!existing) {
      const adminPassword = this.config.get<string>('ADMIN_PASSWORD', '');
      const password = adminPassword ? await bcrypt.hash(adminPassword, 12) : undefined;

      await this.create({
        email: adminEmail,
        password,
        role: UserRole.ADMIN,
      });
      this.logger.log(`管理员账户已创建: ${adminEmail}`);
      return;
    }

    if (existing.role !== UserRole.ADMIN) {
      this.logger.warn(
        `ADMIN_EMAIL 已被普通账号占用，未自动提升权限；请通过受控的 admin:promote 命令处理: ${adminEmail}`,
      );
    }
  }

  /**
   * 根据 ID 查询用户
   */
  async findById(id: string): Promise<User | null> {
    return this.prisma.user.findUnique({
      where: { id },
    });
  }

  /**
   * 根据邮箱查询用户
   */
  async findByEmail(email: string): Promise<User | null> {
    return this.prisma.user.findUnique({
      where: { email },
    });
  }

  async findByPhone(phone: string): Promise<User | null> {
    return this.prisma.user.findUnique({
      where: { phone: normalizePhone(phone) },
    });
  }

  /**
   * 创建用户（同时创建钱包并赋予初始额度）
   */
  async create(data: {
    email?: string;
    phone?: string;
    phoneVerifiedAt?: Date;
    nickname?: string;
    avatar?: string;
    password?: string;
    role?: UserRole;
  }): Promise<User> {
    const initialBalance = parseFloat(this.config.get<string>('INITIAL_BALANCE', '0'));

    const account = data.email || data.phone || 'unknown';
    this.logger.log(`Creating user ${account} with initial photon balance ${initialBalance}`);

    // 使用事务确保用户和钱包同时创建
    const user = await this.prisma.user.create({
      data: {
        email: data.email,
        phone: data.phone ? normalizePhone(data.phone) : undefined,
        phoneVerifiedAt: data.phoneVerifiedAt,
        password: data.password,
        nickname: data.nickname,
        avatar: data.avatar,
        role: data.role ?? UserRole.USER,
        wallet: {
          create: {
            balance: initialBalance,
            transactions: {
              create: {
                type: 'RECHARGE',
                amount: initialBalance,
                balance: initialBalance,
                reason: '新用户注册赠送',
                idempotencyKey: `init:${account}:${Date.now()}`,
              },
            },
          },
        },
      },
    });

    this.logger.log(`User ${user.id} created successfully`);
    return user;
  }

  async bindPhone(userId: string, phone: string, sessionVersion: number): Promise<User> {
    const normalizedPhone = normalizePhone(phone);
    const current = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, status: true },
    });
    if (!current) throw new NotFoundException('用户不存在');
    if (current.status !== 'ACTIVE') throw new UnauthorizedException('当前账号不可执行此操作');

    try {
      const result = await this.prisma.user.updateMany({
        where: { id: userId, status: 'ACTIVE', sessionVersion },
        data: { phone: normalizedPhone, phoneVerifiedAt: new Date(), sessionVersion: { increment: 1 } },
      });
      if (result.count !== 1) throw new UnauthorizedException('账号状态已变化，请重新登录');
      const updated = await this.prisma.user.findUnique({ where: { id: userId } });
      if (!updated) throw new NotFoundException('用户不存在');
      return updated;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('该手机号已被使用');
      }
      throw error;
    }
  }

  /**
   * 修改当前用户密码。
   *
   * 只接收当前用户 ID，不允许调用方指定其他用户；修改前重新读取账号状态
   * 并校验旧密码，避免仅凭有效 JWT 就能直接覆盖密码。
   */
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    confirmPassword: string,
    sessionVersion: number,
  ): Promise<void> {
    if (newPassword !== confirmPassword) {
      throw new BadRequestException('两次输入的新密码不一致');
    }

    if (currentPassword === newPassword) {
      throw new BadRequestException('新密码不能与当前密码相同');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, password: true, status: true, sessionVersion: true },
    });

    if (!user) {
      throw new NotFoundException('用户不存在');
    }

    if (user.status !== 'ACTIVE') {
      throw new UnauthorizedException('当前账号不可执行此操作');
    }

    if (user.sessionVersion !== sessionVersion) {
      throw new UnauthorizedException('登录状态已失效，请重新登录');
    }

    if (!user.password) {
      throw new BadRequestException('当前账号尚未设置密码，暂时无法修改密码');
    }

    const passwordMatches = await bcrypt.compare(currentPassword, user.password);
    if (!passwordMatches) {
      throw new BadRequestException('当前密码错误');
    }

    const passwordHash = await bcrypt.hash(newPassword, this.passwordHashRounds);
    const result = await this.prisma.user.updateMany({
      where: {
        id: user.id,
        password: user.password,
        status: 'ACTIVE',
        sessionVersion,
      },
      data: { password: passwordHash, sessionVersion: { increment: 1 } },
    });

    if (result.count !== 1) {
      throw new BadRequestException('账号状态已变化，请重新验证后再试');
    }

    this.logger.log(`用户密码已更新: ${user.id}`);
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  /**
   * 获取用户及其钱包信息
   */
  async findByIdWithWallet(
    id: string,
  ): Promise<(User & { wallet: { id: string; balance: any } | null }) | null> {
    return this.prisma.user.findUnique({
      where: { id },
      include: {
        wallet: true,
      },
    });
  }
}
