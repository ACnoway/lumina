# Lumina 续开发交接

> 以下交接记录主要截至 2026-10-22，后续进展与验证请参见 [项目进度](progress.md)及当前代码。
> 本轮：用户端 UI 风格统一与附件入口优化已完成；`061ce8d`、`99356a8` 均先推送再由 `lch:/root/lumina` 拉取。最新前端 lint/类型检查/构建、20 项浏览器检查及完整隔离 E2E 通过，未部署生产。细节及版本范围见 [UI 优化](ui-polish.md)。以下保留已有模块交接记录。
> 当时的短信排障代码提交：`1f6fdb7`。
> 验证：远程短信专项 3 个套件 / 30 项、后端全量 28 个套件 / 150 项、前后端构建、隔离 E2E 及前端 API 代理检查通过。测试资源已清理；生产容器不变，生产模板仍需调整。

## 最新排障：创蓝注册短信（2026-10-22）

- 根因证据和配置修正见 [创蓝短信排障](sms-chuanglan-troubleshooting.md)：GET 产生预期 404，POST 400 对应供应商 `201124`；当前模板变量长度 4 位，系统要求 6 位，模板“10 分钟”与 Redis 5 分钟也不一致。
- 保持现有 6 位 / 5 分钟验证码协议。已补模板兼容性检查、可读管理端错误、安全公开发送错误、客户端 IP 限流透传和专项回归测试。模板需在创蓝侧改为至少 6 位变量、文案 5 分钟并审核通过；本次未修改生产模板、渠道配置或容器。
- 已按“本地提交推送 → `lch:/root/lumina` 快进拉取”完成上述测试与构建；本次改动文件 lint 为 0 错误（96 项格式警告）。全仓后端 lint 被既有客服模块 `support.service.ts:54` 的 `{}` 类型用法阻塞，未修改无关模块；隔离完整 E2E 和前端 `/api` 代理短信检查通过。
- 构建上下文修复 `48bf022` 排除了宿主持久化数据目录，独立 Docker 检查通过。专用 E2E 容器、网络、卷与本次应用测试镜像已清理；生产容器的 ID、启动时间、重启次数均未改变。源码已同步，未部署生产应用或更改真实模板。

以下保留历史模块交接记录。

## 当前模块：充值订单跳转支付与待支付订单（代码、后端专项与远程通用自动化验证通过；真实支付/浏览器联调待补）

- 充值页在创建前确认当前余额、人民币金额、支付方式、预计到账光子与充值后预计余额；支付有效期由订单数据展示。
- 支付场景改为跳转优先：支付宝优先 `WEB`、微信优先 `H5`，首选不可用时仅能改用同一支付方式支持的其他非二维码跳转场景，禁止静默回退 `QR`。
- 用户点击创建或“去支付”时同步打开新标签页；`REDIRECT_URL` 仅允许无嵌入凭据的绝对 HTTPS 地址，`HTML_FORM` 只惰性解析一个 HTTPS `GET`/`POST` 表单的隐藏字段，再用 DOM 重建提交，绝不直接执行渠道返回的原始 HTML。错误时关闭空白标签页，个人中心保留在原页面。
- 新增 `GET /payments/orders` 查询当前用户的 `CREATED/PENDING` 订单，并支持状态和时间排序；读取时同步过期状态。概览和账单展示待支付提示/卡片，待支付订单与 `WalletTransaction` 分开呈现。
- `POST /payments/orders/:orderNo/pay` 只恢复同一笔未过期的 `CREATED/PENDING` 订单，固定订单号、人民币金额、光子金额和汇率快照；不创建第二笔 `PaymentOrder`。
- 易支付 `baseUrl`、支付宝 `gateway` 和微信 `baseUrl` 仅接受无嵌入凭据、查询串和片段的 HTTPS endpoint；易支付查单携带商户 key，不能走 HTTP。
- 创建、恢复、返回页和前端轮询均不得充值；仅验签成功通知或服务端明确确认的查单可进入统一成功入账流程。成功仅生成一次 `RECHARGE` 流水，终态订单不能恢复入账；通知去重键包含状态，故同一平台单号 `PENDING → SUCCESS` 不会被前一条待支付通知吞掉。
- 生产 Docker 编排设置 `TRUST_PROXY=true`，仅信任内置 Nginx 转发的客户端 IP 以支持微信 H5；直连后端时保持默认关闭。
- 已按“提交推送 → `lch:/root/lumina` 快进拉取 → pnpm 8.15.0 验证”完成最终功能代码提交 `95df9aa` 的支付专项 3 个套件 / 29 项测试、全量 23 个套件 / 122 项测试、生产构建和隔离 Compose 冒烟；专用测试容器和数据卷已清理。通用 smoke 覆盖认证、RBAC、钱包/管理、聊天、生图、对象存储、历史和审计，不调用 `/payments`、不配置支付渠道，也不执行浏览器支付页。真实支付渠道交易及浏览器中的真实支付跳转仍需沙箱或商户凭据联调。

