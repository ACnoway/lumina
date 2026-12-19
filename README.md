# Lumina - AI 聊天生图平台

> V1：用户端开箱即用的 AI 聊天 + AI 生图，管理端做稳做对。

## 项目结构

```
lumina/
├── apps/
│   ├── backend/          # NestJS 后端 API（端口 3001）
│   └── frontend/         # Next.js 前端（端口 3000）
├── packages/
│   └── shared/           # 共享类型、常量、DTO
├── nginx/
│   └── Dockerfile        # 内嵌单域名入口路由的 Nginx 镜像
├── docker-compose.yml       # Docker 部署：全部容器化，仅暴露 Nginx 入口端口
├── docker-compose.https.yml # 可选的内置 HTTPS 入口覆盖配置
├── docker-compose.dev.yml   # 本地开发：仅基础设施，暴露所有端口
├── turbo.json            # Turborepo 任务编排
├── pnpm-workspace.yaml   # pnpm workspace
└── .env.example          # 环境变量模板
```

## 技术栈

- **后端**：NestJS + TypeScript + Prisma + PostgreSQL + Redis + S3 兼容对象存储
- **前端**：Next.js (App Router) + TypeScript + Tailwind CSS
- **管理端**：`/admin` 已接入管理员 API、RBAC、审计日志、用户/钱包、模型/供应商、支付渠道、短信渠道和客服队列管理；可从已有 `CHAT` 平台模型中选择提示词优化模型；首次启动时仅在 `ADMIN_EMAIL` 尚无账号时创建管理员，不会自动提升已存在的普通账号
- **平台货币**：钱包、账本、模型价格和所有消费统一使用光子（符号 `✦`）；后台汇率 `1 人民币 = N 光子` 只用于充值换算，消费不套用汇率
- **包管理**：pnpm + Turborepo
- **部署**：Docker Compose 全容器化

## 快速开始

### 方式一：Docker 部署（推荐）

全部服务容器化，数据库/Redis/前后端走内网，仅通过 Nginx 暴露一个统一入口端口；生产 Compose 不再绑定本地 MinIO。

```bash
# 1. 配置环境变量
cp .env.example .env
# 编辑 .env，设置独立随机的 JWT_SECRET、支付/短信/对象存储加密密钥，以及数据库和管理员密码。
# 可用 openssl rand -hex 32 分别生成 JWT_SECRET 和三个配置加密密钥；生产环境不能保留空值或示例值。
# 启用支付时必须配置 PAYMENT_CONFIG_ENCRYPTION_KEY 和公网 PAYMENT_NOTIFY_BASE_URL；使用短信时必须配置独立的 SMS_CONFIG_ENCRYPTION_KEY。
# 若统一入口由 Nginx 代理 /api，回调基础地址应包含 /api，例如 https://example.com/api。

# 2. 构建并启动所有服务（默认 HTTP 入口）
pnpm docker:up
# 或
docker-compose up -d --build

# 3. 数据库迁移
# backend 启动时自动执行版本化迁移（prisma migrate deploy）
# 首次部署会执行 baseline；旧版 db push 初始化且 schema 同构的数据库会自动标记 baseline
# 如需查看状态：
docker exec -w /app/apps/backend lumina-backend pnpm exec prisma migrate status

# 4. 访问
# 前端: http://localhost:3000
# Swagger: http://localhost:3000/api/docs (通过前端代理)
```

**端口暴露说明：**
- 默认只暴露 Nginx 的 `3000` 端口
- HTTP 可继续由你自己的反向代理终止 TLS；使用外部反代时，应限制源站入口只能由受信代理访问
- 也可选用仓库内置 TLS：将 `fullchain.pem` 和 `privkey.pem` 放入 `.env` 的 `TLS_CERTIFICATE_DIR` 指向目录，再以 `docker compose -f docker-compose.yml -f docker-compose.https.yml up -d --build` 启动。HTTPS 默认映射宿主机 `443` 端口；启用后 HTTP 会重定向到 HTTPS。可用 `HTTPS_PORT` 修改宿主机端口
- `/api/` 转发到后端，其他路径转发到前端；图片通过后台配置的 S3 兼容服务预签名访问
- 后端 API、PostgreSQL、Redis、前端都不单独对外暴露
- 登录 `/admin` 的“模型与供应商”配置页，在“对象存储（S3 兼容）”中填写 Endpoint、对外 Endpoint、Region、Bucket、Path-style 和密钥；保存前会验证已有 Bucket，不会自动创建
- 数据库结构由 `apps/backend/prisma/migrations/` 版本化管理；旧 `db push` 数据库若与当前 schema 有差异，backend 会拒绝启动而不会自动改表

