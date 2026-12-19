import { calculateTokenCost } from '../wallet/token-cost';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { WalletService } from '../wallet/wallet.service';
import { ProvidersService } from '../providers/providers.service';
import { AdapterFactory } from '../chat/adapters/adapter-factory';
import { ObjectStorageService } from '../../object-storage/object-storage.service';
import { Prisma } from '@prisma/client';
import axios from 'axios';
import { ImageQueueService } from './image-queue.service';
import { requireImageProject } from './image-project.service';
import { SettingsService } from '../settings/settings.service';
import { createHash, randomUUID } from 'crypto';
import { detectImageType, MAX_CHAT_IMAGE_SIZE_BYTES, UploadedChatImage, validateChatImages } from '../chat/chat-image';
import { estimateTextTokens } from '../chat/chat-context';
import { MAX_PAID_UPSTREAM_DURATION_MS } from '../wallet/billing-constants';
import { ConfigService } from '@nestjs/config';
import { createImageDownloadAgent } from './safe-image-download';
import { createWithinUserQuota, MAX_ACTIVE_IMAGE_TASKS_PER_USER } from '../resource-quota';

// 比例 → 尺寸映射
const ASPECT_RATIO_SIZES: Record<string, { width: number; height: number }> = {
  '1:1': { width: 1024, height: 1024 },
  '9:16': { width: 768, height: 1344 },
  '16:9': { width: 1344, height: 768 },
  '4:3': { width: 1024, height: 768 },
  '3:4': { width: 768, height: 1024 },
};

const QUEUE_BLOCK_TIMEOUT_SECONDS = 1;
const PROCESSING_STALE_AFTER_MS = 15 * 60 * 1000;
const RECOVERY_INTERVAL_MS = 60 * 1000;
const LEASE_HEARTBEAT_INTERVAL_MS = 30 * 1000;
const PROCESSING_SCAN_PAGE_SIZE = 256;
const MAX_IMAGE_ATTEMPTS = 3;
const MAX_IMAGE_RETRIES = 3;
const MIN_IMAGE_CHARGE = 0.01;
const UPSTREAM_IDEMPOTENCY_HEADER = 'Idempotency-Key';
const MAX_GENERATED_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_BASE64_LENGTH = Math.ceil(MAX_GENERATED_IMAGE_BYTES / 3) * 4;
const MAX_IMAGE_JSON_BYTES = MAX_IMAGE_BASE64_LENGTH + 1024 * 1024;
const IMAGE_CONTENT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

function assertImageContentType(contentType: unknown): void {
  const type = typeof contentType === 'string' ? contentType.split(';', 1)[0].trim().toLowerCase() : '';
  if (!IMAGE_CONTENT_TYPES.has(type)) throw new Error('上游返回的图片类型不受支持');
}

function assertImageBuffer(buffer: Buffer): Buffer {
  if (buffer.length === 0 || buffer.length > MAX_GENERATED_IMAGE_BYTES) {
    throw new Error('上游图片为空或超过 20 MiB');
  }
  return buffer;
}

interface ImageTaskParameters {
  aspectRatio?: string;
  perImagePrice?: number;
  imageCount?: number;
  retryCount?: number;
}

interface ImageTaskInput {
  projectId?: string;
  prompt: string;
  originalPrompt?: string;
  negativePrompt?: string;
  model: string;
  aspectRatio?: string;
  imageCount?: number;
}

function validateImageRequestKey(key: string): void {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(key)) {
    throw new BadRequestException('生图请求标识格式不正确');
  }
}

function imageRequestHash(data: ImageTaskInput, referenceImage?: UploadedChatImage): string {
  const referenceHash = referenceImage
    ? createHash('sha256').update(referenceImage.buffer).digest('hex')
    : null;
  return createHash('sha256').update(JSON.stringify({
    prompt: data.prompt,
    originalPrompt: data.originalPrompt || null,
    negativePrompt: data.negativePrompt || null,
    model: data.model,
    aspectRatio: data.aspectRatio || '1:1',
    imageCount: data.imageCount ?? 1,
    referenceMimeType: referenceImage?.mimetype || null,
    referenceHash,
    // JSON omits undefined, keeping pre-project request hashes byte-for-byte compatible.
    projectId: data.projectId ?? undefined,
  })).digest('hex');
}

// 提示词优化的系统指令
const PROMPT_OPTIMIZER_SYSTEM = `你是一个 AI 生图提示词优化专家。用户会给你一段简短的图片描述，你需要将它扩展成一段详细、富有画面感的英文提示词，包含以下要素：
- 主体描述（外貌、姿态、表情、服装等）
- 场景和环境
- 光线方向和类型
- 色彩色调
- 构图和视角
- 艺术风格（如 photorealistic, digital art, anime 等）
- 画面质量和细节描述

要求：
1. 输出纯英文，不要中文解释
2. 控制在 200 词以内
3. 用逗号分隔的关键词和短语形式，不要用完整句子
4. 保留用户原始意图，不要改变核心内容
5. 如果用户的描述已经足够详细，可以做轻微润色`;

