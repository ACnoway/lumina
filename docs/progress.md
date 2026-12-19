# Lumina 开发进度

## 2026-12-19：独立无限画布

- `/canvas` 与 `/image` 分开。新增独立画布列表、选择和抓手、底部创作栏、结果与作品库、手机抽屉，以及首页、主导航、生图和历史入口。普通生图页保留表单和项目选择，不再嵌入画布。
- 两种模式复用提交、幂等恢复、参考图、估价和项目接口。已有项目无需转换；相对前一版 P0，无新增数据库迁移或依赖。详见[项目与画布](image-workspaces.md)。
- `4735d50` 通过远程前端 5 组回归。独立前端副本的 Chromium 模拟 API 验证登录回跳、普通页不加载画布、拖图与抓手、比例还原、作品复用、参数提交、切换草稿、首次生成建画布和手机抽屉；检查 320、390、768、1024、1366 px 宽度。未部署生产或调用真实上游。

## 2026-12-19：多项目工作区与无限画布（P0）

- 生图页新增项目管理、未分组作品归档、按项目生成与恢复任务，历史页支持全量、未分组及项目筛选。旧任务保持未分组。每个项目展示最近 500 张成功作品，可拖动、缩放、调整尺寸、自动排列、预览、打开详情并继续改图。
- 布局和视角存入 PostgreSQL；版本冲突阻止旧窗口静默覆盖。新增项目隔离、请求幂等、画布几何、保存队列及隔离数据库集成测试。发布需要应用 `20261219000000_image_projects` 并更新 Prisma Client，详见[项目与画布](image-workspaces.md)。
- `9d10291` 在远程开发环境验证：5 组前端回归脚本、后端 5 个套件共 51 项通过。独立 PostgreSQL 16 容器完成全部迁移，并验证布局并发、旧图归档、项目删除及幂等重放；未迁移业务库。独立前端副本搭配模拟 API 的 Chromium 检查通过，覆盖画布拖动、缩放、刷新恢复、项目创建与切换、草稿隔离、详情、冲突、删除和 320/390/768/1366 px 布局。未部署生产服务或调用付费上游。

## 2026-12-19：生图示例与作品二次创作

- 首页提供三组原创插画示例，登录回跳保留示例。工作台支持拖放、粘贴、快捷提交、按张估价和余额提示；历史记录可查看整组作品，分别复用提示词或选取单张作为参考图。
- 新增当前用户作品读取接口，按任务和子图序号取图，检查归属、成功状态、文件签名和 5 MiB 上限。复用原有提交、幂等与计费流程，无新增数据库迁移、环境变量或运行依赖。前后端需配套更新，详见[生图参考图文档](image-reference-input.md)。
- 已通过前后端类型检查、前端生产构建、前端回归脚本和后端三个相关套件（50 项）。模拟 API 的浏览器验证覆盖登录回跳、估价、附件、历史回填及快捷提交，在 320、390、768、1366 px 宽度检查布局。未调用真实付费模型。

## 2026-11-15：支付与账务正确性（静态验证通过，动态测试未完成）

- 微信使用订单总额核对优惠券支付、单独保存用户实付，并对 API 原始响应正文验签；支付宝回调核对 `app_id` 和 `seller_id`。
- 支付订单保存渠道配置版本；渠道更新保留历史密文，回调、主动查单、支付恢复和密钥轮换均使用/保留对应版本。后台支付渠道配置支持编辑，支付宝需补录 `sellerId`。
- 延迟到达但渠道确认在有效期内完成的支付可幂等补记。钱包充值/结算/管理员调账改用数据库原子增减及余额条件更新。
- 提示词优化幂等键改用 UUID；聊天流、上下文压缩和提示词优化设置 7 分钟上游总时限。缺失 token 用量时估算并记账，部分已交付聊天内容结算；结算后的状态记录或消息保存故障不触发误导性退款/失败响应。
- 新增微信/支付宝签名和金额用例、Epay 时间解析、支付版本、迟到回调、钱包和 AI 计费回归用例。共享类型、backend/frontend TypeScript、Prisma schema 校验、改动文件 ESLint 和 diff 检查通过；本地未运行 Jest 或构建。
- 提交 `08472bf` 已推送并由 `lch:/root/lumina` 拉取，远端 Prisma Client 生成成功。远端全量 `pnpm test` 近 16 分钟没有结果，随后 SSH banner 超时。按用户要求不再运行动态测试；全量测试结果未知，真实支付沙箱联调未做。

## 2026-10-30：AI 聊天上下文管理（代码与远程验证通过）

- 为平台聊天模型增加独立上下文窗口配置，保留 `maxTokens` 作为最大输出限制；聊天页显示估算输入用量并提供有偿上下文压缩，完整记录保留。
- 提交 `7633a05` 实现功能与说明，提交 `39e8a0b` 调整 E2E 限流断言顺序；均先推送再由 `lch:/root/lumina` 快进拉取。远端生成 Prisma Client 后，全量 Jest 30 个套件 / 171 项通过；后端和前端生产构建通过；隔离 `pnpm e2e:smoke` 覆盖上下文窗口、三轮聊天、压缩、摘要与账单、原始历史保留，并完整通过。
- E2E 专用容器、网络和数据卷已清理，生产服务未部署、未更改；构建保留一条现有聊天图片 `<img>` 性能提醒。远端首次 E2E 暴露限流断言受新增上下文流程耗时影响，已将断言前移到时间窗内并重跑通过。

## 2026-10-28：聊天计价与预扣

- 聊天及提示词优化改用光子/百万 token；数据库迁移将已有聊天模型单价乘以 1000，保持实际价格。
- 聊天预扣与上游请求使用相同输出上限；超出预扣的费用可使用未被其他请求预留的余额，余额不足时结算失败。费用统一按六位小数记录。

> 以当前源码和可复现验证为准。这里将“代码已实现”和“在完整外部服务环境中已验证”分开记录，避免把页面、接口或模块存在误写成可直接交付。

## 当前模块：用户端 UI 风格与附件入口（2026-10-22，代码与远程验证通过）

- 聊天输入区改为一体面板和“＋ → 上传图片”入口，展示模型能力、格式/大小/数量限制、选图预览和就近错误提示；非法选择不再锁住纯文本发送，补充中文输入法组合输入保护。
- 补充模型加载、空列表和失败重试状态；手机端新增模态会话抽屉，新建/切换/删除均可操作，删除入口不再依赖悬停。
- 生图参考图改为统一附件卡片，公共按钮、图标、辅助文字和键盘焦点风格复用；同步 README、图片输入文档与 [UI 说明](ui-polish.md)。
- 功能提交 `061ce8d`、手机端导航补充 `99356a8` 均先本地提交推送，再由 `lch:/root/lumina` 快进拉取。最新前端 lint、类型检查、生产构建通过；保留一条原有动态聊天图片性能建议，无 lint 错误。
- 最新生产构建在临时本机端口通过 20 项 Chromium 浏览器检查，页面脚本异常 0 项，覆盖附件边界/错误恢复/模型状态/输入法及手机会话抽屉；聊天 320/390/768px、生图 320/390/768/1366px 无水平溢出，桌面与手机截图复核通过。完整隔离 `pnpm e2e:smoke` 通过，验证方法和版本范围见 [UI 说明](ui-polish.md)。
- 已清理本次 E2E 容器、网络、三个专用卷、三个测试应用镜像，以及临时 3100 前端、浏览器脚本/依赖/字体目录。生产五个容器 ID、启动时间和重启次数与测试前完全一致；本次只同步源码，未部署生产。

## 当前模块：AI 生图参考图（2026-10-22，代码与远程验证通过）