新账号默认不赠送光子。确需启用注册赠额时，可设置 `INITIAL_BALANCE`；应同时评估批量注册和上游消费风险。现有 `.env` 中的值不会因升级自动改变。
邮件验证码请求按来源每小时 20 次、全站每小时 500 次限流，密码登录按来源每 15 分钟 50 次、账号每 15 分钟 10 次限流；成功请求也计入额度。邮件发码接口统一返回提示，邮件投递失败需查看服务日志。部署多实例时须共用 Redis，且只有后端仅由受信任代理访问时才能启用 `TRUST_PROXY`。
邮箱和短信验证码在有效期内允许四次错误，第五次错误会使该验证码失效；输入正确后立即一次性消费，重新发送新验证码会重置错误次数。
发送验证码和登录接口须提供非空的 `account`、`email` 或 `phone`；未提供账号时返回 HTTP 400。
直接访问受保护页面时，登录成功会返回到原页面；从首页进入登录则返回首页。登录完成后使用完整页面导航，让新认证 Cookie 参与服务端路由检查，避免复用登录前预取的跳转结果。
绑定或更换手机号时，需要验证当前密码、已绑定邮箱或已验证手机号，并验证新手机号。密码或手机号变更成功后，原有登录令牌对后续请求失效，需要重新登录；已建立的长连接不会立即主动断开。
开发用 Compose 的 PostgreSQL、Redis 和 MinIO 端口仅绑定本机回环地址。
供应商修改 Base URL 或 API 格式时需要重新填写 API Key。新写入的供应商密钥使用独立的 `PROVIDER_CONFIG_ENCRYPTION_KEY` 加密；旧明文数据需要按[安全配置与轮换](docs/security-operations.md)执行迁移。

### 提示词优化模型

登录管理后台后，进入“模型与供应商 → 提示词优化模型”，从已经配置并有可用聊天上游的 `CHAT` 平台模型中选择并保存。生图页面的“优化提示词”会通过该模型调用现有聊天适配器，并按实际 token 用量计费。

生图结果单张最大 20 MiB；URL 下载和 Stability 图片响应需声明 PNG、JPEG 或 WebP 内容类型。OpenAI 兼容上游的 JSON 响应也有大小限制，超限或 Base64 格式错误会导致该次生图失败。

若上游通过 URL 返回图片，须设置 `IMAGE_DOWNLOAD_ALLOWED_HOSTS` 为可信下载域名的逗号分隔列表，例如 `images.example.com,cdn.example.com`。只接受精确匹配的 HTTPS 主机，不跟随重定向，DNS 结果必须全部为公网地址。默认留空会拒绝 URL 下载；Base64 和 Stability 二进制响应不依赖此配置。更改 Compose 环境变量后需重建 backend 容器使其生效。

聊天模型输入、输出单价均以光子/百万 token 配置，提示词优化使用同一单价；生图价格仍按张配置。实际费用四舍五入到 0.000001 光子，预扣至少 0.01 光子，结算可以使用未被其他请求预留的余额；余额不足时结算失败且不会扣成负数。输入和图片 token 为估算，不能保证预扣一定覆盖实际用量。

升级到百万 token 计价时，版本化迁移会将已有 `CHAT` 模型输入/输出价格乘以 1000，保持原实际单价，不更改历史账单或 `IMAGE` 价格。迁移前备份数据库，并停止旧版前后端及正在处理的请求；完成迁移后一起启动新版服务，避免旧代码按新单位计费。若迁移因旧价格格式异常失败，修复数据后依据 Prisma 迁移状态处理，切勿手动重复乘价。

`.env` 中的 `PROMPT_OPTIMIZER_MODEL` 仅用于后台尚未保存选择时的兼容兜底；它必须对应一个已存在的平台模型，且该模型应配置可用的聊天上游。

### 支付与充值

个人中心的充值页面只需要选择支付方式并填写人民币金额，不再让普通用户选择支付场景或具体支付渠道。创建前会确认当前光子余额、本次人民币金额、支付方式、预计到账光子和充值后的预计余额；最低充值金额为 0.1 元，页面会展示当前 `1 人民币 = N 光子` 的充值汇率。