## 当前模块：用户账单详情（代码已实现，远程验证待完成）

- 新增用户账单详情接口 `GET /wallet/transactions/:id`，查询范围严格限制为当前用户的钱包流水。
- 聊天账单返回输入/输出/总 token 和模型展示名；生图账单返回任务张数、本笔计费张数、单张价格、任务总消耗和关联编号。
- 充值账单返回实际支付人民币、订单创建时汇率、实际到账光子、Lumina 订单号和支付平台订单号等信息。
- 充值新流水保存支付订单快照；旧流水通过支付幂等键反查订单，图片旧流水通过任务参数兼容补足张数；不新增数据库迁移。
- 个人中心账单采用行内按需展开详情，保留已有分页、筛选和金额展示规则。
- 本地后端 23 个测试套件 / 107 个测试通过，共享类型和后端类型检查通过；本机根级 pnpm 因 pnpm 11 与仓库 pnpm 8 锁文件不兼容未执行，待远程 `lch:/root/lumina` 验证后补提交和构建记录。

## 当前模块：用户侧统一展示模型名称（代码与远程验证通过）

- 平台模型 `name` 仍是服务端内部路由标识；用户账单、生图任务和历史记录统一展示 `displayName`。
- 用户钱包流水在响应层转换聊天、生图、提示词优化的模型名称，并替换/隐藏用户元数据中的内部模型名；管理员账本继续返回内部名。
- 生图用户接口返回 `modelDisplayName`，前端不再渲染内部 `model`；已有记录按当前平台模型配置动态解析，不新增数据库迁移。
- 模型被删除或历史数据无法关联时，用户侧显示“已下线模型”，不回退暴露内部名称。
- 本地已通过钱包 6 项、图片 11 项专项测试、共享类型编译、后端无写入类型检查和 E2E 脚本语法检查；本地生产构建受既有 `dist` 文件锁和前端缺失历史依赖影响。远程 `lch:/root/lumina` 已拉取提交 `3b71ab7`，完整测试（23 个测试套件 / 104 个测试）、生产构建和隔离 `pnpm e2e:smoke` 均通过，测试资源已清理。

## 当前模块：充值界面简化（代码与远程验证通过）

- 前台充值只保留支付方式和人民币金额，删除支付场景、具体支付渠道选择。
- 后端固定使用二维码场景，并按支付方式从已启用渠道中自动选择匹配配置；管理员支付渠道配置和回调链路保持不变。
- 最低充值金额前后端统一为 0.1 元。
- 新增 `GET /payments/recharge-settings`，前台展示当前 `1 人民币 = N 光子` 汇率；订单仍保存创建时的汇率快照。
- 提交 `074f6e2` 已推送并由 `lch:/root/lumina` 拉取；远程后端测试 23 个套件/102 个测试、生产构建和隔离 `pnpm e2e:smoke` 均通过，验证后已清理隔离容器、网络和卷。真实支付渠道交易仍需商户沙箱或生产凭据联调。

## 当前模块：支付查单误入账回归修复（已完成代码与远程验证）

- 创建订单只产生 `CREATED -> PENDING` 支付订单；余额只能由验签成功的支付通知，或服务端明确确认已付款的查单进入统一成功入口。
- 易支付 `code=1` 仅代表查单请求成功，不能代表订单已付款；未知状态、未付款状态和缺少支付金额/币种时必须保持不入账。
- 前端支付状态轮询只读取订单；主动同步接口保留给受控恢复使用，不能由浏览器创建订单后的自动轮询直接触发余额变化。
- 对外部署若由 Nginx 代理 `/api/`，`PAYMENT_NOTIFY_BASE_URL` 必须包含 `/api`，否则支付平台通知会落到前端而不是后端回调控制器。
- 本地支付相关 14 项测试通过；提交 `550dcbb` 已推送并由 `lch:/root/lumina` 使用 pnpm 8.15.0 完成全量测试（22 个测试套件 / 99 个测试）、生产构建和隔离 Compose `pnpm e2e:smoke`，结果通过且专用容器、网络和数据卷已清理。现有 smoke 未执行真实支付平台交易，部署前仍需配置并核对 `PAYMENT_NOTIFY_BASE_URL`，历史受影响订单需对账。