- 生图页增加可选单张参考图，支持预览、替换、移除及模型切换提示；结果和历史展示原参考图。
- 生图模型新增独立 `supportsReferenceImage` 能力开关，默认关闭；新增版本化数据库迁移。请求在入队前检查能力与 JPEG/PNG/WebP 文件签名，单图最大 5 MiB。
- OpenAI 兼容接口使用 multipart `/images/edits`；Stability 透传参考图及图生图参数。参考图保存在对象存储，异步任务重试可恢复，存储迁移包含参考图。
- 增补单元测试和隔离 E2E，包含上游实际接收原图字节、历史和对象读取、非法上传及原有文字流程；按用户要求先提交推送，再在 `lch:/root/lumina` 拉取测试。详见 [生图参考图文档](image-reference-input.md)。
- 功能提交 `fefec8e` 在远程通过后端全量 28 个套件 / 162 项测试、前后端生产构建、改动文件 lint 和脚本语法检查。完整表单测试提交 `cfbad20` 覆盖六个文字字段与单张参考图同时上传；边界修复 `20b1c5a` 再次完成后端构建和 lint，最新 `dist` 同步至本次隔离 E2E 后端容器后，完整 `pnpm e2e:smoke` 通过；测试数据库 12 项迁移均已应用。
- 浏览器已确认后台开关保存状态、支持参考图的模型标识和选图后预览/移除入口，并通过前端 `/api` 代理实际提交参考图任务，确认生成成功、计费及结果中的参考图回显。使用 Mock 上游完成协议验证，真实模型出图效果仍需配置对应上游联调；本次仅同步源码和测试，未部署生产服务。
- 专用 E2E 容器、网络、三个数据卷和本次构建的测试应用镜像均已清理；生产五个容器 ID、启动时间及重启次数与测试前一致。

## 当前模块：创蓝注册短信 404 / 400 排障（2026-10-22，代码和远程测试/构建通过，生产模板待调整）

- 日志确认 GET 访问 POST 专用发送路由产生 404；POST 400 的上游原因是 `201124 白模板匹配错误`。当前启用模板变量长度为 4 位、文案为 10 分钟，与系统 6 位 / 5 分钟要求不符；未修改生产配置或容器。
- 创蓝配置验证增加单变量及长度兼容性检查，管理接口返回可操作的配置错误；公开发送失败返回安全的 503，保留失败清理和重试行为；拒绝带接口路径的 endpoint。
- 注册和登录短信接口透传客户端 IP，避免全站共享 `unknown` 限流桶；验证码改用安全随机数并集中定义长度。
- 新增路由、模板及短信失败重试回归测试，更新管理端提示、README、认证方案和 [排障文档](sms-chuanglan-troubleshooting.md)。提交 `1f6fdb7` 已先推送再在 `lch:/root/lumina` 拉取；短信专项 3 个套件 / 30 项、后端全量 28 个套件 / 150 项、前后端构建通过。改动文件 lint 0 错误；全仓后端 lint 有既有客服模块 `{}` 类型错误。隔离完整 E2E、前端代理注册短信 POST 200 / GET 404 及 Mock 六位验证码检查通过。
- 构建隔离修复 `48bf022` 排除宿主 PostgreSQL / Redis / MinIO 数据目录，独立 Docker 检查通过。专用容器、网络、数据卷和本次应用测试镜像已清理；生产容器 ID、启动时间、重启次数均未变化。当前仅同步源码，未部署生产容器，真实短信仍需模板调整与送达验收。

## 当前模块：AI 聊天图片输入（代码实现中，远程验证待完成）

- 聊天消息支持 JPEG、PNG、WebP 图片，单张上限 5 MiB、每条消息最多 4 张、总请求体上限 22 MiB；前后端校验文件类型和大小。
- 图片保存在已配置的 S3 兼容对象存储，聊天历史通过预签名 URL 返回；删除会话时清理图片，变更存储位置时迁移聊天附件。
- 新增平台模型“支持图片输入”配置；仅明确启用识图的聊天模型接收图片。OpenAI 兼容和 Anthropic 适配器支持多模态请求，并把历史图片继续带入上下文。
- 新增 Prisma 迁移、接口/部署文档、图片校验及适配器转换单测，并将图片上传与历史读取加入隔离 E2E smoke。待本地提交推送后在 `lch:/root/lumina` 执行完整测试、构建和隔离 E2E 验证。

## 本次模块：客服会话与共享客服队列（代码与远程验证通过）

- 新增独立 `SupportConversation` / `SupportMessage` Prisma 模型和迁移：用户、客服消息、会话状态、最后消息摘要、用户/管理端未读数分别存储并建立查询索引；不修改 `ChatSession`、`ChatMessage` 或计费链路。
- 用户端新增 `/support`，支持获取会话、纯文本消息、历史消息、等待客服/等待用户/已结束状态、用户侧已读和带 Bearer Token 的 SSE 实时回复；断线后重新拉取最近历史消息再重连。
- 管理端 `/admin` 新增“客服”页签：共享队列、客户联系方式脱敏、状态/未读/关键词筛选、消息查看、回复、标记已读、结束和重新打开；顶部显示管理端未读消息总数。
- 新增 `GET/POST /support/conversation*`、`GET /support/admin/*` 等接口。管理员回复和状态变更使用已有 `AuditService` 写审计，详情只包含会话和状态元数据，不保存消息全文。
- Redis 新增发布、独立订阅客户端和 SSE 心跳基础；用户消息频率限制为每分钟 20 条，消息最大 2000 字符。
- 针对线上 `api/support/conversation/events` 反复返回 524 的场景，补充 SSE `ready` 握手识别、仅覆盖握手阶段的 35 秒建连超时、指数退避重连和 5 秒轮询补偿；服务端在 Redis 订阅成功后才发送 `ready`，前端握手成功后不会因计时器误断开健康长连接。用户端和管理端会自动同步消息并显示实时连接降级提示，不再依赖手动刷新。Nginx 为两个客服 SSE 地址增加直通后端、关闭缓存/缓冲、清空 `Connection` 头和 600 秒读写超时。
- 管理后台“客服”导航增加未读消息徽标：0 不展示、1–99 显示实际数值、超过 99 显示 `99+`；页面轮询、客服 SSE 事件和已读操作均从服务端刷新真实未读总数。
- 已新增第一阶段数据库迁移、共享类型和前端/后端实现。本地已重新生成 Prisma Client，并通过共享类型编译、前后端 TypeScript 检查、Prisma schema 校验和 E2E 脚本语法检查；本地 Jest 通过 22 个测试套件 / 106 个测试，认证和用户套件因现有 bcrypt 原生绑定缺失未能启动，前端 Next lint/build 受本机 `.next/cache` 权限锁和无输出阻塞。
- 功能提交 `5ac29d9`、客服 SSE E2E 提交 `0875a95` 已推送并在 `lch:/root/lumina` 使用 pnpm 8.15.0 验证：后端类型检查通过，全量 Jest 24 个测试套件 / 125 个测试通过，根级生产构建通过，隔离 Compose E2E（含客服完整旅程、客服 SSE 实时回复、聊天 SSE、生图、对象存储和权限/审计）通过；E2E 迁移、容器、网络和专用数据卷已清理。
- 修复提交 `6105481` 已推送并在 `lch:/root/lumina` 重新验证：共享类型编译、前后端生产构建、全量 Jest 24 个测试套件 / 125 个测试和隔离 Compose E2E 均通过；客服 SSE 实时回复验证通过，E2E 资源已清理。
- 提交 `2b91316` 已推送并由 `lch:/root/lumina` 拉取验证：前后端 TypeScript 检查、`pnpm test`（24 个测试套件 / 125 个测试）、`pnpm build` 和隔离 Compose E2E 均通过；用户端与管理端 SSE 分别保持约 38 秒并收到 `ready`/心跳，未触发 35 秒误断连；导航未读徽标同步验证通过。测试容器、网络、专用卷和临时转交文件已清理。
- 2026-10-14 修复管理端客服状态回归：打开会话只加载消息，不再自动标记已读；详情头部提供明确的“标记已读”操作。标记后即使会话因 `ADMIN` 未读筛选从队列移除，也通过详情快照保留当前处理上下文，仍可继续查看消息、回复和变更状态。提交 `8a3e5ed` 已在 `lch:/root/lumina` 通过 pnpm 8.15.0 全量测试（24 个测试套件 / 125 个测试）、前后端生产构建和隔离 E2E 冒烟，测试资源已清理。

## 本次模块：充值订单跳转支付与待支付订单（代码、后端专项与远程通用自动化验证通过；真实支付/浏览器联调待补）

