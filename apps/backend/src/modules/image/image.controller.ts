import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  Logger,
  UseInterceptors,
  UploadedFile,
  Headers,
  Header,
  ParseIntPipe,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiQuery,
  ApiConsumes,
  ApiBody,
  ApiHeader,
} from '@nestjs/swagger';
import { ImageService } from './image.service';
import { ImageProjectService } from './image-project.service';
import { AssignImageProjectDto, ImageProjectLayoutDto, ImageProjectNameDto } from './dto/image-project.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '@prisma/client';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_CHAT_IMAGE_SIZE_BYTES, UploadedChatImage } from '../chat/chat-image';
import {
  OptimizePromptDto,
  CreateImageTaskDto,
  GetImageHistoryQueryDto,
} from './dto/image.dto';

@ApiTags('image')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('image')
export class ImageController {
  private readonly logger = new Logger(ImageController.name);

  constructor(
    private readonly imageService: ImageService,
    private readonly projects: ImageProjectService,
  ) {}

  @Get('projects')
  listProjects(@CurrentUser() user: User) {
    return this.projects.list(user.id);
  }

  @Post('projects')
  createProject(@CurrentUser() user: User, @Body() dto: ImageProjectNameDto) {
    return this.projects.create(user.id, dto.name);
  }

  @Patch('projects/:id')
  renameProject(@CurrentUser() user: User, @Param('id') id: string, @Body() dto: ImageProjectNameDto) {
    return this.projects.rename(user.id, id, dto.name);
  }

  @Delete('projects/:id')
  deleteProject(@CurrentUser() user: User, @Param('id') id: string) {
    return this.projects.remove(user.id, id);
  }

  @Get('projects/:id/artworks')
  listArtworks(@CurrentUser() user: User, @Param('id') id: string) {
    return this.projects.artworks(user.id, id);
  }

  @Get('projects/:id/layout')
  getLayout(@CurrentUser() user: User, @Param('id') id: string) {
    return this.projects.getLayout(user.id, id);
  }

  @Put('projects/:id/layout')
  saveLayout(@CurrentUser() user: User, @Param('id') id: string, @Body() dto: ImageProjectLayoutDto) {
    return this.projects.saveLayout(user.id, id, dto);
  }

  @Patch('tasks/:id/project')
  assignProject(@CurrentUser() user: User, @Param('id') id: string, @Body() dto: AssignImageProjectDto) {
    return this.projects.assign(user.id, id, dto.projectId);
  }

  // ==================== 提示词优化 ====================

  @Post('optimize-prompt')
  @ApiOperation({ summary: '提示词优化（单独计费）' })
  async optimizePrompt(
    @CurrentUser() user: User,
    @Body() dto: OptimizePromptDto,
  ) {
    this.logger.log(`提示词优化: userId=${user.id}`);
    return this.imageService.optimizePrompt(user.id, dto.prompt);
  }

  // ==================== 生图任务 ====================

  @Post('generate')
  @ApiOperation({ summary: '创建生图任务（异步处理）' })
  @ApiHeader({ name: 'Idempotency-Key', required: false, description: '同一用户的唯一请求标识；重试时使用相同值' })
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['prompt', 'model'],
      properties: {
        prompt: { type: 'string', maxLength: 4000 },
        originalPrompt: { type: 'string' },
        negativePrompt: { type: 'string' },
        model: { type: 'string' },
        projectId: { type: 'string', description: '可选，当前用户的生图项目 ID' },
        aspectRatio: { type: 'string', enum: ['1:1', '9:16', '16:9', '4:3', '3:4'] },
        imageCount: { type: 'integer', minimum: 1, maximum: 4 },
        referenceImage: { type: 'string', format: 'binary', description: '可选，单张 JPEG/PNG/WebP，最大 5 MiB' },
      },
    },
  })
  @UseInterceptors(FileInterceptor('referenceImage', {
    limits: {
      fileSize: MAX_CHAT_IMAGE_SIZE_BYTES + 1,
      files: 1,
      fields: 7,
      fieldSize: 64 * 1024,
      // Busboy emits partsLimit on reaching the boundary, so leave one slot
      // beyond the seven fields and one file; fields/files still enforce both caps.
      parts: 9,
    },
  }))
  async createTask(
    @CurrentUser() user: User,
    @Body() dto: CreateImageTaskDto,
    @UploadedFile() referenceImage?: UploadedChatImage,
    @Headers('idempotency-key') requestKey?: string,
  ) {
    this.logger.log(
      `创建生图任务: userId=${user.id}, model=${dto.model}`,
    );
    return this.imageService.createImageTask(user.id, dto, referenceImage, requestKey);
  }

  @Get('requests/:key')
  @ApiOperation({ summary: '查询生图请求是否已创建任务' })
  async getRequest(@CurrentUser() user: User, @Param('key') key: string) {
    return this.imageService.getImageRequest(user.id, key);
  }

  @Get('tasks/:id')
  @ApiOperation({ summary: '查询生图任务状态' })
  async getTask(
    @CurrentUser() user: User,
    @Param('id') id: string,
  ) {
    this.logger.log(`查询生图任务: userId=${user.id}, taskId=${id}`);
    return this.imageService.getTask(user.id, id);
  }

  @Get('tasks/:id/images/:sequence/reference')
  @ApiOperation({ summary: '读取自己的生成结果作为参考图（序号从 0 开始）' })
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async getResultReference(
    @CurrentUser() user: User,
    @Param('id') id: string,
    @Param('sequence', ParseIntPipe) sequence: number,
  ) {
    const { buffer, type } = await this.imageService.getResultReference(user.id, id, sequence);
    return new StreamableFile(buffer, { type, length: buffer.length, disposition: 'attachment' });
  }

  @Get('history')
  @ApiOperation({ summary: '生图历史记录' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 20 })
  @ApiQuery({ name: 'projectId', required: false, type: String, description: '项目 ID 或 unfiled' })
  async getHistory(
    @CurrentUser() user: User,
    @Query() query: GetImageHistoryQueryDto,
  ) {
    this.logger.log(`生图历史: userId=${user.id}`);
    return this.imageService.getHistory(
      user.id,
      query.page || 1,
      query.limit || 20,
      query.projectId,
    );
  }
}