## 本次模块：聊天消息 Markdown 渲染

- `apps/frontend/src/app/chat/components/MessageList.tsx` 中的用户消息和 AI 消息均通过 `MarkdownContent` 渲染；`MessageInput` 保持纯文本输入，不做预览。
- 前端使用 `react-markdown`、`remark-gfm`、`remark-breaks` 和 `rehype-sanitize`，支持常用 Markdown/GFM 语法、单换行和安全清理，不渲染原始 HTML。
- 消息后端协议、数据库字段、SSE 流程和原始消息存储均不变；流式 AI 内容更新时继续实时渲染。
- 本地无法使用当前 pnpm 11 安装新增依赖；已在 `lch:/root/lumina` 使用仓库要求的 pnpm 8.15.0 生成并验证锁文件。
- 远程 `pnpm build`、`pnpm test`（21 个测试套件 / 92 个测试）和隔离 `pnpm e2e:smoke` 均通过；E2E 覆盖聊天 SSE 与历史链路，专用容器、网络和数据卷已清理。本次未新增浏览器自动化用例，Markdown 视觉细节仍建议在真实浏览器中抽样验收。
- 远程前端工作区的 Markdown 渲染专项检查通过：标题和粗体节点可生成，原始 `<script>` 标签不会输出。

## 平台光子货币规则

- 所有平台消费和模型价格统一使用光子，展示符号为 `✦`；管理员设置模型价格时直接填写光子数量。
- 现有模型价格、钱包余额和历史费用按数值 1:1 视为光子，不套用充值汇率。
- 后台汇率定义为 `1 人民币 = N 光子`，只在充值/支付成功入账前换算；汇率修改不影响既有余额、历史账单或消费价格。
- 后台货币接口为 `GET/PATCH /admin/settings/currency`，修改会写入审计日志；支付模块应使用 `SettingsService.convertCnyToPhoton()` 后再调用 `WalletService.recharge()`。

## 先读这份文档

Lumina 是一个 pnpm + Turborepo 单体仓库：Next.js App Router 前端、NestJS 后端、Prisma/PostgreSQL、Redis、MinIO，以及 OpenAI/Anthropic 兼容的聊天与生图上游。

开始工作前，以当前源码和可复现结果为准；冲突时优先级为：

```text
实际代码与运行结果 > Git 提交历史 > docs/progress.md > README
```

请保持小步、单模块开发。不要在同一次提交中重构无关模块、升级依赖或全仓格式化。

## 已完成模块

- 个人中心账单已接入用户自己的钱包流水，支持充值、消费、退款和管理员调整筛选、分页、余额快照和中文展示；消费金额显示为红色，管理员调整流水对用户可见。
- 个人中心已改为桌面端左侧导航、移动端横向标签导航；账户概览、充值与钱包、安全设置已分区展示，消费记录和个性化设置保留扩展入口。
- 登录/JWT、用户和钱包基础链路已实现；验证码投递可靠性已修复并有 mock SMTP 单元测试；钱包的预扣、结算、退款与并发/幂等保护已有单元测试。
- Provider、平台模型和上游映射已具备管理员 RBAC、审计日志、优先级/权重路由、基础限流与熔断。
- 聊天的会话、SSE 流式、钱包和 Provider 调用链已实现；真实上游端到端验证尚未完成。
- 生图前端、任务查询/历史、Redis 持久化队列、重试及启动恢复已实现。
- 生图恢复重试已向 OpenAI Images、OpenAI-compatible 和 Stability Image 请求透传稳定的 `Idempotency-Key: image:<taskId>`；mock Provider 会按键复用响应。
- 历史页已接入用户自己的聊天会话与生图任务，支持分页、加载、空状态和错误重试。
- 管理后台已接入概览、用户/账本、余额调整、模型、供应商、上游映射与审计日志；管理员可看到停用模型，普通用户仍只能看到启用模型。服务启动时会按 `ADMIN_EMAIL` 幂等初始化管理员账户。
- 管理后台平台模型已改为按 `CHAT/IMAGE` 类型展示光子计费表单；聊天模型填写 `input/output`，生图模型填写 `perImage`，前后端均拒绝不匹配或负数配置。
- 提示词优化模型配置使用已有的 `CHAT` 平台模型，后台选择写入 `system_configs`；`PROMPT_OPTIMIZER_MODEL` 只作为未保存后台配置时的兼容兜底。
- 管理后台供应商已改为 API Key、Base URL、请求超时和限流输入框；前后端均校验配置格式，列表和审计不暴露 API Key。
- 已建立独立 API/E2E Compose 环境，包含 PostgreSQL、Redis、MinIO、MailHog、mock Provider、backend 和 frontend；认证、RBAC、管理端用户状态启停/余额账本/审计、聊天、生图和管理配置旅程已在远程通过。
- CI 工作流已固定 Node 20 与 pnpm 8.15.0。
- 已建立 Prisma baseline migration；生产 backend 启动使用 `prisma migrate deploy`，并对旧 `db push` 数据库执行无差异校验后自动接管。