- 充值创建前展示当前余额、充值金额、支付方式、预计到账光子和充值后预计余额；订单支付有效期随订单展示。
- 后端按跳转能力选择支付场景：支付宝优先 `WEB`，微信优先 `H5`；首选不可用时仅可回退到同一支付方式的其他非二维码跳转场景，绝不静默降级为 `QR`。
- `GET /payments/orders` 默认返回当前用户的 `CREATED/PENDING` 充值订单，并支持状态和时间排序；读取时会将过期订单转为 `EXPIRED`。账单与概览分别展示待支付提示和订单卡片，待支付订单不作为钱包流水。
- `POST /payments/orders/:orderNo/pay` 复用原 `PaymentOrder` 恢复支付，保留订单号、人民币金额、预计到账光子和汇率快照；只允许未过期的 `CREATED/PENDING` 订单，不会创建重复订单。
- 前端在点击事件中预先打开新标签页；`REDIRECT_URL` 只能是无嵌入凭据的绝对 HTTPS 地址，`HTML_FORM` 只会被惰性解析为一个 HTTPS `GET`/`POST` 表单及隐藏字段后由 DOM 重建提交，不直接执行渠道返回的原始 HTML。创建或恢复失败会关闭空白页，个人中心页面不会被支付页替换。
- 易支付 `baseUrl`、支付宝 `gateway` 和微信 `baseUrl` 只接受无嵌入凭据、查询串和片段的 HTTPS endpoint；易支付查单会携带商户 key，不能走 HTTP。
- 创建、恢复、前端返回和轮询都不会入账；只有既有验签通知或服务端明确确认的查单可通过统一成功流程生成一条 `RECHARGE` 流水。关闭、失败和过期订单不能恢复入账；通知去重键包含状态，故同一平台单号 `PENDING → SUCCESS` 可继续处理，而相同状态重放仍保持幂等。
- Docker 生产部署显式信任其内置 Nginx 代理转发的客户端 IP，以支持微信 H5；直接暴露后端的部署保持默认不信任转发头。
- 最终功能代码提交 `95df9aa` 已推送并在 `lch:/root/lumina` 使用 pnpm 8.15.0 验证：支付专项 3 个套件 / 29 项测试、全量 `pnpm test` 23 个套件 / 122 项测试、`pnpm build` 和隔离 Compose `pnpm e2e:smoke` 均通过，专用容器和数据卷已清理。通用隔离冒烟覆盖认证、RBAC、钱包/管理、聊天、生图、对象存储、历史和审计，不调用 `/payments`、不配置支付渠道，也不执行浏览器支付页；真实支付宝、微信、易支付交易及浏览器真实支付跳转仍需沙箱或商户凭据联调。

## 本次模块：用户账单详情（本地代码已实现，远程验证待完成）

- 新增 `GET /wallet/transactions/:id`，按当前用户钱包隔离查询单条账单详情。
- 聊天消费详情展示模型、输入/输出/总 token；提示词优化复用相同 token 详情并补充模型。
- 生图消费详情展示模型、任务申请张数、本笔计费张数、单张价格、任务总消耗和任务/图片编号。
- 充值详情展示实付人民币、下单金额、下单时汇率、实际到账光子、Lumina 订单号、支付平台订单号、支付方式、渠道和支付时间。
- 新充值流水保存支付订单快照；历史充值通过 `payment:recharge:<orderNo>` 兼容反查订单，历史生图通过任务参数补充张数。
- 不新增 Prisma 表或迁移；用户侧继续只返回模型展示名，不泄露平台内部模型名或支付敏感配置。
- 账单页增加行内“查看详情”，详情按需加载，列表分页和类型筛选保持不变。
- 本地后端测试通过 23 个测试套件 / 107 个测试；共享类型和后端无写入类型检查通过。根级 pnpm 命令受本机 pnpm 11 与仓库 pnpm 8 锁文件不兼容影响，远程验证待补。

## 本次模块：用户侧统一展示模型名称（代码与远程验证通过）

- 平台模型内部名继续用于路由、计费、数据库和管理员排查；普通用户侧账单和生图历史统一使用 `displayName`。
- `GET /wallet/transactions` 增加用户侧响应转换：聊天、生图和提示词优化账单原因转换为展示名，交易元数据中的内部模型名不再泄露；管理员账本接口保持原始平台模型名。
- 生图任务与历史接口返回 `modelDisplayName`，不再向用户响应返回内部 `model` 字段；生图页、历史页和任务详情统一展示 `modelDisplayName`。
- 已有历史记录通过接口查询当前平台模型展示名，无需新增 Prisma migration；模型已删除或无法匹配时使用“已下线模型”兜底，避免泄露内部名称。
- 新增钱包模型名称转换单测、生图展示名称单测和 E2E 用户/管理员可见性断言。
- 本地钱包 6 项测试、图片 11 项测试、共享类型编译、后端无写入类型检查和 E2E 脚本语法检查通过；本地生产构建受既有 `dist` 文件锁和前端缺失历史依赖影响。远程 `lch:/root/lumina` 已拉取提交 `3b71ab7`，`pnpm test` 通过（23 个测试套件 / 104 个测试），`pnpm build` 通过，隔离 `pnpm e2e:smoke` 通过并已清理容器、网络和数据卷。

## 本次模块：支付查单误入账回归修复（代码已更新，远程验证通过）

- 易支付查单不再把接口级 `code=1` 当作支付成功；只有明确的已支付订单状态才会返回 `SUCCESS`，未知/未支付状态保持 `PENDING`。
- 支付成功统一校验订单状态、人民币金额和币种；关闭/失败订单不能被后续成功查单恢复入账；充值仍使用 `payment:recharge:<orderNo>` 幂等键。
- 易支付查单兜底事件会标记为非签名回调，避免审计记录声称验签成功；前端支付状态轮询只读取订单，不触发主动查单或钱包变更。
- 新增支付服务与易支付回归测试，覆盖未付款查单、缺失状态、金额/币种不符、关闭订单、合法成功和无效签名；本地现有依赖下支付相关 14 项测试通过。
- 本地 pnpm 版本与仓库要求不一致，根级命令未执行；提交 `550dcbb` 已推送并在 `lch:/root/lumina` 使用 pnpm 8.15.0 完成全量测试（22 个测试套件 / 99 个测试）、生产构建和隔离 Compose 冒烟，测试资源已清理。现有冒烟覆盖认证、RBAC、钱包调整、聊天、生图、MinIO、历史和审计，但没有真实支付渠道交易；支付安全回归由后端 14 项单元/适配器测试覆盖。受影响期间的历史充值订单仍需逐笔与渠道对账。

## 本次模块：聊天消息 Markdown 渲染（代码已实现，远程验证通过）

- 聊天页已为用户和 AI 的已发送消息接入 Markdown 渲染；输入框仍保持纯文本输入，不显示 Markdown 预览。
- 使用 `react-markdown`、`remark-gfm` 和 `remark-breaks`，支持常用 Markdown、GFM 表格/任务列表/删除线以及聊天场景中的单换行。
- 使用 `rehype-sanitize` 做安全清理，不启用原始 HTML 渲染；消息仍以原始 Markdown 文本保存，未修改后端接口和数据库结构。
- 流式 AI 回复沿用现有 SSE 和乐观更新逻辑，内容逐段变化时同步重新渲染；加载占位和错误消息保持原有行为。
- 主要文件：`apps/frontend/src/app/chat/components/MarkdownContent.tsx`、`MessageList.tsx`、`apps/frontend/src/app/globals.css` 和前端依赖配置。
- 本地无法安装新依赖：环境使用 pnpm 11，仓库锁定 pnpm 8.15.0，且 npm registry 不可访问；已在 `lch:/root/lumina` 使用 pnpm 8.15.0 生成并验证锁文件。
- 远程 `pnpm build` 通过；`pnpm test` 通过（21 个测试套件 / 92 个测试）；隔离 `pnpm e2e:smoke` 通过，覆盖聊天 SSE 与历史链路，测试完成后已清理专用容器、网络和数据卷。
- 在远程前端工作区完成 Markdown 渲染专项检查：标题和粗体节点可生成，原始 `<script>` 标签不会输出。
- 本次未新增浏览器自动化用例；Markdown 视觉细节仍建议在真实浏览器中抽样验收。

