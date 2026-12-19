// ==================== 用户角色 ====================
export type UserRole = 'USER' | 'ADMIN' | 'SUPER_ADMIN';

// ==================== 用户状态 ====================
export type UserStatus = 'ACTIVE' | 'SUSPENDED' | 'DELETED';

// ==================== 交易类型 ====================
export type TransactionType = 'RECHARGE' | 'CONSUME' | 'REFUND' | 'ADMIN_ADJUST';

export const PHOTON_SYMBOL = '✦';

export interface CurrencySettingsDto {
  code: 'PHOTON';
  name: '光子';
  symbol: typeof PHOTON_SYMBOL;
  photonPerCny: number;
}

// ==================== 支付相关类型 ====================
export type PaymentChannelType = 'EPAY' | 'ALIPAY' | 'WECHAT';
export type SmsChannelType = 'MOCK' | 'ALIYUN' | 'TENCENT' | 'CHUANGLAN';
export type PaymentMethod = 'ALIPAY' | 'WECHAT';
export type PaymentScene = 'WEB' | 'H5' | 'QR' | 'JSAPI' | 'APP';
export type PaymentOrderStatus =
  | 'CREATED'
  | 'PENDING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CLOSED'
  | 'EXPIRED'
  | 'REFUNDED';

export interface PaymentChannelMetadata {
  type: PaymentChannelType;
  name: string;
  methods: PaymentMethod[];
  scenes: PaymentScene[];
  capabilities: {
    query: boolean;
    close: boolean;
    refund: boolean;
  };
}

export interface PaymentChannelDto {
  id: string;
  name: string;
  type: PaymentChannelType;
  isActive: boolean;
  publicConfig?: Record<string, unknown> | null;
  metadata?: PaymentChannelMetadata;
  createdAt?: string;
  updatedAt?: string;
}

export interface PaymentAction {
  type: 'REDIRECT_URL' | 'HTML_FORM' | 'QR_CODE' | 'JSAPI' | 'APP' | 'NONE';
  url?: string;
  html?: string;
  content?: string;
  params?: Record<string, string>;
}

export interface PaymentOrderDto {
  orderNo: string;
  amount: string;
  currency: string;
  photonAmount: string;
  status: PaymentOrderStatus;
  paymentMethod: PaymentMethod;
  scene: PaymentScene;
  channel: Pick<PaymentChannelDto, 'id' | 'name' | 'type'>;
  action?: PaymentAction;
  expireAt: string | null;
  paidAt: string | null;
  createdAt: string;
}

export interface SmsChannelMetadata {
  type: SmsChannelType;
  name: string;
  capabilities: {
    send: boolean;
    testConnection: boolean;
  };
}