充值订单只提交人民币金额和支付方式，不提交跨渠道通用的支付场景；支付宝 PAGE/WAP/PRECREATE、微信 H5/JSAPI/Native/APP，以及易支付 `mapi.php`/`submit.php` 由各自渠道实例配置决定。Adapter 返回统一的 `REDIRECT_URL`、`HTML_FORM` 或 `QR_CODE` 等支付动作；前端会在用户点击事件内先打开空白新标签页，再请求创建订单。`REDIRECT_URL` 只会跳转到无嵌入凭据的绝对 HTTPS 地址，`HTML_FORM` 会被惰性解析为一个 HTTPS `GET`/`POST` 表单的隐藏字段后，由 DOM 重建提交，不会直接执行渠道返回的原始 HTML。创建失败会关闭该标签页，个人中心页面始终保留。

充值汇率可通过登录用户接口 `GET /payments/recharge-settings` 读取；管理员仍通过
`GET/PATCH /admin/settings/currency` 配置汇率。

个人中心通过 `GET /payments/orders` 查询当前用户的待支付充值订单（默认包含 `CREATED` 和 `PENDING`，可按状态和时间排序）；查询会排除终态订单，并将已过期的 `CREATED/PENDING` 订单标记为 `EXPIRED`，不再提供支付入口。账单顶部单独展示待支付订单及其金额、预计到账光子、渠道、订单号和有效期；它们不是 `WalletTransaction`，不会伪装成余额流水。`POST /payments/orders/:orderNo/pay` 仅会恢复原有且未过期的 `CREATED/PENDING` 订单，复用订单号、金额、光子金额和汇率快照，不会创建第二笔业务订单。

个人中心“账单”仍通过 `GET /wallet/transactions` 获取实际余额流水，并按需调用
`GET /wallet/transactions/:id` 查看详情。聊天消费详情包含输入/输出 token 和模型，生图消费详情包含模型与图片张数；充值详情包含实付人民币、订单创建时汇率、实际到账光子、Lumina 订单号和支付平台订单号。历史流水会通过已有支付订单和生图任务数据兼容补齐详情。

支付订单创建只会进入 `CREATED/PENDING`，余额仅在渠道验签成功的异步通知或服务端明确确认已付款的查单后入账。成功后统一生成一条 `RECHARGE` 流水并更新余额；通知去重键包含状态，因此同一平台单号从 `PENDING` 到 `SUCCESS` 时不会漏掉成功入账，而相同状态的重复通知仍由既有幂等键保护。`return_url`、前端新标签页、轮询和“去支付”都不能直接改变余额，失败、关闭或过期订单也不能恢复入账。

为限制渠道请求，每个账号最多有 5 笔未过期且未确认付款的待支付订单；每 30 分钟最多创建 5 笔新订单（幂等重试不计入）、每分钟最多同步 30 次，重新生成支付动作每分钟最多 10 次。每个支付渠道在所有账号间共享每分钟 60 次创建或恢复请求、120 次主动查单的配额。相同订单 10 秒内重复同步会返回数据库中当前状态，等待中的查单尚未完成或查单失败时，该状态可能暂未更新；渠道回调和已确认付款的入账恢复不受主动请求限流。多实例须共用 Redis 和 PostgreSQL。

生产环境必须显式设置 `PAYMENT_NOTIFY_BASE_URL`，并确保最终的
`/payments/notify/:channelId` 能通过公网入口到达后端；支付渠道配置使用
`PAYMENT_CONFIG_ENCRYPTION_KEY` 加密保存，密钥变更前必须完成配置迁移。易支付 `baseUrl`、支付宝 `gateway` 与微信 `baseUrl` 必须是无嵌入凭据、查询串和片段的 HTTPS endpoint；易支付查单携带商户 key，禁止配置 HTTP 地址。
Docker 生产编排会设置 `TRUST_PROXY=true`，使微信 H5 下单可取得 Nginx 传递的真实客户端 IP；仅当后端只经受信任的反向代理暴露时才应启用该配置。

### 客服

用户可从首页或顶部导航进入 `/support`，每个用户拥有一个独立的客服会话，支持纯文本消息、历史记录、等待客服/等待用户/已结束状态和断线重连后的消息补齐。普通 `POST` 请求写入消息，后端通过 Redis 转发并使用带 Bearer Token 的 SSE 推送实时消息；SSE 建连失败或被边缘代理返回 524 时，前端会自动重连并轮询补偿消息；客服消息不进入 AI 聊天、Provider 或钱包计费链路。

