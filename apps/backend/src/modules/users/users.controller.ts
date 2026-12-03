import {
  Body,
  BadRequestException,
  Controller,
  Get,
  Logger,
  NotFoundException,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '@prisma/client';
import { GetCurrentUserResponse } from '@lumina/shared';
import { ChangePasswordDto } from './dto/users.dto';
import { toUserInfo } from '../auth/user-info';
import { RedisService } from '../../redis/redis.service';
import { Request } from 'express';

@Controller('users')
export class UsersController {
  private readonly logger = new Logger(UsersController.name);

  constructor(private readonly usersService: UsersService, private readonly redis: RedisService) {}

  /**
   * 获取当前用户信息（包含钱包）
   */
  @Get('me')
  @UseGuards(JwtAuthGuard)
  async getCurrentUser(
    @CurrentUser() user: User,
  ): Promise<GetCurrentUserResponse> {
    this.logger.log(`Get current user: ${user.id}`);

    const userWithWallet = await this.usersService.findByIdWithWallet(user.id);

    if (!userWithWallet) {
      throw new NotFoundException('用户不存在');
    }

    return {
      user: toUserInfo(userWithWallet),
      wallet: userWithWallet.wallet
        ? {
            id: userWithWallet.wallet.id,
            balance: parseFloat(userWithWallet.wallet.balance.toString()),
          }
        : { id: '', balance: 0 },
    };
  }

  /**
   * 修改当前用户密码。
   */
  @Patch('me/password')
  @UseGuards(JwtAuthGuard)
  async changePassword(
    @CurrentUser() user: User,
    @Body() dto: ChangePasswordDto,
    @Req() request: Request,
  ): Promise<{ message: string }> {
    if (await this.redis.isRateLimited(`auth:reauth:ip:${request.ip || 'unknown'}`, 50, 900) ||
        await this.redis.isRateLimited(`auth:reauth:user:${user.id}`, 10, 900)) {
      throw new BadRequestException('请求过于频繁，请稍后再试');
    }
    await this.usersService.changePassword(
      user.id,
      dto.currentPassword,
      dto.newPassword,
      dto.confirmPassword,
      user.sessionVersion,
    );

    return { message: '密码修改成功' };
  }
}