## 本次模块：生图页余额展示与首页入口卡片间距（代码已实现，远程隔离环境验证通过）

- 生图页在“创作一张新图片”标题区域展示当前光子余额，并在进入页面、提示词优化和生图任务状态结束后刷新余额。
- 首页“从这里开始”的两个入口卡片收紧内边距、标题间距和底部间距，进一步降低整体高度。
- 远程 `lch:/root/lumina` 已通过 `pnpm test`（21 个测试套件 / 92 个测试）、`pnpm build` 和隔离 `pnpm e2e:smoke`，测试资源已清理。

## 本次模块：个人中心账单功能（代码已实现，远程隔离环境验证通过）

- 复用现有 `WalletTransaction` 作为余额变化的唯一流水来源，覆盖充值、消费、退款和管理员调整，不新增账单表或 Prisma migration。
- `GET /wallet/transactions` 新增按交易类型筛选；仍按当前 JWT 用户隔离数据，并保留分页查询。
- 个人中心“消费记录”入口已改为“账单”，展示当前余额、交易类型筛选、充值/消费/退款/管理员调整记录、交易后余额、时间、原因和分页状态。
- 消费金额按负向展示并使用红色；充值和退款使用正向展示；管理员调整按实际正负显示。即使金额为 0，消费仍保留 `-`，充值仍保留 `+`。前台统一展示“消费”“充值”“退款”“管理员调整”等中文，不直接展示 `CONSUME` 等枚举值。
- 账单金额和交易后余额最多显示小数点后 4 位；超过第 4 位时直接截断，不进行四舍五入，例如 `1.23456` 显示为 `1.2345`。
- 管理后台最近账本同步使用中文交易类型和正确的消费红色显示，避免消费流水因后端金额存储为正数而错误显示为绿色。
- 新增用户账单 API 封装和 E2E 断言，覆盖用户看到管理员余额调整和服务消费流水的场景。
- 本地完整外部服务环境不可用；提交 `5dcc692` 已推送并在 `lch:/root/lumina` 通过 `pnpm test`（21 个测试套件 / 92 个测试）、`pnpm build` 和隔离 Compose `pnpm e2e:smoke`，测试资源已清理；符号修正提交 `f17399a` 和四位小数截断提交 `8501f98` 均已通过远程生产构建。

## 本次模块：个人中心分区导航重构（代码已实现，远程隔离环境验证通过）

- 个人中心从单页纵向堆叠改为桌面端左侧分组导航、移动端横向标签导航，栏目包括账户概览、充值与钱包、安全设置、消费记录和个性化设置。
- 余额和账户信息集中到“账户概览”；现有充值流程迁移到“充值与钱包”，修改密码迁移到“安全设置”，支付轮询、密码校验和错误处理逻辑保持不变。
- 当前栏目写入 `/profile?tab=...`，支持刷新、前进后退和直接访问；账单栏目已接入余额流水，个性化设置仍保留扩展入口。
- 概览余额卡新增“去充值”快捷按钮，分组导航、移动端标签和快捷操作统一补充线性图标，不引入额外 UI 依赖。
- 前端实现文件为 `apps/frontend/src/app/profile/page.tsx`；本次账单功能新增交易类型筛选参数，但未新增数据库字段。
- 本地 TypeScript 检查（`tsc --noEmit --incremental false`）和页面 ESLint 检查已通过；本机 `pnpm --filter frontend build` 受 pnpm 11 与仓库 pnpm 8 lockfile 不兼容影响未执行完成，直接 Next 构建长时间无输出后停止。
- 远程 `lch:/root/lumina` 已拉取本次提交；前端生产构建、隔离 Compose 构建和完整 `pnpm e2e:smoke` 均通过。浏览器验收覆盖登录后概览、充值与钱包、安全设置、消费记录占位、侧边栏切换和刷新后保留 `/profile?tab=...`；测试完成后已清理隔离容器、网络和卷。

## 本次模块：充值界面简化（代码与远程验证通过）

- 提交 `074f6e2` 已推送并在 `lch:/root/lumina` 拉取验证。
- 前台充值只保留支付方式和金额，展示充值汇率；支付场景固定为二维码，具体渠道由后端按支付方式自动选择；最低充值金额为 0.1 元。
- 远程后端测试通过 23 个套件/102 个测试，生产构建和隔离 `pnpm e2e:smoke` 通过；验证后已清理隔离容器、网络和卷。
- 真实支付宝、微信支付或易支付交易仍需配置对应商户凭据和公网回调后联调。

## 本次模块：模块化支付渠道 V1（代码已实现，隔离环境验证通过，真实商户联调待补）

- 新增 `PaymentChannel`、`PaymentOrder`、`PaymentCallbackEvent` 及 Prisma migration。
- 新增 `PaymentsModule`、统一 Adapter Registry、AES-256-GCM 配置加密、订单幂等、回调幂等、金额校验和钱包充值入账。
- 已接入易支付 V1、支付宝官方和微信支付 API v3 的 Adapter；管理员维护支付渠道，前台只选择支付方式，后端按固定二维码场景自动选择匹配渠道。
- 新增用户支付渠道/创建订单/查询订单/主动同步/回调接口，以及管理员渠道配置、启停和配置验证接口。
- 个人中心已加入充值入口，只支持支付方式和充值金额，并展示当前充值汇率；订单按状态轮询刷新余额，本次回归修复后轮询仅读取订单状态，不触发主动查单。
- 本地没有 PostgreSQL、Redis、真实商户沙箱和公网回调环境；本地已完成 schema、类型、支付单元测试和构建验证。模块化支付渠道 V1 阶段曾使用易支付真实成功订单验证 GET 回调、查单兜底和钱包入账；这不构成本次跳转支付流程改造的验收，支付宝官方、微信支付 API v3 及本次真实跳转仍需各自沙箱凭据联调。
- 远程 `lch:/root/lumina` 曾拉取提交 `a519dbc`；当时重新生成 Prisma Client 后，后端 `test`（21 个 suite / 92 个测试）、`build` 和隔离 Compose 冒烟均通过。历史订单 `LM20260919043915205578276370` 的原始易支付 GET 通知曾成功入账；当前跳转支付改造的最终测试范围以本文件顶部记录为准。

## 本次模块：平台光子货币与充值汇率

- 钱包、账本、聊天、生图和提示词优化的所有消费统一使用光子；平台模型价格由管理员直接设置光子数量。
- 光子符号统一为 `✦`；现有模型价格、钱包余额和历史费用按数值 1:1 迁移为光子，不使用汇率放大。
- 管理后台新增 `1 人民币 = N 光子` 的充值汇率设置。汇率只用于充值入账换算，不影响消费价格、已有余额或历史账单。
- 新增 `GET/PATCH /admin/settings/currency`，汇率变更写入审计日志；支付模块通过 `GET /payments/recharge-settings` 向已登录用户提供汇率，并先将外部充值金额换算为光子，再调用 `WalletService.recharge()`。

## 当前状态基准（2026-09-17）

### 本次核对结果

- 提示词优化模型已支持在管理后台从现有 `CHAT` 平台模型中选择；配置写入数据库，`PROMPT_OPTIMIZER_MODEL` 仅作为未保存后台配置时的兼容兜底。
- 已完整核对 `apps/backend`、`apps/frontend`、共享类型、Prisma schema、Docker Compose 和现有文档；生产数据库已切换到版本化 baseline migration。
- 使用现有本地依赖直接运行后端 Jest：**18 个测试套件、72 个测试全部通过**（包含提示词优化配置、管理员校验审计和实际聊天适配器调用计费测试）。
- 共享类型编译、Nest 后端构建、Next 前端生产构建均通过；前端已生成 `/login`、`/chat`、`/image`、`/history` 和 `/admin` 路由。
- 本机未启动前端、后端、PostgreSQL、Redis、MinIO 或 SMTP；认证验证码现已通过 mock SMTP 单元测试，但仍未执行真实认证、聊天、生图的端到端验证。
- 根脚本固定 `pnpm@8.15.0`，当前环境为 pnpm 11；本机根级命令仍受 pnpm 版本与既有依赖目录影响。`lint` 已改为只读检查，格式修复必须显式执行 `lint:fix`。
- 已在 `lch:/root/lumina` 使用 pnpm 8.15.0 完成根级 lint、test、build，以及最终提交的隔离 API/E2E smoke；lint 无 error，但保留历史格式 warning。