管理员在 `/admin` 的“客服”页签中共享客服队列，可按状态、未读和关键词筛选，查看客户联系方式与消息、回复、标记已读、结束或重新打开会话。管理员回复和状态变更写入审计日志，但审计详情不保存完整消息内容。客服接口包括：

- 用户：`GET /support/conversation`、`GET/POST /support/conversation/messages`、`POST /support/conversation/read`、`GET /support/conversation/events`
- 管理员：`GET /support/admin/conversations`、`GET /support/admin/conversations/:id/messages`、`POST /support/admin/conversations/:id/messages`、`PATCH /support/admin/conversations/:id/status`、`POST /support/admin/conversations/:id/read`、`GET /support/admin/unread-count`、`GET /support/admin/events`

消息长度限制为 2000 个字符，用户发送频率限制为每分钟 20 条；停用账号不能访问接口，普通用户不能访问管理队列。
每个后端进程最多允许 200 条客服实时连接，同一账号最多 3 条（用户与管理员订阅合计）；超限时返回 429，客户端仍可通过轮询获取消息。多实例各自计数，Redis 订阅连接数也随实例数增加。

### AI 聊天图片

AI 聊天输入框支持 JPEG、PNG 和 WebP 图片，单张不超过 5 MiB，每条消息最多 4 张。图片会保存到后台配置的 S3 兼容对象存储，并随聊天历史显示；删除会话时会清理关联图片。管理员需要在“模型与供应商 → 平台模型”启用“此模型支持图片输入”，用户才可向对应模型发图。实现和 API 约定见 [聊天图片输入文档](docs/chat-image-input.md)。

每个账号最多保留 200 个聊天会话，并同时拥有 5 个等待中或处理中的生图任务。发送聊天和创建生图任务会先检查当前可用余额；生图按至少一张的价格检查，实际费用仍在处理时预扣和结算。

点击聊天输入区的“＋ → 上传图片”添加附件，模型选择区标注是否支持图片，预览区显示已选数量。手机端可通过“对话记录”打开会话抽屉。生图参考图使用同一套附件卡片和按钮样式，支持上传、更换、预览和移除。操作与验收范围见 [用户端 UI 优化](docs/ui-polish.md)。

管理员可为每个聊天模型设置上下文窗口；聊天页展示估算用量，并可将较早对话压缩为摘要。完整聊天记录仍保留，压缩会按当前模型 Token 用量计费。配置、接口和估算规则见 [AI 聊天上下文管理](docs/chat-context-management.md)。

### AI 生图工作台与参考图

`/image` 是普通生图页，`/canvas` 是独立的无限画布。可从首页、主导航、项目历史或生图页的「打开无限画布」进入。画布页左侧切换项目，中间整理图片，底部输入提示词并生成，右侧查看结果和跨项目作品库；手机上通过顶部按钮打开两侧抽屉。普通生图页不再加载画布布局和整组画布图片。

每个项目独立保存任务、图片位置、尺寸和视角。已有作品保留在「未分组」，可整组加入项目；删除项目不会删除图片或账单。首次启用项目功能前先应用 `20261219000000_image_projects` 迁移，独立画布页不需要额外迁移。详见[项目与画布](docs/image-workspaces.md)。

在首页选择「海岸灯塔」「暮色山湖」或「柠檬静物」，点击「用这条提示词」即可带入示例文字和画面比例，登录后也会保留选择。工作台支持拖入或粘贴参考图，按所选模型和张数显示预计费用；在提示词框按 `Ctrl+Enter` / `⌘+Enter` 可提交生成。

在历史记录中可逐张预览、下载作品。点击「在生图工作台打开」，可复用正反提示词，或选择一张成功生成的作品作为新参考图，无需手动下载再上传。填入示例、复用提示词和选图不会自动创建任务；提示词优化按实际 token 另计费。

生图支持可选上传一张 JPEG、PNG 或 WebP 参考图（最大 5 MiB），结合提示词参考图片创作或修改原图，也可继续仅使用文字。管理员需要在生图模型配置中开启“此模型支持参考图 / 图片编辑”（`supportsReferenceImage`，默认关闭），并确保关联上游均支持图片编辑。参考图会随任务保存并在结果和历史中展示。接口、存储、迁移及验证约定见 [生图参考图文档](docs/image-reference-input.md)。

