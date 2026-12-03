import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Logger,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { User, UserRole } from '@prisma/client';
import { Request, Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SupportService, supportConversationEventsChannel, SUPPORT_ADMIN_EVENTS_CHANNEL } from './support.service';
import {
  SendSupportMessageDto,
  SupportConversationsQueryDto,
  SupportMessagesQueryDto,
  UpdateSupportConversationStatusDto,
} from './dto/support.dto';

@ApiTags('support')
@ApiBearerAuth()
@Controller('support')
@UseGuards(JwtAuthGuard)
export class SupportController {
  private readonly logger = new Logger(SupportController.name);
  private readonly connectionsByUser = new Map<string, number>();
  private connectionCount = 0;

  constructor(private readonly supportService: SupportService) {}

  @Get('conversation')
  @ApiOperation({ summary: '获取当前用户客服会话' })
  async getConversation(@CurrentUser() user: User) {
    return { conversation: await this.supportService.getUserConversation(user.id) };
  }

  @Get('conversation/messages')
  @ApiOperation({ summary: '查询当前用户客服消息' })
  async getMessages(
    @CurrentUser() user: User,
    @Query() query: SupportMessagesQueryDto,
  ) {
    return this.supportService.listUserMessages(user.id, query);
  }

  @Post('conversation/messages')
  @ApiOperation({ summary: '发送客服消息' })
  async sendMessage(@CurrentUser() user: User, @Body() dto: SendSupportMessageDto) {
    return this.supportService.sendUserMessage(user, dto);
  }

  @Post('conversation/read')
  @ApiOperation({ summary: '标记用户侧客服消息已读' })
  async markRead(@CurrentUser() user: User) {
    return { conversation: await this.supportService.markUserRead(user.id) };
  }

  @Get('conversation/events')
  @ApiOperation({ summary: '订阅用户客服消息 SSE' })
  async conversationEvents(
    @CurrentUser() user: User,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    await this.openSse(
      response,
      request,
      user.id,
      async () => supportConversationEventsChannel((await this.supportService.getUserConversation(user.id)).id),
    );
  }

  @Get('admin/conversations')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: '分页查询客服会话队列' })
  async listConversations(@Query() query: SupportConversationsQueryDto) {
    return this.supportService.listConversations(query);
  }

  @Get('admin/unread-count')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: '查询客服未读总数' })
  async unreadCount() {
    return this.supportService.getAdminUnreadCount();
  }

  @Get('admin/conversations/:id/messages')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: '查询客服会话消息' })
  async getAdminMessages(
    @Param('id') conversationId: string,
    @Query() query: SupportMessagesQueryDto,
  ) {
    return this.supportService.getAdminMessages(conversationId, query);
  }

  @Post('admin/conversations/:id/messages')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: '发送管理员客服回复' })
  async sendAdminMessage(
    @CurrentUser() actor: User,
    @Param('id') conversationId: string,
    @Body() dto: SendSupportMessageDto,
    @Req() request: Request,
  ) {
    return this.supportService.sendAdminMessage(
      actor,
      conversationId,
      dto,
      this.auditContext(request),
    );
  }

  @Post('admin/conversations/:id/read')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: '标记客服会话已读' })
  async markAdminRead(@Param('id') conversationId: string) {
    return { conversation: await this.supportService.markAdminRead(conversationId) };
  }

  @Patch('admin/conversations/:id/status')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: '更新客服会话状态' })
  async updateStatus(
    @CurrentUser() actor: User,
    @Param('id') conversationId: string,
    @Body() dto: UpdateSupportConversationStatusDto,
    @Req() request: Request,
  ) {
    return {
      conversation: await this.supportService.updateStatus(
        actor,
        conversationId,
        dto,
        this.auditContext(request),
      ),
    };
  }

  @Get('admin/events')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: '订阅客服队列 SSE' })
  async adminEvents(
    @CurrentUser() user: User,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    await this.openSse(response, request, user.id, async () => SUPPORT_ADMIN_EVENTS_CHANNEL);
  }

  private async openSse(
    response: Response,
    request: Request,
    userId: string,
    getChannel: () => Promise<string>,
  ): Promise<void> {
    const current = this.connectionsByUser.get(userId) ?? 0;
    if (current >= 3 || this.connectionCount >= 200) {
      throw new HttpException('客服实时连接过多，请关闭其他连接后重试', HttpStatus.TOO_MANY_REQUESTS);
    }
    this.connectionsByUser.set(userId, current + 1);
    this.connectionCount++;

    let closed = false;
    let setupFinished = false;
    let cleanupStarted = false;
    let unsubscribe: (() => Promise<void>) | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;

    const cleanup = async () => {
      if (cleanupStarted) return;
      cleanupStarted = true;
      try {
        if (unsubscribe) await unsubscribe();
      } catch (error) {
        this.logger.error(`Failed to close support subscription: ${String(error)}`);
      } finally {
        const remaining = (this.connectionsByUser.get(userId) ?? 1) - 1;
        if (remaining > 0) this.connectionsByUser.set(userId, remaining);
        else this.connectionsByUser.delete(userId);
        this.connectionCount--;
      }
    };
    const close = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      if (setupFinished) void cleanup();
    };
    request.once('close', close);
    response.once('close', close);

    try {
      const channel = await getChannel();
      if (closed) return;
      unsubscribe = await this.supportService.subscribe(channel, (message) => {
        if (!closed && !response.writableEnded) {
          response.write(`data: ${message}\n\n`);
        }
      });
      if (closed) return;
      response.status(200);
      response.setHeader('Content-Type', 'text/event-stream');
      response.setHeader('Cache-Control', 'no-cache, no-store, no-transform');
      response.setHeader('Connection', 'keep-alive');
      response.setHeader('X-Accel-Buffering', 'no');
      response.flushHeaders?.();
      // Only report the connection as ready after the Redis subscription is
      // active, otherwise the client can miss the first event while the
      // subscriber is still connecting.
      response.write('event: ready\ndata: {"type":"ready"}\n\n');
      if (closed) return;
      heartbeat = setInterval(() => {
        if (!closed && !response.writableEnded) response.write(': heartbeat\n\n');
      }, 25000);
    } catch (error) {
      close();
      throw error;
    } finally {
      setupFinished = true;
      if (closed) await cleanup();
    }
  }

  private auditContext(request: Request) {
    return {
      ipAddress: request.ip || undefined,
      userAgent: request.get('user-agent') || undefined,
    };
  }
}