### 实际完成度

| 范围 | 当前状态 | 证据与限制 |
| --- | --- | --- |
| 项目脚手架、Docker Compose、Prisma schema | 已实现并接入版本化迁移 | baseline migration 已在远程旧库和独立空库验证；本机未启动容器。 |
| 邮箱验证码登录、JWT、用户初始化钱包 | 代码与 mock SMTP 单元测试已验证 | 验证码仅在投递成功后写入 Redis；失败会清理验证码和 60 秒冷却状态；真实 SMTP 与数据库/Redis 联调仍待补。 |
| 钱包与账本 | 代码与单元测试已验证 | 预扣、结算、退回和 RBAC 相关安全改动有单元测试；未接真实 PostgreSQL/Redis 联调。 |
| Provider、模型路由、限流/熔断 | 代码、单元测试和远程 mock Provider E2E 已验证 | Provider 限流已使用 Redis ZSET + Lua 滑动窗口；远程 smoke 已验证限额为 1 时同窗口第二次聊天请求被拒绝。真实供应商路由仍待验证。 |
| 聊天后端与前端 | 代码已实现、构建通过 | 聊天 UI、SSE 解析、会话 CRUD 调用均存在；没有聊天 API/流式/计费端到端测试。 |
| 生图后端与前端 | 代码、单元测试和远程 mock Provider E2E 已验证 | 前端已接入模型、优化、创建任务、轮询和历史；后端已使用 Redis 持久化队列、重试与启动恢复，并将稳定任务幂等键传给图片上游。远程 smoke 已验证图片队列、MinIO 和任务结算，真实供应商幂等语义仍待确认。 |
| 历史记录独立页 | 代码已实现、前端构建通过 | `/history` 已接入用户自己的聊天会话与生图历史，支持各自分页、加载、空状态和错误重试；未接本地后端/数据库做端到端验证。 |
| 管理后台与审计 | 代码、单元测试、前端构建和远程隔离 E2E 已验证 | `/admin` 已接入概览、用户/账本/余额调整、模型/供应商/上游映射、提示词优化模型选择和审计日志；提示词优化只能选择已有且可用的 `CHAT` 模型；真实供应商和浏览器流程仍待验证。 |
| 模块化支付渠道 V1 | 代码、支付单元测试、类型检查、构建、远程隔离环境与历史易支付订单已验证 | 已接入易支付 V1、支付宝官方、微信支付 API v3；前台展示可用渠道并由用户选择，不做优先级/权重或自动切换。历史易支付 GET 回调、查单兜底、订单幂等和钱包入账曾验证；本次跳转支付改造未把该历史记录作为验收，支付宝/微信官方沙箱、真实跳转、重复回调、金额攻击和退款仍待补验。 |
| CI | 已配置，远程按 CI 工具链复跑通过 | 工作流固定 Node 20 / pnpm 8.15.0；GitHub Actions 首次运行结果仍待平台触发后确认。 |

### API/E2E 测试环境（已实现，远程冒烟通过）

- 新增 `docker-compose.e2e.yml`，使用独立命名卷启动 PostgreSQL、Redis、MinIO、MailHog、mock Provider、backend 和 frontend，不复用开发/生产数据。
- 新增无额外依赖的 mock Provider，支持 OpenAI 兼容聊天非流式/流式接口和图片 base64 接口；图片接口会按 `Idempotency-Key` 复用响应；MailHog 提供可读取验证码的 SMTP 测试服务。
- 新增 `tests/e2e/smoke.mjs`，覆盖验证码登录、管理员初始化、普通用户 RBAC、供应商/模型/上游配置、聊天 SSE、生图队列与 MinIO、历史和审计日志。
- 管理端供应商及上游映射响应已移除 `config.apiKey`，保留非敏感配置摘要；内部 Provider 路由仍使用完整配置。
- 本地已通过 18 个后端测试套件/72 个测试、Nest/Next 生产构建和 smoke/mock 脚本语法检查；本机未安装 Docker。
- 远程 `lch:/root/lumina` 已拉取提交 `6ee5917`，启动隔离 Compose 环境并通过完整冒烟：验证码登录、管理员初始化、RBAC、用户状态启停、停用 JWT 拦截、余额调整、账本、Provider 滑动窗口限流、配置脱敏、提示词优化模型选择与调用、聊天 SSE、生图队列、MinIO、历史和审计；测试完成后已清理隔离容器、网络和专用卷。

### 当前交付阻塞项

1. **运行环境未就绪**：需要 PostgreSQL、Redis、MinIO、有效 `JWT_SECRET`、SMTP 及至少一个可用 AI Provider/模型后，才能做端到端验收。
2. **验证覆盖不足**：认证、聊天 SSE、生图队列、管理配置、管理员用户状态/余额/审计及 Provider 限流 API 旅程已在 mock 环境通过；真实供应商和浏览器关键流程仍未验证。
3. **工具链不一致**：本地仍需使用 pnpm 8.15.0（与 CI 一致）和干净依赖目录，才能复现根级验证；lint 的只读检查与显式 `lint:fix` 已拆分。

### 后续待办

- [x] 将管理后台的平台模型配置从 JSON 文本改为按模型类型展示的结构化表单，至少覆盖聊天模型的 input/output 价格和生图模型的 perImage 价格，并补充前后端校验。
- [x] 将管理后台的供应商配置从 JSON 文本改为结构化输入框，覆盖 API Key、Base URL、请求超时和每分钟限流，并补充前后端校验。
- [x] 为生产数据库建立由当前 Prisma schema 生成的 baseline migration，并将容器启动从 `db push` 切换为带旧库兼容校验的 `migrate deploy`。
- [x] 为提示词优化增加后台模型选择，复用现有 `CHAT` 模型，并补充数据库配置迁移、接口、计费调用和测试覆盖。

### 提示词优化模型配置与调用 ✓

- `system_configs` 保存已选的既有 `CHAT` 平台模型；管理后台提供读取和更新入口，后端校验模型类型、启用状态、可用上游和聊天协议格式。
- 优化请求复用现有聊天 Provider/Adapter，按真实 token 用量结算；后台未保存选择时兼容读取 `PROMPT_OPTIMIZER_MODEL`，不新增独立优化模型或供应商配置。
- 前端优化按钮不再依赖 IMAGE 模型列表；新增 Settings、Admin、ImageService 单测和远程 E2E 断言，覆盖配置、调用、RBAC、审计与限流场景。
- 提交 `6ee5917` 已推送并在 `lch:/root/lumina` 通过完整隔离 smoke，随后清理测试资源。

### 生产数据库 baseline migration（D-001）✓

- 新增 `apps/backend/prisma/migrations/20260917000000_baseline/migration.sql`，覆盖当前全部枚举、表、索引和外键；SQL 已与 `prisma migrate diff --from-empty --to-schema-datamodel ... --script` 输出比对。
- backend 镜像通过 `apps/backend/docker-entrypoint.sh` 在启动前执行 `prisma migrate deploy`。新数据库直接应用 baseline；历史 `db push` 数据库只有在只读 schema diff 返回无差异时才执行 `migrate resolve --applied`。
- 旧库 schema 有差异、迁移命令异常或 baseline 接管失败时，容器不启动，等待人工迁移处理；不会再由启动命令静默修改生产结构。
- 本地 schema 校验、18 个 backend 测试套件/72 个测试、Nest 构建通过；远程验证覆盖既有生产库接管、独立空库 baseline、完整 E2E smoke、生产健康检查和迁移状态检查。

### 管理后台平台模型计费表单 ✓

- 平台模型新建表单不再要求管理员编辑 JSON；`CHAT` 显示输入/输出单价（光子/千 token），`IMAGE` 显示单张价格，并在页面提交前校验非负有限数字。
- 共享类型将平台模型计费收窄为 `ChatModelPricing | ImageModelPricing`，并按模型类型关联对应字段。
- 后端 DTO 校验计费对象必须与模型类型匹配且不能包含多余字段；service 在创建和更新时再次校验，更新模型类型时会校验合并后的已有计费配置。
- 新增平台模型计费校验单测 9 项；当前后端全量为 17 个测试套件、63 个测试通过，Nest/Next 生产构建通过。