### 手机号与短信认证

认证接口兼容原有邮箱参数，同时支持 `account`（邮箱或手机号）参数：

- `POST /auth/send-code`、`POST /auth/register/send-code`：根据邮箱或手机号发送登录/注册验证码；邮箱路径继续使用 SMTP，手机号路径使用已启用的短信渠道。
- `POST /auth/password-login`：`account + password`，账号可为邮箱或手机号。
- `POST /auth/login`：`account + code`，账号为邮箱时校验邮箱验证码，账号为手机号时校验短信验证码。
- `POST /auth/phone/send-code`、`PATCH /auth/me/phone`：登录用户绑定或更换手机号。

手机号注册用户可以不填写邮箱；邮箱注册用户可以在个人中心绑定手机号。邮箱和手机号在数据库中均为可选唯一字段，但业务层保证至少有一个，短信登录只允许已验证手机号。`/auth/me`、`/users/me` 和管理端用户接口只返回脱敏手机号（例如 `138****1234`），不会返回短信渠道密钥或验证码。

登录用户的顶部导航菜单优先显示昵称；未设置昵称时依次显示邮箱、脱敏手机号。

短信渠道位于 `apps/backend/src/modules/sms/`，包含 `MockSmsAdapter`、`AliyunSmsAdapter`、`TencentSmsAdapter` 和 `ChuanglanSmsAdapter`。创蓝使用统一应用 API Key 鉴权，请配置 `appId`、`appSecret` 和已审核的 `verify` 类型 `templateCode`；`endpoint` 可选，默认 `https://smssh.253.com`，只接受 HTTPS 域名基础地址，不要粘贴发送接口路径。模板须仅包含一个验证码变量，长度至少 6 位，有效期文案应为 5 分钟。管理端“短信渠道”的“验证配置”会只读检查鉴权、模板审核状态及变量兼容性，不发送短信；配置错误会显示具体原因。配置采用独立的 `SMS_CONFIG_ENCRYPTION_KEY` 加密，列表只返回脱敏摘要。Mock 渠道会把最近验证码短暂写入 Redis 的 `sms:mock:last-code:*`，仅用于测试，不写入数据库。

浏览器和公网代理使用 `POST /api/auth/register/send-code`，JSON 请求体为 `{"phone":"13800138000"}`；直接访问后端时去掉 `/api`。浏览器地址栏发出的 GET 返回 404 属于预期。供应商发送失败返回 503（`SMS_CONFIG_INVALID` 或 `SMS_UNAVAILABLE`），手机号格式和限流校验仍返回 400。创蓝 `201124`、模板配置与隔离测试方法见 [短信排障文档](docs/sms-chuanglan-troubleshooting.md)。

老用户迁移由 `20261009000000_add_phone_sms_auth` 完成：原有邮箱值保留，`email` 改为可空并新增可空唯一 `phone` 与 `phoneVerifiedAt`。注册只绑定本次已验证的邮箱或手机号。首次启动时，如果 `ADMIN_EMAIL` 尚无账号且配置了 `ADMIN_PASSWORD`，服务会创建管理员；已有普通用户不会因邮箱匹配而自动提权。需提升已有账号时，在运行中的 backend 容器内执行 `docker exec -w /app/apps/backend lumina-backend pnpm admin:promote -- admin@example.com`，并先确认目标邮箱归属。部署时先执行 `prisma migrate deploy`，再启动应用。

生产密钥要求、历史账号检查和加密配置轮换步骤见[安全配置与轮换](docs/security-operations.md)。

### 方式二：本地开发

```bash
# 1. 启动基础设施（PostgreSQL + Redis + 本地 MinIO S3 测试服务，暴露端口）
pnpm docker:dev

# 2. 安装依赖
pnpm install

# 3. 生成 Prisma Client
pnpm --filter @lumina/shared build
pnpm --filter backend prisma:generate

# 4. 运行数据库迁移
pnpm --filter backend prisma:migrate

# 5. 启动前后端开发服务
pnpm dev
# 或分别启动
pnpm backend:dev    # 后端 http://localhost:3001
pnpm frontend:dev   # 前端 http://localhost:3000
```

## 服务地址