@Injectable()
export class ImageService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ImageService.name);
  private workerRunning = false;
  private workerPromise: Promise<void> | null = null;
  private recoveryTimer: ReturnType<typeof setInterval> | null = null;
  private recoveryPromise: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly walletService: WalletService,
    private readonly providersService: ProvidersService,
    private readonly adapterFactory: AdapterFactory,
    private readonly objectStorageService: ObjectStorageService,
    private readonly imageQueueService: ImageQueueService,
    private readonly settingsService: SettingsService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    this.workerRunning = true;
    this.recoveryTimer = setInterval(() => { void this.scheduleRecovery(); }, RECOVERY_INTERVAL_MS);
    this.workerPromise = this.runWorker();
  }

  async onModuleDestroy(): Promise<void> {
    this.workerRunning = false;
    if (this.recoveryTimer) clearInterval(this.recoveryTimer);
    await this.workerPromise;
    await this.recoveryPromise;
  }

  // ==================== 提示词优化 ====================

  /**
   * 用聊天模型优化用户的简短提示词
   * 独立计费
   */
  async optimizePrompt(
    userId: string,
    originalPrompt: string,
  ): Promise<{ optimizedPrompt: string; cost: number }> {
    // 获取后台配置的现有聊天模型；未配置时由 SettingsService 兼容读取环境变量。
    const platformModel = await this.settingsService.getPromptOptimizerModel();

    if (!platformModel || !platformModel.isActive || platformModel.type !== 'CHAT') {
      throw new ServiceUnavailableException(`提示词优化模型未配置或不可用`);
    }

    const optimizerModelName = platformModel.name;

    // 获取定价
    const pricing = (platformModel.pricing as any) || {};
    const inputPrice = Number(pricing.input) || 0;
    const outputPrice = Number(pricing.output) || 0;

    // 预估成本（系统指令 + 用户输入 ≈ 300 token，输出 ≈ 150 token）
    const estimatedInputTokens = Math.max(350, Math.ceil(originalPrompt.length / 2) + 300);
    const estimatedOutputTokens = 300;
    const estimatedCost = calculateTokenCost(estimatedInputTokens, estimatedOutputTokens, inputPrice, outputPrice);

    const idempotencyKey = `prompt-opt:${userId}:${randomUUID()}`;

    // 预扣
    await this.walletService.preDeduct(userId, Math.max(estimatedCost, 0.01), idempotencyKey);

    const controller = new AbortController();
    const upstreamTimeout = setTimeout(() => controller.abort(), MAX_PAID_UPSTREAM_DURATION_MS);
    let resolved: Awaited<ReturnType<ProvidersService['resolveUpstream']>> | undefined;
    let settlementCompleted = false;
    try {
      // 路由上游
      resolved = await this.providersService.resolveUpstream(optimizerModelName);

      // 创建适配器
      const providerConfig = (resolved.provider.config as Record<string, any>) || {};
      const adapter = this.adapterFactory.createAdapter(resolved.provider.apiFormat, providerConfig);

      // 调用聊天模型
      const response = await adapter.chat({
        messages: [
          { role: 'system', content: PROMPT_OPTIMIZER_SYSTEM },
          { role: 'user', content: originalPrompt },
        ],
        model: resolved.upstreamModel.upstreamModelId,
        temperature: 0.7,
        maxTokens: 300,
        stream: false,
        signal: controller.signal,
      });

      // Missing upstream usage is estimated from the exact text we sent and
      // returned. Persist the estimate marker with the ledger entry.
      const inputReported = Number.isSafeInteger(response.inputTokens) && response.inputTokens > 0;
      const outputReported = Number.isSafeInteger(response.outputTokens) && response.outputTokens > 0;
      const usageEstimated = !inputReported || (!outputReported && Boolean(response.content));
      const inputTokens = inputReported
        ? response.inputTokens
        : Math.max(1, estimateTextTokens(`${PROMPT_OPTIMIZER_SYSTEM}\n${originalPrompt}`) + 16);
      const outputTokens = outputReported
        ? response.outputTokens
        : estimateTextTokens(response.content);
      const actualCost = calculateTokenCost(inputTokens, outputTokens, inputPrice, outputPrice);

      // 结算
      await this.walletService.settle(
        userId,
        actualCost,
        idempotencyKey,
        `提示词优化: ${optimizerModelName}`,
        {
          inputTokens,
          outputTokens,
          model: optimizerModelName,
          usageEstimated,
        },
      );
      settlementCompleted = true;

      // 记录上游成功
      await resolved.recordResult(true).catch((recordError: unknown) => {
        this.logger.error(`提示词优化已结算，但记录上游成功状态失败: ${recordError instanceof Error ? recordError.message : 'unknown'}`);
      });

      this.logger.log(
        `提示词优化完成: userId=${userId}, cost=${actualCost}, ` +
          `outputTokens=${outputTokens}, usageEstimated=${usageEstimated}`,
      );

      return {
        optimizedPrompt: response.content.trim(),
        cost: actualCost,
      };
    } catch (error) {
      // 失败：退回预扣 + 记录上游失败
      if (!settlementCompleted) {
        await this.walletService.refund(userId, idempotencyKey, '优化失败').catch((refundError: unknown) => {
          this.logger.error(`提示词优化失败后退回预扣失败: ${refundError instanceof Error ? refundError.message : 'unknown'}`);
        });
      }
      await resolved?.recordResult(false).catch((recordError: unknown) => {
        this.logger.error(`提示词优化失败后记录上游状态失败: ${recordError instanceof Error ? recordError.message : 'unknown'}`);
      });

      const msg = error instanceof Error ? error.message : '优化失败';
      this.logger.error(`提示词优化失败: ${msg}`);
      throw error instanceof Error ? error : new ServiceUnavailableException('提示词优化失败');
    } finally {
      clearTimeout(upstreamTimeout);
    }
  }

  // ==================== 生图任务管理 ====================

  /**
   * 创建生图任务（异步处理）
   */
  async createImageTask(
    userId: string,
    data: ImageTaskInput,
    referenceImage?: UploadedChatImage,
    requestKey?: string,
  ) {
    if (requestKey === undefined) return this.createNewImageTask(userId, data, referenceImage);
    validateImageRequestKey(requestKey);
    const requestHash = imageRequestHash(data, referenceImage);
    const replay = async () => {
      const existing = await this.prisma.imageGeneration.findUnique({
        where: { userId_requestKey: { userId, requestKey } },
        select: { id: true, requestHash: true },
      });
      if (!existing) return null;
      if (existing.requestHash !== requestHash) {
        throw new ConflictException('同一生图请求标识不能用于不同的参数或参考图');
      }
      return this.getTask(userId, existing.id);
    };
    const existing = await replay();
    if (existing) return existing;

    try {
      return await this.createNewImageTask(userId, data, referenceImage, requestKey, requestHash);
    } catch (error) {
      // A concurrent request may have committed after the first lookup. The
      // unique index determines the winner even across backend instances.
      const winner = await replay();
      if (winner) return winner;
      throw error;
    }
  }

  async getImageRequest(userId: string, requestKey: string) {
    validateImageRequestKey(requestKey);
    const existing = await this.prisma.imageGeneration.findUnique({
      where: { userId_requestKey: { userId, requestKey } },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('生图请求尚未创建任务');
    return this.getTask(userId, existing.id);
  }

  private async createNewImageTask(
    userId: string,
    data: ImageTaskInput,
    referenceImage?: UploadedChatImage,
    requestKey?: string,
    requestHash?: string,
  ) {
    if (data.projectId != null) await requireImageProject(this.prisma, userId, data.projectId);
    // 验证模型存在且是生图类型
    const platformModel = await this.providersService.getPlatformModelByName(data.model);

    if (!platformModel) {
      throw new NotFoundException(`模型 "${data.model}" 不存在`);
    }
    if (!platformModel.isActive) {
      throw new BadRequestException(`模型 "${data.model}" 已禁用`);
    }
    if (platformModel.type !== 'IMAGE') {
      throw new BadRequestException(`模型 "${data.model}" 不是生图模型`);
    }

    if (referenceImage) {
      if (!platformModel.supportsReferenceImage) {
        throw new BadRequestException('当前模型不支持参考图，请选择支持参考图的模型');
      }
      validateChatImages([referenceImage]);
    }

    const imageCount = this.normalizeImageCount(data.imageCount);

    // 获取定价
    const pricing = (platformModel.pricing as any) || {};
    const perImagePrice = this.normalizeImagePrice(pricing.perImage, data.model);

    // Early rejection avoids storing reference images for accounts that cannot
    // currently afford even one image. The worker still reserves each charge.
    await this.walletService.assertAvailableBalance(userId, perImagePrice);
    const activeWhere: Prisma.ImageGenerationWhereInput = { userId, status: { in: ['PENDING', 'PROCESSING'] } };
    if (await this.prisma.imageGeneration.count({ where: activeWhere }) >= MAX_ACTIVE_IMAGE_TASKS_PER_USER) {
      throw new BadRequestException(`未完成的生图任务已达上限（${MAX_ACTIVE_IMAGE_TASKS_PER_USER}），请稍后重试`);
    }

    // 先保存参考图，再写入任务；任务创建失败时清理对象，排队失败则保留历史。
    const referenceImageKey = referenceImage
      ? `images/references/${userId}/${randomUUID()}.${referenceImage.mimetype.split('/')[1]}`
      : null;
    let task;
    try {
      if (referenceImage && referenceImageKey) {
        await this.objectStorageService.upload(
          referenceImageKey, referenceImage.buffer, referenceImage.size, referenceImage.mimetype,
        );
      }
      task = await createWithinUserQuota(this.prisma, userId, 'image-tasks', MAX_ACTIVE_IMAGE_TASKS_PER_USER,
        (tx) => tx.imageGeneration.count({ where: activeWhere }),
        (tx) => tx.imageGeneration.create({
          data: {
            userId,
            projectId: data.projectId ?? null,
            requestKey,
            requestHash,
            prompt: data.prompt,
            originalPrompt: data.originalPrompt || null,
            negativePrompt: data.negativePrompt || null,
            referenceImageKey,
            referenceImageMimeType: referenceImage?.mimetype || null,
            referenceImageSize: referenceImage?.size || null,
            model: data.model,
            provider: '', // 异步处理时填充
            status: 'PENDING',
            parameters: {
              aspectRatio: data.aspectRatio || '1:1',
              perImagePrice,
              imageCount,
              retryCount: 0,
            },
            images: {
              create: Array.from({ length: imageCount }, (_, sequence) => ({
                sequence,
              })),
            },
          },
        }),
      );
    } catch (error) {
      if (referenceImageKey) {
        await this.objectStorageService.delete(referenceImageKey).catch((cleanupError: unknown) => {
          this.logger.warn(`清理参考图失败: ${this.describeError(cleanupError)}`);
        });
      }
      // The project can disappear between the ownership check and the FK check.
      if (data.projectId && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
        throw new NotFoundException('生图项目不存在');
      }
      throw error;
    }

    try {
      await this.imageQueueService.enqueue(task.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Redis 队列不可用';
      await this.failTask(task.id, `任务入队失败: ${message}`);
      throw new ServiceUnavailableException('生图任务暂时无法排队，请稍后重试');
    }

    this.logger.log(`生图任务已入队: userId=${userId}, taskId=${task.id}, model=${data.model}`);

    return this.serializeTask(task, platformModel.displayName);
  }

  private async runWorker(): Promise<void> {
    await this.scheduleRecovery();

    while (this.workerRunning) {
      let taskId: string | null;
      try {
        taskId = await this.imageQueueService.take(QUEUE_BLOCK_TIMEOUT_SECONDS);
      } catch (error) {
        const message = this.describeError(error);
        this.logger.error(`读取生图队列失败: ${message}`, this.getErrorStack(error));
        await this.waitForNextPoll();
        continue;
      }

      if (!taskId) continue;

      try {
        await this.processQueuedTask(taskId);
      } catch (error) {
        const message = this.describeError(error);
        this.logger.error(
          `处理生图任务异常: taskId=${taskId}, err=${message}`,
          this.getErrorStack(error),
        );
      } finally {
        try {
          await this.imageQueueService.acknowledge(taskId);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.error(`确认生图任务失败: taskId=${taskId}, err=${message}`);
        }
      }
    }
  }

  private async waitForNextPoll(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 1000));
  }

  private async scheduleRecovery(): Promise<void> {
    if (this.recoveryPromise) return;
    this.recoveryPromise = this.recoverQueuedTasks().catch((error: unknown) => {
      this.logger.error(`恢复生图队列失败: ${this.describeError(error)}`);
    });
    try {
      await this.recoveryPromise;
    } finally {
      this.recoveryPromise = null;
    }
  }

  /**
   * Redis 在 worker 异常退出后仍保留 processing 列表项；以数据库状态为准
   * 恢复 PENDING 任务，并在 PROCESSING 长时间未更新时按正常重试流程处理。
   */
  private async recoverQueuedTasks(): Promise<void> {
    const staleBefore = new Date(Date.now() - PROCESSING_STALE_AFTER_MS);
    const [pendingTasks, stalledTasks] = await Promise.all([
      this.prisma.imageGeneration.findMany({
        where: { status: 'PENDING' },
        select: { id: true },
      }),
      this.prisma.imageGeneration.findMany({
        where: {
          status: 'PROCESSING',
          updatedAt: { lt: staleBefore },
        },
        select: { id: true, parameters: true },
      }),
    ]);

    for (const task of stalledTasks) {
      await this.retryOrFail(
        task.id,
        this.getTaskParameters(task.parameters),
        '任务处理超时，正在恢复',
        staleBefore,
      );
    }

    for (const task of pendingTasks) {
      await this.imageQueueService.ensureEnqueued(task.id);
    }

    await this.cleanFinishedProcessingEntries();

    if (pendingTasks.length || stalledTasks.length) {
      this.logger.log(`恢复生图队列: pending=${pendingTasks.length}, stale=${stalledTasks.length}`);
    }
  }

  /** Redis ack can fail after the database commit. Clean one bounded page per pass. */
  private async cleanFinishedProcessingEntries(): Promise<void> {
    const page = await this.imageQueueService.processingBatch(PROCESSING_SCAN_PAGE_SIZE);
    if (!page.length) return;
    const taskIds = [...new Set(page)];
    const records = await this.prisma.imageGeneration.findMany({
      where: { id: { in: taskIds } },
      select: { id: true, status: true },
    });
    const statuses = new Map(records.map((record) => [record.id, record.status]));
    for (const taskId of taskIds) {
      const status = statuses.get(taskId);
      if (!status || status === 'SUCCESS' || status === 'FAILED') {
        await this.imageQueueService.acknowledge(taskId);
      }
    }
  }

  /**
   * 领取任务时仅允许 PENDING → PROCESSING 一次，重复队列消息和多 worker
   * 都不会触发第二次上游调用或第二次计费。
   */
  async processQueuedTask(taskId: string): Promise<void> {
    const task = await this.prisma.imageGeneration.findUnique({
      where: { id: taskId },
    });

    if (!task) return;

    const leaseToken = randomUUID();
    const claim = await this.prisma.imageGeneration.updateMany({
      where: { id: taskId, status: 'PENDING' },
      data: { status: 'PROCESSING', errorMessage: null, leaseToken },
    });

    if (claim.count !== 1) return;

    const parameters = this.getTaskParameters(task.parameters);
    const heartbeat = setInterval(() => {
      void this.renewLease(taskId, leaseToken).catch((error: unknown) => {
        this.logger.warn(`生图任务租约续期失败: taskId=${taskId}, err=${this.describeError(error)}`);
      });
    }, LEASE_HEARTBEAT_INTERVAL_MS);

    try {
      const perImagePrice = await this.getTaskPrice(task.model, parameters);
      let referenceImage: UploadedChatImage | undefined;
      if (task.referenceImageKey) {
        const buffer = await this.objectStorageService.download(task.referenceImageKey);
        referenceImage = {
          buffer,
          size: buffer.length,
          mimetype: task.referenceImageMimeType || '',
          originalname: 'reference',
        };
        validateChatImages([referenceImage]);
      }
      await this.processImageTask(
        task.userId,
        task.id,
        task.prompt,
        task.negativePrompt || undefined,
        task.model,
        parameters.aspectRatio,
        perImagePrice,
        parameters,
        referenceImage,
        leaseToken,
      );
    } catch (error) {
      const message = this.describeError(error, '任务初始化失败');
      await this.retryOrFail(task.id, parameters, message, undefined, leaseToken);
    } finally {
      clearInterval(heartbeat);
    }
  }

  private async renewLease(taskId: string, leaseToken: string): Promise<void> {
    const result = await this.prisma.imageGeneration.updateMany({
      where: { id: taskId, status: 'PROCESSING', leaseToken },
      data: { updatedAt: new Date() },
    });
    if (result.count !== 1) throw new Error('生图任务租约已失效');
  }

  /** Lock and verify the lease inside the same transaction as the protected write. */
  private async fenceLease(tx: Prisma.TransactionClient, taskId: string, leaseToken: string): Promise<void> {
    const result = await tx.imageGeneration.updateMany({
      where: { id: taskId, status: 'PROCESSING', leaseToken },
      data: { updatedAt: new Date() },
    });
    if (result.count !== 1) throw new Error('生图任务租约已失效');
  }

  private async updateImageWithLease(
    taskId: string,
    imageId: string,
    leaseToken: string,
    data: Prisma.ImageGenerationImageUpdateInput,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.fenceLease(tx, taskId, leaseToken);
      await tx.imageGenerationImage.update({ where: { id: imageId }, data });
    });
  }

  private getTaskParameters(value: Prisma.JsonValue | null): ImageTaskParameters {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {};
    }

    const parameters = value as Record<string, unknown>;
    return {
      aspectRatio: typeof parameters.aspectRatio === 'string' ? parameters.aspectRatio : undefined,
      perImagePrice:
        typeof parameters.perImagePrice === 'number' ? parameters.perImagePrice : undefined,
      retryCount: typeof parameters.retryCount === 'number' ? parameters.retryCount : undefined,
      imageCount: typeof parameters.imageCount === 'number' ? parameters.imageCount : undefined,
    };
  }

  private normalizeImageCount(value: unknown): number {
    const imageCount = value === undefined ? 1 : Number(value);
    if (!Number.isInteger(imageCount) || imageCount < 1 || imageCount > 4) {
      throw new BadRequestException('图片数量必须是1到4之间的整数');
    }
    return imageCount;
  }

  private async getTaskPrice(modelName: string, parameters: ImageTaskParameters): Promise<number> {
    if (
      typeof parameters.perImagePrice === 'number' &&
      Number.isFinite(parameters.perImagePrice) &&
      parameters.perImagePrice >= 0
    ) {
      return this.normalizeImagePrice(parameters.perImagePrice, modelName);
    }

    // 兼容已在本次改造前创建、未保存价格快照的旧 PENDING 任务。
    const platformModel = await this.providersService.getPlatformModelByName(modelName);
    if (!platformModel || !platformModel.isActive || platformModel.type !== 'IMAGE') {
      throw new BadRequestException(`生图模型 "${modelName}" 当前不可用`);
    }

    const pricing = (platformModel.pricing as Record<string, unknown>) || {};
    return this.normalizeImagePrice(pricing.perImage, modelName);
  }

  /**
   * 生图不支持 0 光子结算；与预扣保持一致，统一使用最低收费。
   * 这样即使历史任务或旧模型配置缺少 perImage，也不会在上游生成完成后以 0 光子结算失败。
   */
  private normalizeImagePrice(value: unknown, modelName: string): number {
    const configuredPrice = Number(value);

    if (!Number.isFinite(configuredPrice) || configuredPrice <= 0) {
      this.logger.warn(
        `生图模型未配置有效 perImage: model=${modelName}, ` + `使用最低收费 ${MIN_IMAGE_CHARGE} 光子`,
      );
      return MIN_IMAGE_CHARGE;
    }

    return Math.max(configuredPrice, MIN_IMAGE_CHARGE);
  }

  private async retryOrFail(
    taskId: string,
    parameters: ImageTaskParameters,
    errorMessage: string,
    staleBefore?: Date,
    leaseToken?: string,
  ): Promise<void> {
    const retryCount = (parameters.retryCount || 0) + 1;
    const where: Prisma.ImageGenerationWhereInput = {
      id: taskId,
      status: 'PROCESSING',
      ...(staleBefore ? { updatedAt: { lt: staleBefore } } : {}),
      ...(leaseToken ? { leaseToken } : {}),
    };
    const nextParameters = { ...parameters, retryCount };

    if (retryCount >= MAX_IMAGE_ATTEMPTS) {
      const result = await this.prisma.imageGeneration.updateMany({
        where,
        data: {
          status: 'FAILED',
          leaseToken: null,
          errorMessage: `任务已重试 ${MAX_IMAGE_ATTEMPTS} 次：${errorMessage}`,
          parameters: nextParameters,
        },
      });
      if (result.count === 1) await this.imageQueueService.acknowledge(taskId);
      return;
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.imageGeneration.updateMany({
        where,
        data: {
          status: 'PENDING',
          leaseToken: null,
          errorMessage: `任务失败，将重试（${retryCount}/${MAX_IMAGE_ATTEMPTS - 1}）：${errorMessage}`,
          parameters: nextParameters,
        },
      });
      if (updated.count !== 1) return updated;
      await tx.imageGenerationImage.updateMany({
        where: {
          generationId: taskId,
          status: { in: ['PROCESSING', 'FAILED'] },
          retryCount: { lt: MAX_IMAGE_RETRIES },
        },
        data: {
          status: 'PENDING',
          errorMessage: null,
        },
      });
      return updated;
    });

    if (result.count === 1) {
      try {
        await this.imageQueueService.ensureEnqueued(taskId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`生图重试任务入队失败: taskId=${taskId}, err=${message}`);
      }
      this.logger.warn(`生图任务重试: taskId=${taskId}, retry=${retryCount}, err=${errorMessage}`);
    }
  }

  /**
   * 异步处理生图任务
   */
  private async processImageTask(
    userId: string,
    taskId: string,
    prompt: string,
    negativePrompt: string | undefined,
    modelName: string,
    aspectRatio: string | undefined,
    perImagePrice: number,
    taskParameters: ImageTaskParameters,
    referenceImage?: UploadedChatImage,
    leaseToken?: string,
  ): Promise<void> {
    const chargeAmount = this.normalizeImagePrice(perImagePrice, modelName);
    const imageCount = this.normalizeImageCount(taskParameters.imageCount);
    const imageRecords = await this.ensureImageRecords(taskId, imageCount);

    const pendingImages = imageRecords.filter(
      (image) => image.status === 'PENDING' && image.retryCount <= MAX_IMAGE_RETRIES,
    );
    for (const image of pendingImages) {
      try {
        await this.processSingleImage(
          userId,
          taskId,
          image.id,
          image.sequence,
          prompt,
          negativePrompt,
          modelName,
          aspectRatio,
          chargeAmount,
          imageCount,
          referenceImage,
          leaseToken,
        );
      } catch (error) {
        if (leaseToken) await this.renewLease(taskId, leaseToken);
        const message = this.describeError(error);
        const exhausted = image.retryCount >= MAX_IMAGE_RETRIES;
        const retryCount = Math.min(image.retryCount + 1, MAX_IMAGE_RETRIES);
        const failureData = {
            status: exhausted ? 'FAILED' : 'PENDING',
            retryCount,
            errorMessage: exhausted
              ? message
              : `图片生成失败，将重试（${retryCount}/${MAX_IMAGE_RETRIES}）：${message}`,
          } as const;
        if (leaseToken) await this.updateImageWithLease(taskId, image.id, leaseToken, failureData);
        else await this.prisma.imageGenerationImage.update({ where: { id: image.id }, data: failureData });
        this.logger.error(
          `单张生图失败: taskId=${taskId}, sequence=${image.sequence}, retry=${retryCount}/${MAX_IMAGE_RETRIES}, err=${message}`,
          this.getErrorStack(error),
        );
      }
    }

    const completedImages = await this.prisma.imageGenerationImage.findMany({
      where: { generationId: taskId },
      orderBy: { sequence: 'asc' },
    });
    const successfulImages = completedImages.filter((image) => image.status === 'SUCCESS');
    const retryableImages = completedImages.filter(
      (image) => image.status === 'PENDING' && image.retryCount <= MAX_IMAGE_RETRIES,
    );
    const totalCost = successfulImages.reduce((sum, image) => sum + Number(image.cost || 0), 0);
    const firstSuccessfulImage = successfulImages[0];
    const taskStatus: 'PENDING' | 'SUCCESS' | 'FAILED' = retryableImages.length
      ? 'PENDING'
      : successfulImages.length > 0
        ? 'SUCCESS'
        : 'FAILED';
    const taskErrorMessage = retryableImages.length
      ? '部分图片生成失败，正在重试'
      : successfulImages.length > 0
        ? null
        : completedImages.find((image) => image.status === 'FAILED')?.errorMessage ||
          '所有图片均生成失败';

    const taskData = {
        status: taskStatus,
        leaseToken: null,
        cost: totalCost,
        errorMessage: taskErrorMessage,
        ...(firstSuccessfulImage
          ? {
              imageUrl: firstSuccessfulImage.imageUrl,
              imageKey: firstSuccessfulImage.imageKey,
              width: firstSuccessfulImage.width,
              height: firstSuccessfulImage.height,
            }
          : {}),
        parameters: {
          ...taskParameters,
          imageCount,
          completedImageCount: successfulImages.length,
        },
      };
    if (leaseToken) {
      const result = await this.prisma.imageGeneration.updateMany({
        where: { id: taskId, status: 'PROCESSING', leaseToken },
        data: taskData,
      });
      if (result.count !== 1) throw new Error('生图任务租约已失效');
    } else {
      await this.prisma.imageGeneration.update({ where: { id: taskId }, data: taskData });
    }

    if (retryableImages.length > 0) {
      await this.imageQueueService.enqueue(taskId);
      this.logger.warn(
        `生图任务等待单张重试: taskId=${taskId}, retryable=${retryableImages.length}, success=${successfulImages.length}/${imageCount}`,
      );
      return;
    }

    if (successfulImages.length > 0) {
      this.logger.log(
        `生图任务完成: taskId=${taskId}, success=${successfulImages.length}/${imageCount}, cost=${totalCost}`,
      );
    } else {
      this.logger.error(
        `生图任务失败: taskId=${taskId}, attempts=${MAX_IMAGE_RETRIES + 1}`,
      );
    }
  }

  private async ensureImageRecords(taskId: string, imageCount: number) {
    let records = await this.prisma.imageGenerationImage.findMany({
      where: { generationId: taskId },
      orderBy: { sequence: 'asc' },
    });

    if (records.length < imageCount) {
      await this.prisma.imageGenerationImage.createMany({
        data: Array.from({ length: imageCount }, (_, sequence) => ({
          generationId: taskId,
          sequence,
        })).filter(({ sequence }) => !records.some((record) => record.sequence === sequence)),
      });
      records = await this.prisma.imageGenerationImage.findMany({
        where: { generationId: taskId },
        orderBy: { sequence: 'asc' },
      });
    }

    return records;
  }

  private async processSingleImage(
    userId: string,
    taskId: string,
    imageId: string,
    sequence: number,
    prompt: string,
    negativePrompt: string | undefined,
    modelName: string,
    aspectRatio: string | undefined,
    chargeAmount: number,
    imageCount: number = 1,
    referenceImage?: UploadedChatImage,
    leaseToken?: string,
  ): Promise<void> {
    if (leaseToken) await this.renewLease(taskId, leaseToken);
    const claimImage = (tx: Prisma.TransactionClient) => tx.imageGenerationImage.updateMany({
      where: { id: imageId, generationId: taskId, status: { in: ['PENDING', 'PROCESSING', 'FAILED'] } },
      data: { status: 'PROCESSING', errorMessage: null },
    });
    const claim = leaseToken
      ? await this.prisma.$transaction(async (tx) => {
          await this.fenceLease(tx, taskId, leaseToken);
          return claimImage(tx);
        })
      : await claimImage(this.prisma);
    if (claim.count !== 1) return;

    const idempotencyKey = `image:${taskId}:${sequence}`;
    let reserved = false;
    let settled = false;
    let upstreamSucceeded = false;
    let resolved: any;
    let processingStage = '上游生图 API';

    try {
      processingStage = '钱包预扣';
      await this.walletService.preDeduct(userId, chargeAmount, idempotencyKey);
      reserved = true;

      processingStage = '上游路由';
      resolved = await this.providersService.resolveUpstream(modelName);
      if (leaseToken) {
        const result = await this.prisma.imageGeneration.updateMany({
          where: { id: taskId, status: 'PROCESSING', leaseToken },
          data: { provider: resolved.provider.name },
        });
        if (result.count !== 1) throw new Error('生图任务租约已失效');
      } else {
        await this.prisma.imageGeneration.update({
          where: { id: taskId },
          data: { status: 'PROCESSING', provider: resolved.provider.name },
        });
      }

      const providerConfig = (resolved.provider.config as Record<string, any>) || {};
      let size = ASPECT_RATIO_SIZES[aspectRatio || '1:1'] || ASPECT_RATIO_SIZES['1:1'];
      if (
        ['openai_image', 'openai_compatible'].includes(resolved.provider.apiFormat) &&
        /^(gpt-image-1(?:[.-]|$)|chatgpt-image-)/.test(resolved.upstreamModel.upstreamModelId) &&
        size.width !== size.height
      ) {
        // GPT Image 1 系列只接受三档尺寸，按画面方向选择并保存实际请求尺寸。
        size = size.width > size.height
          ? { width: 1536, height: 1024 }
          : { width: 1024, height: 1536 };
      }

      if (leaseToken) await this.renewLease(taskId, leaseToken);
      let imageBuffer: Buffer;

      switch (resolved.provider.apiFormat) {
        case 'openai_image':
        case 'openai_compatible':
          ({ imageBuffer } = await this.callOpenAIImage(
            providerConfig,
            resolved.upstreamModel.upstreamModelId,
            prompt,
            size,
            idempotencyKey,
            referenceImage,
          ));
          upstreamSucceeded = true;
          break;
        case 'stability_image':
          ({ imageBuffer } = await this.callStabilityImage(
            providerConfig,
            resolved.upstreamModel.upstreamModelId,
            prompt,
            negativePrompt,
            size,
            idempotencyKey,
            referenceImage,
          ));
          upstreamSucceeded = true;
          break;
        default:
          throw new BadRequestException(`apiFormat "${resolved.provider.apiFormat}" 不支持生图`);
      }

      processingStage = '对象存储上传';
      if (leaseToken) await this.renewLease(taskId, leaseToken);
      const objectName = `images/${taskId}/${sequence}${leaseToken ? `-${leaseToken}` : ''}.png`;
      await this.objectStorageService.upload(objectName, imageBuffer, imageBuffer.length);

      processingStage = '对象存储生成预签名 URL';
      const presignedUrl = await this.objectStorageService.getPresignedUrl(objectName);

      processingStage = '钱包结算';
      if (leaseToken) await this.renewLease(taskId, leaseToken);
      const settlementMetadata = {
        taskId,
        imageId,
        sequence,
        imageCount,
        chargedImageCount: 1,
        perImageCost: chargeAmount,
        model: modelName,
      };
      const imageData = {
        status: 'SUCCESS',
        imageUrl: presignedUrl,
        imageKey: objectName,
        cost: chargeAmount,
        width: size.width,
        height: size.height,
        errorMessage: null,
      } as const;
      if (leaseToken) {
        await this.walletService.settle(userId, chargeAmount, idempotencyKey, `生图: ${modelName}`,
          settlementMetadata, (tx) => this.fenceLease(tx, taskId, leaseToken), async (tx) => {
            await tx.imageGenerationImage.update({ where: { id: imageId }, data: imageData });
          });
      } else {
        await this.walletService.settle(userId, chargeAmount, idempotencyKey, `生图: ${modelName}`, settlementMetadata);
      }
      settled = true;

      if (!leaseToken) {
        processingStage = '保存图片结果';
        await this.prisma.imageGenerationImage.update({ where: { id: imageId }, data: imageData });
      }

      await resolved.recordResult(true).catch((recordError: unknown) => {
        this.logger.warn(`记录上游成功结果异常: ${this.describeError(recordError)}`);
      });
    } catch (error) {
      const details = this.describeError(error);
      const message = `阶段=${processingStage}; ${details}`;
      if (reserved && !settled) {
        // The reservation is shared across attempts. A stale worker cannot
        // safely remove it after another worker has taken over; Redis expires
        // it automatically, and a successful retry reuses and settles it.
        if (!leaseToken) await this.walletService.refund(userId, idempotencyKey, `生图失败: ${message}`);
      }
      if (resolved && !upstreamSucceeded) {
        await resolved.recordResult(false).catch((recordError: unknown) => {
          this.logger.warn(`记录上游失败结果异常: ${this.describeError(recordError)}`);
        });
      }
      throw new Error(message);
    }
  }

  private describeError(error: unknown, fallback = '未知错误'): string {
    if (axios.isAxiosError(error)) {
      const rawData = error.response?.data;
      const rawText = Buffer.isBuffer(rawData)
        ? rawData.toString('utf8')
        : typeof rawData === 'string'
          ? rawData
          : undefined;
      let responseData: unknown = rawData;
      if (rawText) {
        try {
          responseData = JSON.parse(rawText);
        } catch {
          responseData = rawText;
        }
      }

      const data =
        responseData && typeof responseData === 'object'
          ? (responseData as Record<string, unknown>)
          : undefined;
      const nestedError = data?.error;
      const nestedErrorData =
        nestedError && typeof nestedError === 'object'
          ? (nestedError as Record<string, unknown>)
          : undefined;
      const responseMessage =
        (typeof data?.message === 'string' && data.message) ||
        (typeof data?.detail === 'string' && data.detail) ||
        (typeof nestedError === 'string' && nestedError) ||
        (typeof nestedErrorData?.message === 'string' && nestedErrorData.message) ||
        (typeof responseData === 'string' && responseData) ||
        error.message;
      const responseStatus =
        error.response?.status ||
        (typeof data?.status_code === 'number' ? data.status_code : undefined);

      if (responseStatus) {
        return `status_code=${responseStatus}, ${responseMessage}`;
      }
    }

    if (error instanceof Error) {
      const name = error.name || 'Error';
      const message = error.message?.trim() || '未提供错误消息';
      const code = 'code' in error && typeof error.code === 'string' ? `, code=${error.code}` : '';
      return `${name}: ${message}${code}`;
    }

    if (typeof error === 'string') {
      return error.trim() || fallback;
    }

    if (error && typeof error === 'object') {
      try {
        return JSON.stringify(error) || fallback;
      } catch {
        return fallback;
      }
    }

    return fallback;
  }

  private getErrorStack(error: unknown): string | undefined {
    return error instanceof Error ? error.stack : undefined;
  }

  /**
   * 调用 OpenAI Images API
   */
  private async callOpenAIImage(
    config: Record<string, any>,
    model: string,
    prompt: string,
    size: { width: number; height: number },
    idempotencyKey: string,
    referenceImage?: UploadedChatImage,
  ): Promise<{ imageUrl: string; imageBuffer: Buffer }> {
    const baseUrl = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const apiKey = config.apiKey;
    const timeout = config.timeout || 60000;

    // OpenAI size 参数格式: "1024x1024"
    const sizeStr = `${size.width}x${size.height}`;
    let body: FormData | Record<string, unknown>;
    if (referenceImage) {
      const form = new FormData();
      form.append('model', model);
      form.append('prompt', prompt);
      form.append('n', '1');
      form.append('size', sizeStr);
      form.append('image', new Blob([new Uint8Array(referenceImage.buffer)], {
        type: referenceImage.mimetype,
      }), `reference.${referenceImage.mimetype.split('/')[1]}`);
      // GPT Image 返回 Base64，不接受 response_format；兼容模型使用端点默认值。
      body = form;
    } else {
      body = {
        model, prompt, n: 1, size: sizeStr,
        ...(/^(gpt-image-|chatgpt-image-)/.test(model) ? {} : { response_format: 'url' }),
      };
    }

    const response = await axios.post(
      `${baseUrl}/images/${referenceImage ? 'edits' : 'generations'}`,
      body,
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          ...(referenceImage ? {} : { 'Content-Type': 'application/json' }),
          [UPSTREAM_IDEMPOTENCY_HEADER]: idempotencyKey,
        },
        timeout,
        maxContentLength: MAX_IMAGE_JSON_BYTES,
      },
    );

    const imageData = response.data?.data?.[0];
    if (!imageData) {
      throw new Error('上游返回了空的图片数据');
    }

    // 如果返回 URL，下载图片
    if (imageData.url) {
      const httpsAgent = await createImageDownloadAgent(
        imageData.url,
        this.config.get<string>('IMAGE_DOWNLOAD_ALLOWED_HOSTS', ''),
      );
      const imgResponse = await axios.get(imageData.url, {
        responseType: 'arraybuffer',
        timeout,
        maxContentLength: MAX_GENERATED_IMAGE_BYTES,
        maxRedirects: 0,
        proxy: false,
        httpsAgent,
      });
      assertImageContentType(imgResponse.headers['content-type']);
      return {
        imageUrl: imageData.url,
        imageBuffer: assertImageBuffer(Buffer.from(imgResponse.data)),
      };
    }

    // 如果返回 base64
    if (imageData.b64_json) {
      if (typeof imageData.b64_json !== 'string' ||
          imageData.b64_json.length > MAX_IMAGE_BASE64_LENGTH ||
          imageData.b64_json.length % 4 !== 0 ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(imageData.b64_json)) {
        throw new Error('上游 Base64 图片格式不合法或超过 20 MiB');
      }
      return {
        imageUrl: '', // 没有 URL，使用对象存储的预签名地址
        imageBuffer: assertImageBuffer(Buffer.from(imageData.b64_json, 'base64')),
      };
    }

    throw new Error('上游返回了未知格式的图片数据');
  }

  /**
   * 调用 Stability AI 生图 API
   */
  private async callStabilityImage(
    config: Record<string, any>,
    model: string,
    prompt: string,
    negativePrompt: string | undefined,
    size: { width: number; height: number },
    idempotencyKey: string,
    referenceImage?: UploadedChatImage,
  ): Promise<{ imageUrl: string; imageBuffer: Buffer }> {
    const baseUrl = (config.baseUrl || 'https://api.stability.ai').replace(/\/+$/, '');
    const apiKey = config.apiKey;
    const timeout = config.timeout || 120000;

    const formData = new FormData();
    formData.append('prompt', prompt);
    formData.append('model', model);
    formData.append('width', String(size.width));
    formData.append('height', String(size.height));
    if (referenceImage) {
      formData.append('image', new Blob([new Uint8Array(referenceImage.buffer)], {
        type: referenceImage.mimetype,
      }), `reference.${referenceImage.mimetype.split('/')[1]}`);
      formData.append('mode', 'image-to-image');
      formData.append('strength', '0.7');
    }
    if (negativePrompt) {
      formData.append('negative_prompt', negativePrompt);
    }
    formData.append('output_format', 'png');

    const response = await axios.post(
      `${baseUrl}/v2beta/stable-image/generate/${model}`,
      formData,
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'image/*',
          [UPSTREAM_IDEMPOTENCY_HEADER]: idempotencyKey,
        },
        timeout,
        responseType: 'arraybuffer',
        maxContentLength: MAX_GENERATED_IMAGE_BYTES,
      },
    );

    assertImageContentType(response.headers['content-type']);

    return {
      imageUrl: '',
      imageBuffer: assertImageBuffer(Buffer.from(response.data)),
    };
  }

  /**
   * 标记任务失败
   */
  private async failTask(taskId: string, errorMessage: string): Promise<void> {
    await this.prisma.imageGeneration.update({
      where: { id: taskId },
      data: {
        status: 'FAILED',
        errorMessage,
      },
    });
  }

  // ==================== 查询 ====================

  async getResultReference(userId: string, taskId: string, sequence: number) {
    const task = await this.prisma.imageGeneration.findUnique({
      where: { id: taskId },
      select: {
        userId: true, status: true, imageKey: true,
        images: { select: { sequence: true, status: true, imageKey: true } },
      },
    });
    if (!task || task.userId !== userId) throw new NotFoundException('作品不存在');

    // Only old single-image tasks lack rows. The parent key of a newer task
    // is the first successful result, not necessarily sequence zero.
    const result = task.images.length
      ? task.images.find((image) => image.sequence === sequence)
      : sequence === 0 ? task : null;
    if (result?.status !== 'SUCCESS' || !result.imageKey) {
      throw new NotFoundException('此作品不可用作参考图，请保存后手动上传');
    }
    const buffer = await this.objectStorageService.download(result.imageKey, MAX_CHAT_IMAGE_SIZE_BYTES);
    const type = detectImageType(buffer);
    if (!type) throw new BadRequestException('此作品不是 JPEG、PNG 或 WebP 图片');
    return { buffer, type };
  }

  /**
   * 查询任务状态
   */
  async getTask(userId: string, taskId: string) {
    const task = await this.prisma.imageGeneration.findUnique({
      where: { id: taskId },
      include: {
        images: {
          orderBy: { sequence: 'asc' },
        },
      },
    });

    if (!task) {
      throw new NotFoundException('生图任务不存在');
    }

    if (task.userId !== userId) {
      throw new BadRequestException('无权访问该任务');
    }

    // 如果图片 URL 是预签名的，可能需要刷新（7天过期）
    // 这里简单返回，前端可以缓存
    const modelDisplayNames = await this.getModelDisplayNames([task.model]);
    return this.serializeTask(task, modelDisplayNames.get(task.model));
  }

  /**
   * 获取生图历史（分页）
   */
  async getHistory(userId: string, page: number = 1, limit: number = 20, projectId?: string) {
    const where: Prisma.ImageGenerationWhereInput = { userId };
    if (projectId === 'unfiled') {
      where.projectId = null;
    } else if (projectId !== undefined) {
      await requireImageProject(this.prisma, userId, projectId);
      where.projectId = projectId;
    }

    const [items, total] = await Promise.all([
      this.prisma.imageGeneration.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: {
          images: {
            orderBy: { sequence: 'asc' },
          },
        },
      }),
      this.prisma.imageGeneration.count({ where }),
    ]);

    const modelDisplayNames = await this.getModelDisplayNames(items.map((item) => item.model));

    return {
      items: await Promise.all(
        items.map((item) => this.serializeTask(item, modelDisplayNames.get(item.model))),
      ),
      total,
      page,
      limit,
    };
  }

  private async getModelDisplayNames(modelNames: string[]): Promise<Map<string, string>> {
    const names = [...new Set(modelNames.filter((name) => typeof name === 'string' && name))];
    if (names.length === 0) return new Map();

    const models = await this.prisma.platformModel.findMany({
      where: { name: { in: names } },
      select: { name: true, displayName: true },
    });

    return new Map(models.map((model) => [model.name, model.displayName]));
  }

  private async serializeTask(task: any, modelDisplayName?: string) {
    const signedUrlByKey = new Map<string, Promise<string>>();
    const resolveImageUrl = async (
      imageKey: unknown,
      storedUrl: unknown,
    ): Promise<string | null> => {
      if (typeof imageKey === 'string' && imageKey.trim()) {
        let signedUrl = signedUrlByKey.get(imageKey);
        if (!signedUrl) {
          signedUrl = this.objectStorageService.getPresignedUrl(imageKey);
          signedUrlByKey.set(imageKey, signedUrl);
        }
        return signedUrl;
      }

      return typeof storedUrl === 'string' && storedUrl ? storedUrl : null;
    };

    const storedImages = Array.isArray(task.images) ? task.images : [];
    const images = storedImages.length
      ? await Promise.all(
          storedImages.map(async (image: any) => ({
            id: image.id,
            sequence: image.sequence,
            status: image.status,
            width: image.width,
            height: image.height,
            imageUrl: await resolveImageUrl(image.imageKey, image.imageUrl),
            cost: image.cost,
            errorMessage: image.errorMessage,
            createdAt: image.createdAt,
            updatedAt: image.updatedAt,
          })),
        )
      : task.imageUrl || task.imageKey
        ? [
            {
              id: `${task.id}:legacy:0`,
              sequence: 0,
              status: task.status,
              width: task.width,
              height: task.height,
              imageUrl: await resolveImageUrl(task.imageKey, task.imageUrl),
              cost: task.cost,
              errorMessage: task.errorMessage,
              createdAt: task.createdAt,
              updatedAt: task.updatedAt,
            },
          ]
        : [];

    const publicTask = { ...task };
    delete publicTask.model;
    delete publicTask.referenceImageKey;
    delete publicTask.referenceImageMimeType;
    delete publicTask.referenceImageSize;
    delete publicTask.requestKey;
    delete publicTask.requestHash;
    delete publicTask.leaseToken;

    return {
      ...publicTask,
      projectId: task.projectId ?? null,
      modelDisplayName: modelDisplayName || '已下线模型',
      referenceImage: task.referenceImageKey ? {
        url: await this.objectStorageService.getPresignedUrl(task.referenceImageKey),
        mimeType: task.referenceImageMimeType,
        size: task.referenceImageSize,
      } : null,
      imageUrl: await resolveImageUrl(task.imageKey, task.imageUrl),
      images,
    };
  }
}