### 管理后台供应商结构化配置表单 ✓

- 供应商新建表单不再要求管理员编辑 JSON；改为 API Key、Base URL、请求超时（毫秒）和限流（次/分钟）四个输入框。
- 切换 OpenAI、Anthropic、Stability 等 API 格式时会填充对应默认地址和超时时间，同时保留管理员已经自定义的值；API Key 使用密码输入框，列表摘要和审计数据不展示密钥。
- 前端提交前校验 HTTP(S) 地址和正整数；后端 DTO 与 service 对配置字段、API Key、Base URL、超时和限流做相同校验，并保留缺省可选字段的旧数据兼容性。
- 新增供应商配置校验单测 7 项；当前后端全量为 17 个测试套件、63 个测试通过，Nest/Next 生产构建通过。

### 管理端用户状态与余额审计 E2E 验证 ✓

- `tests/e2e/smoke.mjs` 现已覆盖普通用户访问管理接口的 403、管理员用户搜索/详情、停用与恢复，以及停用期间使用既有 JWT 访问受保护接口返回 401。
- 同一冒烟流程调整用户余额 `+2.5`，验证管理员详情余额从 `10` 持久化为 `12.5`，并在管理员账本中出现 `ADMIN_ADJUST` 交易及原因。
- 审计接口同时验证 `user.status.updated` 的 ACTIVE→SUSPENDED 前后值，以及 `wallet.balance.adjusted` 的余额前后值和目标用户。
- 提交 `ad02762` 已在 `lch:/root/lumina` 的隔离 Compose 环境通过；测试结束后已清理容器与专用卷。

### Provider 滑动窗口限流（P-001）✓

- Provider 限流由按分钟编号的 Redis `INCR + EXPIRE` 固定窗口改为 ZSET + Lua 原子滑动窗口，使用 Redis 服务端时间清理过期请求并写入当前配额。
- 新增 Redis 限流脚本和 Provider 参数单测；E2E smoke 将聊天上游限额设为 1，验证首个请求成功、同窗口第二次请求返回 503。
- 提交 `3a61940` 已在 `lch:/root/lumina` 隔离 Compose 环境通过，测试容器、网络和专用卷已清理。

### 生图恢复的上游幂等（I-001）✓

- 生图任务的 `image:<taskId>` 同时用于钱包预扣/结算和图片上游请求的 `Idempotency-Key`，覆盖 OpenAI Images、OpenAI-compatible 和 Stability Image 两类调用。
- 生图服务单测验证稳定键传入请求封装；mock Provider 对相同键复用图片响应，支持远程环境验证恢复重试的结果一致性。
- 这属于上游协作式幂等：真实供应商若忽略该请求头，仍不能完全排除重复生成；任务 lease/heartbeat 和显式“上游已接受”状态保留为后续增强项。
- 提交 `1001ed1` 已在 `lch:/root/lumina` 的隔离 Compose 环境通过完整 smoke，测试资源已清理。

## 第一轮 P0 安全与计费修复 ✓

- Provider、Platform Model、Upstream Model 的管理查询与 mutation API 已增加 `ADMIN` / `SUPER_ADMIN` RBAC；普通 `USER` 无法修改配置，也无法读取包含 Provider 配置的管理查询结果。
- Wallet 预扣已使用用户级 Redis 分布式锁，并通过带 TTL 的预扣索引统计同一用户的全部活动 reservation；预扣记录和索引使用 Redis transaction 原子写入/删除。
- Wallet 结算已将幂等检查放入锁内，并使用数据库条件扣减作为余额非负和并发更新的最终保护；充值、管理员调整也纳入同一用户锁。
- 新增 RBAC 测试与 Wallet 并发/幂等测试：100 个相同 key 并发、100 个不同 key 并发、并发 settle、refund retry。
- 历史远程验证曾通过；本次当前源码复核中，直接运行的后端单元测试为 12 suites / 35 tests，后端和前端构建通过。根级 pnpm 验证仍受本地 pnpm 版本不匹配阻塞。
- 同步修复 Turbo 2.x 的 `pipeline` 配置兼容性，以及 frontend/backend 的非交互 lint 配置。

## CI ✓

- 新增 `.github/workflows/ci.yml`，固定 pnpm `8.15.0` 和 Node.js `20`。
- clean checkout 后依次执行依赖安装、Prisma Client 生成、`pnpm lint`、`pnpm test`、`pnpm build`。
- 当前测试只包含不依赖 PostgreSQL、Redis、MinIO 或真实 AI API 的单元测试，因此 workflow 暂不启动外部服务。
- 上述命令链已在 `lch:/root/lumina` 验证通过；GitHub Actions 首次运行结果待平台触发后确认。

## 步骤 6：生图前端页面 ✓

- commits: `d7bf2ea`, `851d9d6`, `971bf78`
- 新增 `image-api.ts`，接入模型列表、提示词优化、生图任务创建、任务查询和历史记录 API。
- 生图页已支持模型选择、比例选择、负面提示词、提示词优化、提交生成、任务轮询、刷新恢复和历史记录选择。
- 生图结果使用后端返回的动态签名 MinIO URL 直接展示，并提供失败、余额不足、上游不可用等用户可理解的错误提示。
- `ApiError` 统一保留 HTTP 状态码并展开后端校验错误，便于前端按错误类型反馈。
- 历史远程验证在当时的代码版本中通过；本次当前源码的前端生产构建已再次通过并包含 `/image` 路由，真实 Provider、MinIO 和 AI 上游仍未做端到端验证。
- 当前未执行真实 Provider、MinIO 和 AI 上游的端到端生图验证，需在具备对应外部服务配置后补充。

## 步骤 7：历史记录独立页面 ✓

- `/history` 已从静态占位替换为真实数据页面，并并行调用会话列表与生图历史接口。
- 聊天会话与生图记录分别独立分页；页面包含加载骨架、空状态、错误提示和重试操作。
- 生图记录展示提示词、模型、状态、创建时间、费用、失败原因，以及成功任务的签名图片 URL。
- 点击聊天会话会打开 `/chat?session=<id>`；聊天页会读取该参数并加载对应会话，随后不影响用户在侧栏的继续切换。
- 本次已通过前端 ESLint 与 Next.js 生产构建；由于本机没有运行认证、后端和数据库，未进行真实用户数据的端到端验证。

## 步骤 8：生图持久化队列 ✓

- `POST /image/generate` 现在先创建 `PENDING` 数据库任务、记录当前模型价格快照和重试次数，再写入 Redis 待处理列表并立即返回任务 ID。
- worker 通过 Redis 原子领取将任务移入处理中列表；数据库条件更新只允许 `PENDING → PROCESSING` 一次，因此重复队列消息或并发 worker 不会重复调用上游或计费。
- 失败时最多尝试 3 次；每次重试先退回预扣，再使用相同 `image:<taskId>` 幂等键重新进入计费链路。已结算任务绝不重新入队。
- 启动时会重入所有 `PENDING` 任务，并将超过 15 分钟未更新的 `PROCESSING` 任务按同一重试策略恢复。
- 上游图片请求统一携带稳定的 `Idempotency-Key: image:<taskId>`，启动恢复后由支持该协议的上游复用原请求结果。
- 新增队列及生图服务单元测试，验证入队、原子领取/确认、重复领取拦截、失败重试和两类图片请求的幂等头；后端当前全量 18 个测试套件、72 个测试及生产构建通过。
- 本机没有运行 Redis、PostgreSQL、MinIO 或真实上游，因此尚未完成跨进程重启和真实 Provider 的端到端验证。

## 步骤 9-1：管理端后端与审计 ✓