| 地址 | 说明 |
|------|------|
| http://localhost:3000 | 前端首页 |
| http://localhost:3000/chat | 聊天页 |
| http://localhost:3000/image | 生图页 |
| http://localhost:3000/support | 客服页 |
| http://localhost:3000/admin | 管理后台 |
| http://localhost:3000/api/docs | Swagger API 文档（前端代理） |
| http://localhost:3000/health | 后端健康检查（前端代理） |

## Docker 网络架构

```
外部访问 ──→ [nginx:80]
              ├─ /              ──→ [frontend:3000]
              ├─ /api/*         ──→ [backend:3001]
              └─ /health        ──→ [backend:3001]

[backend:3001] ──→ [postgres:5432]
                  [redis:6379]
                  [S3 兼容对象存储]
```

- `lumina-network` 内部网络
- Docker 部署由 Nginx 将统一域名分发到前端和后端；对象存储由管理员配置，预签名 URL 直接指向其对外 Endpoint
- 本地开发使用 MinIO；E2E 使用隔离的 RustFS S3 兼容服务并仅绑定本机。E2E smoke 会在 fixture 阶段预先创建 Bucket，本地开发需自行创建。

## 后端模块结构

```
apps/backend/src/
├── main.ts               # 入口，Swagger + CORS + 验证管道
├── app.module.ts          # 根模块
├── app.controller.ts      # 健康检查
├── prisma/                # Prisma 数据库连接
├── redis/                 # Redis 连接
├── object-storage/        # S3 兼容对象存储客户端与热刷新
└── modules/
    ├── auth/              # 邮箱/手机号注册、密码/验证码登录、JWT
    ├── users/             # 用户管理
    ├── sms/               # 短信渠道协议、Adapter、配置和 Mock 渠道
    ├── wallet/            # 钱包/账本（预扣-结算-退回 + 幂等键）
    ├── payments/          # 支付渠道、订单、回调与充值入账
    ├── providers/         # 上游供应商（路由/熔断/限流）
    ├── chat/              # 聊天会话、流式输出
    ├── image/             # 生图任务、异步处理
    ├── support/           # 客服会话、消息、未读和 SSE
    ├── admin/             # 用户、钱包与运行概览管理 API
    └── audit/             # 管理员操作审计写入与查询 API
```

## 前端页面结构

```
apps/frontend/src/app/
├── layout.tsx             # 根布局
├── page.tsx               # 公开首页（展示 AI 生图与 AI 聊天入口）
├── login/                 # 登录页
├── register/              # 注册页
├── chat/                  # 聊天页
├── image/                 # 生图页
├── history/               # 历史记录
├── profile/               # 个人中心（充值、钱包和账单）
├── support/               # 用户客服会话
└── admin/                 # 管理后台
```

## 常用命令

```bash
# Docker 部署
pnpm docker:up              # 构建并启动全部容器
pnpm docker:down            # 停止全部容器
pnpm docker:logs            # 查看容器日志

# 本地开发
pnpm docker:dev             # 启动基础设施容器
pnpm docker:dev:down        # 停止基础设施容器
pnpm dev                    # 启动前后端开发服务
pnpm build                  # 构建所有包
pnpm lint                   # 代码检查
pnpm lint:fix               # 显式执行 lint 自动修复

# 后端
pnpm --filter backend prisma:studio    # Prisma 数据库可视化管理
pnpm --filter backend prisma:migrate   # 运行数据库迁移

# API/E2E 冒烟（需要 Docker；使用独立命名卷，不复用开发数据；Mock SMS 不调用真实供应商）
pnpm e2e:up
pnpm e2e:smoke
pnpm e2e:down
```

## 开发顺序

1. ~~项目脚手架~~ ✓
2. 用户模块 + 邮箱/手机号验证码登录（邮箱保留兼容；短信 E2E 使用 MockSmsAdapter）
3. 钱包/账本模块（预扣-结算-退回 + 幂等键）
4. 平台模型 + 上游供应商模块
5. 聊天页面 + 聊天 API + 流式输出
6. 生图页面 + 生图任务 + 扣费联调
7. ~~历史记录独立页面~~ ✓（真实后端端到端验证待补）
8. ~~生图持久化队列~~ ✓（真实 Redis/重启验证待补）
9. ~~管理端后端 + 审计 + UI~~ ✓（真实环境端到端验证待补）
10. ~~客服会话 + 管理队列 + SSE~~ ✓（已在 lch 隔离 E2E 验证）
11. 验证清单逐条验证
