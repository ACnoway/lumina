import {
  Controller,
  Post,
  Body,
  Get,
  UseGuards,
  Logger,
  HttpCode,
  HttpStatus,
  Patch,
  Req,
  BadRequestException,
} from '@nestjs/common';
import { Request } from 'express';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { CurrentUser } from './decorators/current-user.decorator';
import { User } from '@prisma/client';
import { LoginResponse, UserInfo } from '@lumina/shared';
import { BindPhoneDto, BindPhoneSendCodeDto, LoginDto, PasswordLoginDto, RegisterDto, SendCodeDto, SendReauthCodeDto } from './dto/auth.dto';
import { toUserInfo } from './user-info';

@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(private readonly authService: AuthService) {}

  /**
   * 发送验证码
   */
  @Post('send-code')
  @HttpCode(HttpStatus.OK)
  async sendCode(@Body() dto: SendCodeDto, @Req() request: Request): Promise<{ message: string }> {
    const phone = dto.phone?.trim();
    const account = dto.account?.trim();
    if (phone || (account && !account.includes('@'))) {
      await this.authService.sendSmsCode(this.requireAccount(phone, account), 'login', request.ip);
      return { message: '如果账号存在，验证码将发送到对应手机号' };
    }
    await this.authService.sendCode(this.requireAccount(dto.email, account), 'login', request.ip);
    return { message: '如果账号符合条件，验证码将发送到对应邮箱' };
  }

  /**
   * 发送注册验证码
   */
  @Post('register/send-code')
  @HttpCode(HttpStatus.OK)
  async sendRegisterCode(@Body() dto: SendCodeDto, @Req() request: Request): Promise<{ message: string }> {
    const phone = dto.phone?.trim();
    const account = dto.account?.trim();
    if (phone || (account && !account.includes('@'))) {
      await this.authService.sendSmsCode(this.requireAccount(phone, account), 'register', request.ip);
      return { message: '注册短信验证码已发送' };
    }
    await this.authService.sendCode(this.requireAccount(dto.email, account), 'register', request.ip);
    return { message: '如果账号符合条件，验证码将发送到对应邮箱' };
  }

  /**
   * 验证码登录
   */
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() dto: LoginDto): Promise<LoginResponse> {
    const account = this.requireAccount(dto.account, dto.email, dto.phone);
    const { accessToken, user } = await this.authService.login(account, dto.code);

    return this.toLoginResponse(accessToken, user);
  }

  /**
   * 密码登录
   */
  @Post('password-login')
  @HttpCode(HttpStatus.OK)
  async passwordLogin(@Body() dto: PasswordLoginDto, @Req() request: Request): Promise<LoginResponse> {
    const account = this.requireAccount(dto.account, dto.email, dto.phone);
    const { accessToken, user } = await this.authService.passwordLogin(account, dto.password, request.ip);

    return this.toLoginResponse(accessToken, user);
  }

  /**
   * 注册
   */
  @Post('register')
  @HttpCode(HttpStatus.OK)
  async register(@Body() dto: RegisterDto): Promise<LoginResponse> {
    const { accessToken, user } = await this.authService.register(dto);

    return this.toLoginResponse(accessToken, user);
  }

  private toLoginResponse(accessToken: string, user: User): LoginResponse {
    const userInfo: UserInfo = toUserInfo(user);

    return {
      accessToken,
      user: userInfo,
    };
  }

  private requireAccount(...values: Array<string | undefined>): string {
    const account = values.map((value) => value?.trim()).find((value) => value);
    if (!account) throw new BadRequestException('请输入邮箱或手机号');
    return account;
  }

  /**
   * 获取当前用户信息
   */
  @Get('me')
  @UseGuards(JwtAuthGuard)
  async getMe(@CurrentUser() user: User): Promise<UserInfo> {
    this.logger.log(`Get current user: ${user.id}`);
    return toUserInfo(user);
  }

  @Post('phone/send-code')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  async sendPhoneBindingCode(
    @CurrentUser() user: User,
    @Body() dto: BindPhoneSendCodeDto,
    @Req() request: Request,
  ): Promise<{ message: string }> {
    await this.authService.sendSmsCode(dto.phone, 'bind', request.ip, user.id);
    return { message: '绑定短信验证码已发送' };
  }

  @Patch('me/phone')
  @UseGuards(JwtAuthGuard)
  async bindPhone(@CurrentUser() user: User, @Body() dto: BindPhoneDto, @Req() request: Request): Promise<UserInfo> {
    return toUserInfo(await this.authService.bindPhone(user, dto.phone, dto.code, dto.reauthMethod, dto.currentPassword, dto.reauthCode, request.ip || 'unknown'));
  }

  @Post('me/reauth/send-code')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  async sendReauthCode(@CurrentUser() user: User, @Body() dto: SendReauthCodeDto, @Req() request: Request): Promise<{ message: string }> {
    await this.authService.sendReauthCode(user, dto.method, request.ip || 'unknown');
    return { message: '身份验证码已发送至原有登录方式' };
  }
}