- 新增 `AdminModule`：管理员（`ADMIN` / `SUPER_ADMIN`）可查询运行概览、用户分页/搜索/状态筛选、用户详情与账本，并可更新用户状态、调整余额。
- 管理员状态修改和余额调整与其审计记录在同一 Prisma transaction 中提交；余额调整继续复用钱包用户级锁与“余额不得为负”的保护。
- 新增审计日志写入、分页与按 actor/action/resource 筛选，API 为 `GET /admin/audit-logs`；日志包含操作者、动作、资源、目标 ID、变更元数据、IP、User-Agent 和时间。
- 既有 Provider、Platform Model 与 Upstream Model 的新增、更新和删除都会写入同一审计日志，且不会把 Provider 的 API Key/config 写进审计详情。
- 共享包已补充管理端和审计接口类型；后端 Jest 9 suites / 25 tests、共享类型编译与 Nest 生产构建通过。
- 本机没有 PostgreSQL/Redis 环境，未做真实管理员 API 的端到端验证。

## 步骤 9-2：管理端前端 ✓

- `/admin` 已从占位页替换为真实管理工作台：客户端先读取当前用户角色，普通用户显示无权限状态，所有实际数据请求仍由后端 RBAC 保护。
- 概览页展示用户、钱包余额、平台模型和供应商计数；用户页支持分页、搜索、状态更新、账本查看和填写原因的余额调整。
- 配置页可查看全量（含停用）平台模型、供应商和指定模型的上游映射；支持新建配置，以及模型/供应商/上游映射的启停。供应商密钥仅用于上游调用，管理列表只显示非敏感配置摘要。
- 审计页支持按操作者、动作、资源筛选，并展示时间、请求上下文和变更元数据。
- 新增 `admin-api.ts` 前端 API 封装；Next.js 生产构建通过。Provider 服务新增“管理员可包含停用模型”的最小兼容路径并补充单测。
- 本机没有 PostgreSQL、Redis 或 Provider 配置，因此尚未验证浏览器中的真实数据流和 mutation；管理员自动初始化已有单元测试，真实数据库记录需远程确认。

### 管理员账户自动初始化 ✓

- 服务启动时读取 `ADMIN_EMAIL`，不存在时自动创建 `ADMIN` 账户并初始化钱包；`ADMIN_PASSWORD` 以 bcrypt 哈希保存。
- 如果配置邮箱已存在但仍是普通用户，启动时会将其角色修复为 `ADMIN`；已有管理员角色不会被降级。
- Docker Compose 已将 `ADMIN_EMAIL` 和 `ADMIN_PASSWORD` 传递给 backend；新增 3 个初始化单元测试。

## 开发顺序总览

1. ~~项目脚手架~~ ✓
2. 用户模块 + 邮箱验证码登录（代码已实现；真实 SMTP 端到端未验证）
   - ~~2-1 认证验证码投递可靠性（A-001）~~ ✓（mock SMTP 与单元测试已验证；真实 SMTP 端到端待补）
3. ~~钱包/账本模块（预扣-结算-退回 + 幂等键）~~ ✓
4. ~~平台模型 + 上游供应商模块~~ ✓
5. 聊天页面 + 聊天 API + 流式输出
   - 5-1 ~~后端会话管理 CRUD~~ ✓
   - 5-2 ~~上游调用适配器（OpenAI/Anthropic 双格式 + SSE 流式）~~ ✓
   - 5-3 ~~消息发送 + 流式 SSE + 钱包/供应商联调~~ ✓
   - 5-4 ~~前端聊天页 UI~~（代码已完成；真实后端/上游联调待补）
6. 生图页面 + 生图任务 + 扣费联调（代码已完成；真实 Provider、MinIO 和计费端到端验证待补）
7. ~~历史记录独立页面~~ ✓（代码已完成；真实后端端到端验证待补）
8. ~~生图持久化队列~~ ✓（代码与单元测试已完成；真实 Redis/重启验证待补）
9. ~~管理端后端 + 审计 + UI~~ ✓（真实环境端到端验证待补）
10. 验证清单逐条验证

## 已完成步骤详情

### 步骤 1：项目脚手架 ✓

- commit: `8839d6b`
- NestJS 后端 + Next.js 前端 + Prisma + PostgreSQL + Redis + MinIO
- Turborepo + pnpm workspace
- Docker Compose 全容器化部署
- 共享类型包 `@lumina/shared`

### 步骤 2：用户模块 + 注册/登录认证（代码已实现，真实 SMTP 联调待补）

- commit: `62134d5`
- 独立注册流程：邮箱验证码、昵称、密码和确认密码；注册后创建钱包并返回 JWT
- 已注册用户支持邮箱验证码登录和密码登录；验证码登录不再自动创建用户
- 登录/注册验证码使用独立 Redis Key，验证码 5 分钟 TTL 且原子一次性消费
- JWT 认证（7天过期）
- 注册创建钱包并赋予初始额度（默认 10.00 光子）
- 前端统一认证布局：密码登录、验证码登录和注册页
- middleware 路由保护（/chat, /image, /history, /admin）
- **当前状态**：类型检查、认证单元测试和 E2E 冒烟脚本已更新；真实 SMTP、PostgreSQL、Redis 和容器构建待远程验证。

### 步骤 2-1：认证验证码投递可靠性（A-001）✓

- 验证码投递前使用独立 Redis 冷却 key 原子限频，60 秒内并发或重复请求不会重复发信。
- 仅在 SMTP 投递成功后写入 5 分钟验证码；投递或保存失败会清理验证码和冷却状态，失败后可立即重试。
- 发送和登录统一 trim/lowercase 邮箱；限频错误按 Redis TTL 准确提示剩余秒数。
- 新增 mock SMTP 单元测试，覆盖成功投递、失败清理、失败重试、并发限频、验证码一次性使用和错误登录失效。
- 当前认证测试覆盖注册、密码登录、验证码登录和邮件投递；真实 SMTP 与 API/E2E 旅程仍需远程环境验收。

### 步骤 3：钱包/账本模块 ✓

- commit: `c16dc96`
- 三阶段计费：preDeduct（Redis 预扣锁定）→ settle（Prisma 事务结算）→ refund（退回）
- 幂等键机制：idempotencyKey 防重复交易
- 交易记录分页查询
- 充值、管理员调整余额
- API: `GET /wallet/balance`, `GET /wallet/transactions?page=1&limit=20&type=RECHARGE|CONSUME|REFUND|ADMIN_ADJUST`
- 已知技术债务记录在 `docs/known-issues.md`（W-001 并发安全非原子, W-002 竞态）

### 步骤 4：平台模型 + 上游供应商模块 ✓

- commit: `92fe985`
- Schema 新增 `PlatformModel`、`UpstreamModel` 两张表
- Provider 表扩展 `apiFormat`（openai_chat/openai_compatible/anthropic_messages/openai_image/stability_image）和 `supportsStreaming`
- 平台模型名映射多个上游，按 priority + weight 路由
- 熔断器（Redis 实现）：失败计数 + 熔断打开，TTL 自动恢复
- 限流（Redis 滑动窗口）：ZSET + Lua 原子清理、计数和配额写入
- `resolveUpstream` 返回 `recordResult` 回调，调用方回报结果影响熔断器
- 管理端 API：平台模型/供应商/上游映射全套 CRUD
- RedisService 新增 `incr` 方法
- P-001 已修复：Provider 限流改为一分钟 Redis ZSET + Lua 滑动窗口，记录在 `docs/known-issues.md`

### 步骤 5-1：后端会话管理 CRUD（代码已实现）

- commit: `76d05a1`
- ChatService: 创建/列表/详情/更新标题/删除会话 + 历史消息分页查询
- 所有操作验证会话所有权，防越权访问
- ChatController: 6 个接口，JwtAuthGuard 保护
- DTO: CreateSessionDto, UpdateSessionDto, 分页查询 DTO

### 步骤 5-2：上游调用适配器（代码已实现）

- commit: `470d8bc`
- `adapters/types.ts`: 统一接口 IChatAdapter, ChatRequest, ChatResponse, StreamCallbacks
- `adapters/openai.adapter.ts`: 支持 openai_chat/openai_compatible
  - 非流式: POST /chat/completions, 解析 choices[0].message + usage
  - 流式: SSE buffer 累积处理跨 chunk, stream_options.include_usage