## 本次模块：个人中心账单功能

- 后端复用 `WalletTransaction`，在 `GET /wallet/transactions` 增加 `type` 筛选参数，不新增账单表或迁移。
- 前端账单列表展示充值、消费、退款和管理员调整；`CONSUME` 等内部枚举只在接口层使用，用户界面统一显示中文。
- 消费流水因为钱包服务以正数保存扣减金额，前端按交易类型转换为负向并使用红色显示；余额快照仍展示交易完成后的余额。
- 消费固定显示 `-`，充值固定显示 `+`，即使金额为 0 也不省略符号；管理员后台账本采用相同的金额方向和颜色规则。
- 账单金额和交易后余额最多显示小数点后 4 位，超过第 4 位直接截断而不四舍五入；其他页面金额格式保持原有规则。
- E2E smoke 已加入普通用户读取管理员余额调整和消费流水的断言；`5dcc692` 已在 `lch:/root/lumina` 通过生产构建、21 个后端测试套件 / 92 个测试和完整隔离冒烟，容器、网络和专用卷已清理。
- 符号修正提交 `f17399a` 已在 `lch:/root/lumina` 通过最新生产构建。
- 四位小数截断提交 `8501f98` 已在 `lch:/root/lumina` 拉取并通过生产构建，前端类型检查和页面生成均通过。

## 本次模块：提示词优化模型配置与真实调用 ✓

管理后台新增“模型与供应商 → 提示词优化模型”配置，可从已有的平台 `CHAT` 模型中选择并保存到
`system_configs`。后端只允许选择启用、存在可用聊天上游且格式兼容的模型；普通用户不能读取或修改该配置，
管理员修改会写入审计日志。删除或清空配置后，服务仍可读取 `.env` 中的 `PROMPT_OPTIMIZER_MODEL` 作为兼容兜底。

`POST /image/optimize-prompt` 已接入现有聊天 Provider/Adapter 路由，使用实际选中的模型调用上游，并按实际
输入/输出 token 结算；未配置或模型不可用时返回明确错误。生图页的优化按钮不再错误依赖是否存在 IMAGE 模型。

本地已通过 18 个 backend 测试套件/72 个测试、共享类型编译、Nest/Next 生产构建、lint 和 smoke 脚本语法检查。
提交 `6ee5917` 已推送并由 `lch:/root/lumina` 拉取；远程隔离 Compose 冒烟已验证后台选择、普通用户优化调用、
聊天模型路由、计费、RBAC 和审计，测试完成后已清理专用容器、网络和卷。

详细的功能范围、API 和限制见 `docs/progress.md`；已知风险见 `docs/known-issues.md`。

## 历史验证基线

以下命令已在当前依赖目录执行成功：

```powershell
Set-Location apps\backend
.\node_modules\.bin\jest.CMD --runInBand
.\node_modules\.bin\nest.CMD build

Set-Location ..\frontend
.\node_modules\.bin\next.CMD build
```

- 后端 Jest：18 个套件、72 个测试通过，包含 Settings、Admin 和 ImageService 的提示词优化覆盖。
- Nest 生产构建通过。
- Next 生产构建通过，包含 `/admin` 和 `/image` 路由。
- 新增/修改的认证文件已通过 Prettier 检查。

当前机器安装的是 pnpm 11，而仓库固定 pnpm 8.15.0。根级 `pnpm lint`、`pnpm test` 和 `pnpm build` 会因既有 `node_modules` 与 pnpm 版本不匹配而在执行任务前中止；不要为了绕过它删除或重建当前依赖目录。若要做完整根级验证，应先在干净环境使用 pnpm 8.15.0 与 lockfile 安装依赖。