export interface SmsChannelDto {
  id: string;
  name: string;
  type: SmsChannelType;
  isActive: boolean;
  publicConfig?: Record<string, unknown> | null;
  metadata?: SmsChannelMetadata;
  configVersion?: number;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * User-visible payment orders that can still be paid. Terminal orders remain
 * available through the individual order endpoint, but are intentionally not
 * mixed into the pending-order list used by the profile and bill views.
 */
export type PayablePaymentOrderStatus = 'CREATED' | 'PENDING';

export type PaymentOrderSortField = 'createdAt' | 'expireAt';
export type SortDirection = 'asc' | 'desc';

export interface GetPaymentOrdersResponse {
  items: PaymentOrderDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// ==================== 消息角色 ====================
export type MessageRole = 'USER' | 'ASSISTANT' | 'SYSTEM';

// ==================== 生图状态 ====================
export type ImageStatus = 'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED';

// ==================== 错误码 ====================
export type ErrorCode =
  | 'INTERNAL_ERROR'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'INSUFFICIENT_BALANCE'
  | 'DUPLICATE_REQUEST'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_RATE_LIMITED'
  | 'CIRCUIT_BREAKER_OPEN';

// ==================== API 通用响应 ====================
export interface ApiResponse<T = unknown> {
  code: number;
  message: string;
  data: T;
}

// ==================== 认证相关 DTO ====================
export interface SendCodeDto {
  email?: string;
  phone?: string;
  account?: string;
}

export interface LoginDto {
  email?: string;
  phone?: string;
  account?: string;
  code: string;
}

export interface PasswordLoginDto {
  email?: string;
  phone?: string;
  account?: string;
  password: string;
}

export interface RegisterDto {
  email?: string;
  phone?: string;
  verificationMethod?: 'email' | 'sms';
  code: string;
  password: string;
  confirmPassword: string;
  nickname?: string;
}

export interface ChangePasswordDto {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export interface LoginResponse {
  accessToken: string;
  user: UserInfo;
}

export interface GetCurrentUserResponse {
  user: UserInfo;
  wallet: WalletInfo;
}

export interface UserInfo {
  id: string;
  email: string | null;
  phone: string | null;
  phoneVerifiedAt: string | null;
  nickname: string | null;
  avatar: string | null;
  role: UserRole;
  status: UserStatus;
}

// ==================== 钱包相关 DTO ====================
export interface WalletInfo {
  id: string;
  balance: number;
}

export interface WalletTransactionDto {
  id: string;
  type: TransactionType;
  amount: number;
  balance: number;
  reason: string;
  createdAt: string;
}

export interface GetBalanceResponse {
  balance: number;
  walletId: string;
}

export interface TransactionItem {
  id: string;
  type: TransactionType;
  amount: number;
  balance: number;
  reason: string;
  createdAt: string;
  metadata?: any;
}

export interface GetTransactionsResponse {
  items: TransactionItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface TransactionDetailBase {
  id: string;
  type: TransactionType;
  amount: number;
  balance: number;
  reason: string;
  createdAt: string;
}

export type TransactionDetail =
  | (TransactionDetailBase & {
      kind: 'CHAT' | 'PROMPT_OPTIMIZATION';
      model: string | null;
      inputTokens: number | null;
      outputTokens: number | null;
      totalTokens: number | null;
      sessionId: string | null;
      messageId: string | null;
    })
  | (TransactionDetailBase & {
      kind: 'IMAGE';
      model: string | null;
      taskId: string | null;
      imageId: string | null;
      sequence: number | null;
      requestedImageCount: number | null;
      chargedImageCount: number;
      perImageCost: number | null;
      taskCost: number | null;
    })
  | (TransactionDetailBase & {
      kind: 'RECHARGE';
      orderNo: string | null;
      providerTradeNo: string | null;
      orderAmountCny: number | null;
      paidAmountCny: number | null;
      exchangeRate: number | null;
      creditedPhotonAmount: number;
      paymentMethod: PaymentMethod | null;
      channelName: string | null;
      status: PaymentOrderStatus | null;
      paidAt: string | null;
    })
  | (TransactionDetailBase & {
      kind: 'OTHER';
    });

export type GetTransactionDetailResponse = TransactionDetail;

// ==================== 聊天相关 DTO ====================
export interface ChatSessionDto {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessageDto {
  id: string;
  role: MessageRole;
  content: string;
  tokens: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  usageEstimated?: boolean | null;
  cost: number | null;
  createdAt: string;
  attachments?: ChatAttachmentDto[];
}

export interface ChatContextUsageDto {
  model: string;
  contextWindowTokens: number;
  inputBudgetTokens: number;
  reservedOutputTokens: number;
  estimatedInputTokens: number;
  utilizationPercent: number;
  omittedMessageCount: number;
  compactedMessageCount: number;
  canCompact: boolean;
  hasSummary: boolean;
  fits: boolean;
}

export interface ChatAttachmentDto {
  id: string;
  mimeType: string;
  size: number;
  url: string;
}

export interface CreateChatMessageDto {
  sessionId: string;
  content: string;
}

export interface GetSessionsResponse {
  sessions: ChatSessionDto[];
  total: number;
  page: number;
  limit: number;
}

export interface GetMessagesResponse {
  messages: ChatMessageDto[];
  total: number;
  page: number;
  limit: number;
}

// ==================== 客服相关 DTO ====================
export type SupportConversationStatus =
  | 'WAITING_FOR_AGENT'
  | 'WAITING_FOR_USER'
  | 'CLOSED';

export type SupportMessageSenderType = 'USER' | 'ADMIN' | 'SYSTEM';

export interface SupportConversationDto {
  id: string;
  userId: string;
  user: {
    id: string;
    email: string | null;
    phone: string | null;
    nickname: string | null;
  };
  status: SupportConversationStatus;
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  userUnreadCount: number;
  adminUnreadCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SupportMessageDto {
  id: string;
  conversationId: string;
  senderType: SupportMessageSenderType;
  senderId: string | null;
  content: string;
  createdAt: string;
}

export interface SupportConversationResponse {
  conversation: SupportConversationDto;
}

export interface SupportMessagesResponse {
  messages: SupportMessageDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface SupportConversationsResponse {
  items: SupportConversationDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface SupportUnreadResponse {
  unreadCount: number;
}

export interface SupportMessageEvent {
  type: 'message';
  message: SupportMessageDto;
  conversation?: SupportConversationDto;
}

export interface SupportConversationEvent {
  type: 'conversation';
  conversation: SupportConversationDto;
}

export interface SupportReadyEvent {
  type: 'ready';
}

export type SupportSseEvent = SupportMessageEvent | SupportConversationEvent | SupportReadyEvent;

// ==================== 生图相关 DTO ====================
export interface OptimizePromptDto {
  prompt: string;
}

export interface OptimizePromptResponse {
  optimizedPrompt: string;
  cost: number;
}

export interface CreateImageTaskDto {
  projectId?: string;
  prompt: string;
  originalPrompt?: string;
  negativePrompt?: string;
  model: string;
  aspectRatio?: '1:1' | '9:16' | '16:9' | '4:3' | '3:4';
  imageCount?: number;
}

export interface ImageTaskImageDto {
  id: string;
  sequence: number;
  status: ImageStatus;
  width: number | null;
  height: number | null;
  imageUrl: string | null;
  cost: number | string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ImageTaskDto {
  id: string;
  projectId?: string | null;
  prompt: string;
  originalPrompt: string | null;
  negativePrompt: string | null;
  referenceImage: { url: string; mimeType: string; size: number } | null;
  modelDisplayName: string;
  status: ImageStatus;
  imageUrl: string | null;
  images: ImageTaskImageDto[];
  cost: number | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ImageHistoryResponse {
  items: ImageTaskDto[];
  total: number;
  page: number;
  limit: number;
}

export interface ImageProjectDto {
  id: string;
  name: string;
  revision: number;
  taskCount: number;
}

export interface ImageProjectLayoutDto {
  revision: number;
  nodes: Array<{ taskId: string; sequence: number; x: number; y: number; width: number }>;
  viewport: { x: number; y: number; zoom: number } | null;
}

export interface ImageProjectArtworksDto {
  items: Array<{
    taskId: string;
    sequence: number;
    src: string;
    prompt: string;
    width: number | null;
    height: number | null;
  }>;
  truncated: boolean;
}

// ==================== 管理端 DTO ====================
export interface AdminAdjustBalanceDto {
  userId: string;
  amount: number;
  reason: string;
}

export interface AdminUpdateUserStatusDto {
  userId: string;
  status: UserStatus;
}

export interface AdminUserDto extends UserInfo {
  wallet: WalletInfo | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminUsersResponse {
  items: AdminUserDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface CreateSmsChannelDto {
  name: string;
  type: SmsChannelType;
  config: Record<string, unknown>;
  isActive?: boolean;
}

export interface AdminOverviewResponse {
  users: {
    total: number;
    active: number;
    suspended: number;
  };
  wallets: {
    totalBalance: number;
  };
  models: {
    total: number;
    active: number;
  };
  providers: {
    total: number;
    active: number;
  };
  generatedAt: string;
}

export interface AuditLogDto {
  id: string;
  userId: string | null;
  action: string;
  resource: string;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface AuditLogsResponse {
  items: AuditLogDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface PromptOptimizerSettingDto {
  modelId: string | null;
  modelName: string | null;
}

export interface ObjectStorageConfigDto {
  configured: boolean;
  enabled: boolean;
  endpoint: string | null;
  publicEndpoint: string | null;
  region: string | null;
  bucket: string | null;
  forcePathStyle: boolean;
  accessKeyMasked: string | null;
  secretKeyMasked: string | null;
  updatedAt: string | null;
}

export interface ObjectStorageTestResponse {
  ok: true;
  bucket: string;
  message: string;
}

// ==================== 供应商/模型相关类型 ====================
export type ApiFormat =
  'openai_chat' | 'openai_compatible' | 'anthropic_messages' | 'openai_image' | 'stability_image';

export type ModelType = 'CHAT' | 'IMAGE';

export interface ChatModelPricing {
  input: number;
  output: number;
}

export interface ImageModelPricing {
  perImage: number;
}

export type PlatformModelPricing = ChatModelPricing | ImageModelPricing;

interface PlatformModelDtoBase {
  id: string;
  name: string;
  displayName: string;
  isActive: boolean;
  maxTokens?: number | null;
  contextWindowTokens: number;
  supportsVision: boolean;
  supportsReferenceImage: boolean;
  createdAt: string;
  updatedAt: string;
}

export type PlatformModelDto =
  | (PlatformModelDtoBase & {
      type: 'CHAT';
      pricing: ChatModelPricing;
    })
  | (PlatformModelDtoBase & {
      type: 'IMAGE';
      pricing: ImageModelPricing;
    });

export interface ProviderDto {
  id: string;
  name: string;
  apiFormat: ApiFormat;
  supportsStreaming: boolean;
  config: Record<string, any>;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UpstreamModelDto {
  id: string;
  platformModelId: string;
  providerId: string;
  upstreamModelId: string;
  priority: number;
  weight: number;
  isActive: boolean;
  upstreamPricing?: Record<string, any> | null;
  maxTokens?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProviderDto {
  name: string;
  apiFormat: ApiFormat;
  supportsStreaming?: boolean;
  config: Record<string, any>;
  isActive?: boolean;
}

export interface CreatePlatformModelDto {
  name: string;
  displayName: string;
  type: ModelType;
  pricing: Record<string, any>;
  maxTokens?: number;
  contextWindowTokens?: number;
  supportsVision?: boolean;
  supportsReferenceImage?: boolean;
  isActive?: boolean;
}

export interface CreateUpstreamModelDto {
  providerId: string;
  upstreamModelId: string;
  priority?: number;
  weight?: number;
  isActive?: boolean;
  upstreamPricing?: Record<string, any>;
  maxTokens?: number;
}