- `adapters/anthropic.adapter.ts`: 支持 anthropic_messages
  - system 消息提取到顶层字段
  - SSE 按双换行分割事件块, 解析 message_start/content_block_delta/message_delta/message_stop
- `adapters/adapter-factory.ts`: 根据 apiFormat 创建适配器
- `adapters/adapters.module.ts`: NestJS 模块, 导出 AdapterFactory
- 错误处理: 超时/401/429/5xx 全覆盖, 中文提示

### 步骤 5-3：消息发送 + 流式 SSE + 钱包/供应商联调（代码已实现，外部联调未验证）

- commit: `ee6a5c4`
- `POST /chat/messages`: SSE 流式端点，完整计费链路
- 流程: 验证会话 → 保存用户消息 → 自动标题 → 获取模型定价 → 拉上下文20条 → 预估成本预扣 → resolveUpstream路由 → 适配器流式调用 → 逐chunk推SSE → 实际token结算 → 保存AI回复
- 钱包联调: 预扣→结算(成功)/退回(失败)，幂等键 `chat:{sessionId}:{messageId}`
- 上游联调: resolveUpstream + recordResult 影响熔断器
- 错误处理: 路由失败退回预扣, 流式失败退回+记录+保存错误消息
- SSE 事件: `{type:'content',content}` → `{type:'done',usage,cost}` 或 `{type:'error',message}`
- 修复: TS never 类型断言, error:unknown 类型守卫, 新增 express 运行时依赖

### 步骤 5-4：前端聊天页 UI（代码已完成，外部联调未验证）

- 实际实现位于 `apps/frontend/src/app/chat/`：会话侧栏、消息列表、输入框、模型选择、余额展示、SSE 流式解析与 AbortController 取消逻辑均已接入。
- `apps/frontend/src/lib/chat-api.ts` 已封装会话、消息、模型、余额与流式消息 API。
- 当前没有聊天 API、流式响应、真实 Provider 或计费的端到端测试；因此不能标记为用户流程已验收。

## 当前项目文件结构

```
lumina/
├── apps/
│   ├── backend/
│   │   ├── prisma/schema.prisma          # User, Wallet, WalletTransaction,
│   │   │                                   # ChatSession, ChatMessage, ImageGeneration,
│   │   │                                   # Provider(+apiFormat,supportsStreaming),
│   │   │                                   # PlatformModel, UpstreamModel, AuditLog
│   │   ├── src/
│   │   │   ├── main.ts                    # Swagger + CORS + ValidationPipe
│   │   │   ├── app.module.ts              # 根模块
│   │   │   ├── prisma/                    # PrismaService
│   │   │   ├── redis/                     # RedisService (get/set/del/incr/ttl)
│   │   │   ├── minio/                     # MinioService
│   │   │   └── modules/
│   │   │       ├── auth/                  # 注册、密码/邮箱验证码登录 + JWT（SMTP 配置后才可用）
│   │   │       ├── users/                 # 用户管理
│   │   │       ├── wallet/                # 钱包/账本 (三阶段计费)
│   │   │       ├── providers/             # 平台模型 + 上游路由/熔断/限流
│   │   │       ├── chat/
│   │   │       │   ├── chat.service.ts    # 会话CRUD + sendMessageStream
│   │   │       │   ├── chat.controller.ts # 会话API + POST /chat/messages (SSE)
│   │   │       │   ├── dto/chat.dto.ts    # CreateSession/UpdateSession/SendMessage/分页
│   │   │       │   └── adapters/
│   │   │       │       ├── types.ts       # IChatAdapter 接口
│   │   │       │       ├── openai.adapter.ts
│   │   │       │       ├── anthropic.adapter.ts
│   │   │       │       ├── adapter-factory.ts
│   │   │       │       └── adapters.module.ts
│   │   │       ├── image/                 # 生图任务 + 提示词优化 + 扣费
│   │   │       ├── admin/                 # 用户、钱包与运行概览管理 API
│   │   │       └── audit/                 # 管理员操作审计写入与查询 API
│   │   └── package.json                   # +axios, +express
│   └── frontend/
│       ├── src/
│       │   ├── lib/
│       │   │   ├── api-client.ts          # fetch 封装 + stream() 方法
│       │   │   └── auth.ts                # JWT token 管理
│       │   ├── middleware.ts              # 路由保护
│       │   └── app/
│       │       ├── layout.tsx             # 根布局
│       │       ├── page.tsx               # 公开首页：AI 生图与 AI 聊天入口
│       │       ├── login/page.tsx         # 登录页（已实现）
│       │       ├── register/page.tsx      # 注册页（已实现）
│       │       ├── chat/                  # 已接入会话、SSE、模型和余额的聊天页
│       │       ├── image/page.tsx         # 已接入生图 API 的页面，外部服务待验证
│       │       ├── history/page.tsx       # 聊天会话与生图历史，已接入真实 API
│       │       └── admin/page.tsx         # 管理员工作台：用户、配置、审计
│       ├── next.config.ts                 # rewrites /api/* → backend:3001
│       └── package.json                   # next 14, react 18, tailwind 3
├── packages/shared/src/index.ts           # 共享类型（已含全部 DTO）
├── docs/
│   ├── progress.md                        # 本文件
│   ├── known-issues.md                    # 已知技术债务
│   └── plan-5-4.md                        # 5-4 前端聊天页规划
├── docker-compose.yml                     # 生产部署
├── docker-compose.dev.yml                 # 本地开发基础设施
└── .env.example                           # 环境变量模板
```

## 后端 API 清单（已实现）

### Auth
- `POST /auth/send-code` — 发送验证码
- `POST /auth/register/send-code` — 发送注册验证码
- `POST /auth/register` — 邮箱验证码注册并返回 JWT
- `POST /auth/login` — 已注册用户验证码登录
- `POST /auth/password-login` — 密码登录

### Users
- `GET /users/me` — 获取当前用户信息（含钱包余额）

### Wallet
- `GET /wallet/balance` — 获取余额
- `GET /wallet/transactions?page=1&limit=20` — 交易记录

### Providers（管理端）
- `GET/POST/PATCH/DELETE /providers` — 供应商 CRUD
- `GET/POST/PATCH/DELETE /providers/models` — 平台模型 CRUD
- `GET/POST /providers/models/:id/upstreams` — 上游映射
- `PATCH/DELETE /providers/upstreams/:id` — 上游映射改删

### Chat
- `POST /chat/sessions` — 创建会话
- `GET /chat/sessions?page=1&limit=20` — 会话列表
- `GET /chat/sessions/:id` — 会话详情
- `PATCH /chat/sessions/:id` — 更新标题
- `DELETE /chat/sessions/:id` — 删除会话
- `GET /chat/sessions/:id/messages?page=1&limit=50` — 历史消息
- `POST /chat/messages` — 发送消息（SSE 流式响应）

### Image
- `POST /image/optimize-prompt` — 优化生图提示词
- `POST /image/generate` — 创建生图任务
- `GET /image/tasks/:id` — 查询生图任务状态
- `GET /image/history?page=1&limit=12` — 生图历史记录
- `GET /providers/models?type=IMAGE` — 获取可用生图模型

### Admin（ADMIN / SUPER_ADMIN）

- `GET /admin/overview` — 运行概览
- `GET /admin/users?page=1&limit=20&search=&status=` — 用户分页、搜索与状态筛选
- `GET /admin/users/:id` — 用户详情
- `GET /admin/users/:id/transactions?page=1&limit=20` — 用户账本
- `PATCH /admin/users/:id/status` — 更新用户状态
- `POST /admin/wallet/adjustments` — 调整用户余额
- `GET /admin/settings/prompt-optimizer` — 获取提示词优化模型配置
- `PATCH /admin/settings/prompt-optimizer` — 从已有聊天模型中选择提示词优化模型
- `GET /admin/audit-logs?page=1&limit=20&userId=&action=&resource=` — 审计日志

## SSE 事件格式

```
data: {"type":"content","content":"你好"}\n\n
data: {"type":"content","content":"世界"}\n\n
data: {"type":"done","usage":{"inputTokens":10,"outputTokens":20,"totalTokens":30},"cost":0.002}\n\n
```

错误时：
```
data: {"type":"error","message":"上游请求超时"}\n\n
```