根级和后端的 `lint` 是只读检查；需要自动修复时使用显式的 `lint:fix`。

## 当前外部环境阻塞

- 本机没有项目 `.env`，也没有运行 PostgreSQL、Redis、MinIO 或前后端服务；本地完整 E2E 仍需 Docker。
- mock SMTP、PostgreSQL、Redis、MinIO 和 mock Provider 的 API 最小旅程已在 `lch:/root/lumina` 通过并清理；真实 SMTP/Provider 与浏览器流程仍未验证。
- 管理端已在远程隔离 PostgreSQL/Redis 环境验证角色边界、用户状态启停、停用后的 JWT 拦截、余额调整、账本记录、供应商/模型/上游创建、配置脱敏、提示词优化模型选择、计费和审计；Provider 滑动窗口限流也已用真实 Redis 验证。真实供应商、浏览器流程和长期运行仍需补验。

## 本次模块：认证验证码投递可靠性（A-001）✓

本次已处理 `apps/backend/src/modules/auth/`，修复验证码邮件失败时的状态残留并补齐可 mock 的单元测试。

实现结果：`AuthService.sendCode()` 先原子占用独立 60 秒冷却 key，邮件成功后才写入 5 分钟验证码；邮件或 Redis 保存失败都会清理认证状态，登录和发送统一规范化邮箱，限频提示按剩余秒数返回。

已验证：

1. `auth.service.spec.ts` 的 6 个认证单元测试通过，SMTP 完全 mock。
2. 后端全量 Jest 的 14 个测试套件、50 个测试通过。
3. Nest 生产构建通过。
4. 未改变现有 `POST /auth/send-code` 与 `POST /auth/login` 的 API 路径或成功响应格式。

真实 SMTP、PostgreSQL、Redis 和 API/E2E 验收仍需在远程环境完成。

## 本次修复：管理员账户自动初始化 ✓

服务启动时读取 `ADMIN_EMAIL`，不存在且已配置 `ADMIN_PASSWORD` 时创建 `ADMIN` 账户和钱包；
密码以 bcrypt 哈希保存。已有普通用户不会自动提权，确认邮箱归属后需通过
在仓库根目录通过 `pnpm --filter backend admin:promote -- <email>` 显式提升；详见[安全配置与轮换](security-operations.md)。

## 本次模块：平台模型结构化计费表单 ✓

管理后台的平台模型新建表单已移除计费 JSON 文本框，改为按模型类型显示价格输入：
`CHAT` 使用每百万 token 的 `input/output`，`IMAGE` 使用每张图片的 `perImage`。旧的每千 token 价格由数据库迁移乘以 1000，实际单价不变。
前端提交前校验非负有限数字；后端 DTO 校验字段集合和类型，service 在创建及更新（含模型类型切换）时再次校验。
共享类型同步收窄为按类型的计费结构，并新增 9 项校验测试。

## 本次模块：供应商结构化配置表单 ✓

管理后台的供应商新建表单已移除 JSON 文本框，改为四个结构化输入：API Key、Base URL、请求超时（毫秒）和限流（次/分钟）。切换 API 格式时会带出 OpenAI、Anthropic 或 Stability 的默认地址和超时时间，并保留管理员自定义的值。

前端提交前校验 HTTP(S) 地址和正整数；后端 DTO 与 service 对支持字段、API Key、Base URL、超时和限流做校验，同时允许旧配置缺省非必填字段。API Key 使用密码输入框，供应商列表只展示非敏感配置摘要，既有审计逻辑也不会记录密钥。

新增 `provider-config.spec.ts`，覆盖合法配置、空密钥、非法 URL、非整数超时、无效限流、多余字段和 service 直接调用保护，共 7 项测试。

## 本次模块：管理端用户状态与余额审计 E2E 验证 ✓

`tests/e2e/smoke.mjs` 已补充管理员检索用户、获取详情、停用/恢复用户、停用期间 JWT 访问拒绝、余额调整、账本查询及审计前后值断言；普通用户访问管理用户接口也有 403 断言。

本地已通过 smoke 脚本语法和 diff 检查；提交 `ad02762` 已推送并由 `lch:/root/lumina` 拉取。远程隔离 Compose 冒烟测试通过，随后已清理该测试项目及其专用卷。

## 本次模块：Provider 滑动窗口限流（P-001）✓

Provider 限流已从按分钟编号的 `INCR + EXPIRE` 固定窗口改为 Redis ZSET + Lua 原子滑动窗口。脚本使用 Redis 服务端时间，清理窗口外请求后再判断和写入配额，避免多实例时钟差异及并发竞态。

新增 Redis 限流脚本单测、Provider key/参数单测，并在 E2E smoke 中将聊天上游限额设为 1，验证同一窗口第二次请求被路由层拒绝。提交 `3a61940` 已在 `lch:/root/lumina` 的隔离 Compose 环境通过。

## 本次模块：生图恢复的上游幂等（I-001）✓

生图任务继续使用 `image:<taskId>` 作为钱包幂等键，并将同一个稳定键透传到 OpenAI Images、OpenAI-compatible 和 Stability Image 的 `Idempotency-Key` 请求头。这样任务在上游已完成、但本地状态尚未落库而被恢复时，支持该约定的上游可以复用原请求结果，不会因为 Lumina 重试而创建新的生成请求。

新增图片服务单测，覆盖任务键从处理链路传入两类请求封装并出现在 HTTP 请求头；E2E mock Provider 也会按键缓存图片响应。提交 `1001ed1` 已在 `lch:/root/lumina` 的隔离 Compose 环境通过完整 smoke，真实供应商是否执行幂等仍取决于其 API 契约，后续可在配置真实 Provider 后做受控验证。

## 本次模块：生产数据库 baseline migration（D-001）✓

新增 `apps/backend/prisma/migrations/20260917000000_baseline/migration.sql`，由当前
`schema.prisma` 生成并经过 SQL 内容比对；backend 新增 `prisma:migrate:deploy` 与
`prisma:migrate:status` 脚本。

生产镜像不再在启动时执行 `db push`，改由 `docker-entrypoint.sh` 执行
`prisma migrate deploy`。对于历史上由 `db push` 初始化、但没有 `_prisma_migrations`
的数据库，入口仅在 `prisma migrate diff --exit-code` 确认数据库与当前 schema 完全一致后
执行 `migrate resolve --applied 20260917000000_baseline`；有差异或其他迁移错误时拒绝启动，
避免静默改表。

已验证：本地 schema 校验、baseline SQL 与 `prisma migrate diff` 一致性检查、backend
17 个测试套件/64 个测试和 Nest 构建通过；`lch:/root/lumina` 的既有数据库成功完成
baseline 接管，独立空库成功执行 baseline，完整 API/E2E smoke 通过，生产 backend
健康检查和 `prisma migrate status` 均正常。E2E 专用容器、网络和卷已清理。

## 本次模块：验证工具链安全化（A-003）✓

根级 `lint` 和后端 `lint` 现在都是只读检查；新增根级、后端和前端的
`lint:fix` 显式修复命令，并在 Turborepo 中注册对应任务。管理端供应商响应的
API Key 脱敏逻辑改为复制配置后删除敏感字段，消除了只读 lint 的实际未使用变量错误。

远程 `lch:/root/lumina` 使用 pnpm 8.15.0 验证通过：根级 lint（0 errors，保留历史
格式 warning）、17 个测试套件/64 个测试和根级 build；最终提交的隔离 E2E smoke
也已通过并清理全部专用容器、网络和卷。现有 Prettier 格式 warning 未全仓自动修复，
后续可按文件分批处理。

## 随后的开发顺序

1. 配置真实 SMTP 和真实 AI Provider 后，补做受控认证、聊天、生图与浏览器流程验收。

## 关键约束

- 只能让用户读取和修改自己的聊天、图片历史和钱包数据。
- 普通 `USER` 不得读取或修改管理配置；所有敏感管理员 mutation 必须保持 RBAC 与 AuditLog。
- 所有收费上游调用遵循 `preDeduct → upstream → settle/refund`，重试不能重复扣费。
- Provider 路由逻辑保持在 Provider/Adapter 层；不要把供应商分支堆进 ChatService 或 ImageService。
- 不要把未配置外部服务时的构建或单元测试通过，表述为生产可用或端到端验证完成。

## 开发完成后的交接模板

```text
## Changed
本次模块与边界

## Files
涉及的文件

## Tests
新增/执行的测试和结果

## Build
构建与静态检查结果

## Existing Problems
发现但未处理的问题

## Next
下一项推荐任务与前置条件
```
