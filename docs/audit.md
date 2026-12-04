# Lumina 安全审查

- 审查日期为 2026 年 11 月 11 日，基线为 `main` 上的提交 `a741d4d`。
- 范围包括认证与管理权限、支付与钱包、AI 请求与对象存储、生产部署及锁定依赖。
- 若线上仍在运行旧版本且使用了示例凭据，应先轮换并撤销旧会话；旧版本启用易支付 `submit.php` 时，应在升级到带服务端查单校验的版本前停用该模式。

## 第一阶段修复记录（2026 年 11 月 15 日）

- 已实现生产密钥启动校验和 Compose 必填配置；已增加支付、短信与对象存储配置密文的事务式轮换命令。已有生产密钥仍须由运维安全轮换，JWT 更换会撤销现有令牌；数据库密码和管理员现有密码需按[安全配置与轮换](security-operations.md)另行处理。
- 易支付固定下单商品名，拒绝重复、未知或含签名分隔符的回调字段，并校验商户、订单和支付方式；`submit.php` 成功回调必须再经服务端查单确认金额和支付状态。
- 注册只绑定本次验证的邮箱或手机号；服务启动不会自动提升已存在的普通账号，改由受控的 `admin:promote` 命令显式提权。旧数据中无法辨认的未验证邮箱仍需人工核查。
- HTTPS 入口为可选项：默认 HTTP 入口可由外部 TLS 反代接入；也可加载 `docker-compose.https.yml` 启用内置证书和 HTTPS 重定向。
- 按部署要求保留 HTTP 默认入口后，明文风险仍需由外部 TLS 反代和源站访问控制消除；仓库内置 HTTPS 只是可选部署方式。
- 聊天上下文用量查询改为读取模型元数据，不再调用会占用共享上游限额的路由选择。
- 远端验证：提交 `2b135f3` 上 6 个定向测试套件共 66 项全部通过；CLI 执行方式更新后的提交 `ddeee3d` 全量 `tsc --noEmit` 通过。Nest webpack 构建未取得退出结果，远端负载升至较高水平后 SSH 超时；Compose 配置解析也因远端 SSH 超时未完成。恢复部署前应重新构建镜像并确认 Compose 配置。

## 第二阶段：支付与账务正确性（代码已改，静态验证通过）

- 微信支付金额校验使用订单总额 `amount.total`，另存优惠券后用户实付 `payer_total`；微信 API 响应保留原始正文验签后才解析 JSON。
- 支付宝回调验签后核对 `app_id` 与配置的 `seller_id`。管理员支付渠道表单支持编辑完整配置；支付宝配置需补填 `sellerId`。
- 支付订单记录创建时的渠道配置版本。修改渠道配置会保留新旧密文快照，回调按签名和订单版本选择配置，主动查单及恢复支付也使用原版本。配置密钥轮换覆盖历史版本。
- 支付成功查单/回调要求订单号、订单总额和币种严格匹配；优惠后实付金额单独落库。渠道确认在订单期限内支付的迟到成功结果可以补记，过期后才付款或缺少可核验付款时间的订单仍拒绝自动入账并记录人工核对原因。
- 钱包充值、消费结算和管理员调账使用数据库原子增减及余额条件更新；结算流水写入后 Redis 清理失败不再把已扣款结果伪装成失败。
- 提示词优化每次调用使用 UUID 幂等键。聊天流、上下文压缩与提示词优化设置短于预扣 TTL 的上游总时限；已交付聊天内容按缺失用量估算结算，估算标记写入账本。结算后的消息保存或供应商状态记录故障不触发误导性退款/失败响应。
- 静态验证通过：共享类型、backend、frontend TypeScript 检查，Prisma schema 校验，改动 TypeScript 文件 ESLint（无错误；保留现有格式警告）及 `git diff --check`。本地未运行 Jest 或构建。
- 动态验证未完成：提交 `08472bf` 已推送并由 `lch:/root/lumina` 拉取，远端 Prisma Client 生成成功；全量 `pnpm test` 运行近 16 分钟未返回结果，随后 SSH 服务不再发送 banner。按用户最新指示停止后续动态测试；该次全量测试不记为通过，真实支付沙箱联调仍未进行。

## 第三阶段：资源限制和配置风险（2026 年 12 月 3 日）

- 聊天会话、消息及生图历史分页每页最多 100 条，超过上限的请求返回验证错误。
- 注册赠额默认改为 0；已有环境显式设置的 `INITIAL_BALANCE` 不受影响。若主动启用赠额，仍需结合业务控制批量注册和监控消费。
- 开发 Compose 的 PostgreSQL、Redis、MinIO 端口只绑定 `127.0.0.1`。
- 更新供应商 Base URL 或 API 格式时必须显式重新填写 API Key，避免将已保存的密钥静默发送到新地址。供应商密钥加密的后续修复见第十一阶段。
- 本地静态验证：backend 和 frontend TypeScript `--noEmit`、改动的 backend TypeScript 文件 ESLint（无错误）以及 `git diff --check` 通过。本机 pnpm 自动安装因符号链接权限失败，类型与 lint 检查直接调用现有依赖完成。
- 远端验证：`lch:/root/lumina` 拉取代码提交 `98ae9bd` 后，供应商配置定向 Jest 测试 1 套 9 项通过。未运行全量测试、构建或部署。
- 以下原始发现继续保留作为审查基线；除本节明确列出的部分外，其他剩余风险仍待修复。

## 第四阶段：认证入口限流（2026 年 12 月 3 日）

- 邮件发码按来源每小时 20 次、全站每小时 500 次限流，并对符合及不符合发码条件的账号执行相同冷却和返回统一提示；SMTP 发送失败记录日志，不通过接口暴露。配额统计请求而非仅统计成功邮件，多实例需要共用 Redis。
- 密码登录按来源每 15 分钟 50 次、归一化账号每 15 分钟 10 次限制，成功请求也计入额度；共享出口或恶意针对账号的请求可能造成暂时限制。来源地址取决于受信代理配置。
- 这只减少发码接口的直接账号枚举和密码尝试：邮件投递耗时可能仍存在侧信道，其他接口的信息泄露仍待处理；验证码错误即失效的问题见第七阶段，凭据变更重新认证及旧令牌撤销见第十阶段。
- 本地静态验证：backend、frontend TypeScript `--noEmit`、改动的认证模块 ESLint（无错误）及 `git diff --check` 通过。
- 远端验证：`lch:/root/lumina` 在 `main` 拉取代码提交 `1933390` 后，认证服务和控制器定向 Jest 测试 2 套 23 项通过；未运行全量测试、构建或部署。

## 第五阶段：支付接口请求限流（2026 年 12 月 3 日）

- 每账号 30 分钟最多创建 5 笔新订单；已存在幂等键的读取不占配额。每账号每分钟最多主动同步 30 次，每个订单 10 秒内最多触发一次渠道查单，重复请求返回数据库当前状态；重新生成支付动作限制为每账号每分钟 10 次。配额使用共享 Redis，Redis 不可用时相应操作不会调用渠道。
- 查单失败或正在执行时，重复同步可能返回尚未更新的状态；已确认付款的入账恢复和渠道通知不受查单限流影响。待支付订单数量上限及跨账号的渠道配额见第十三阶段。
- 本地静态验证：backend TypeScript `--noEmit`、改动的支付服务及测试文件 ESLint（无错误）和 `git diff --check` 通过。
- 远端验证：`lch:/root/lumina` 在 `main` 的 `a90e907` 上运行支付服务定向 Jest 测试，1 套 29 项通过。首次运行发现旧测试对订单过期条件的断言与实际逻辑不符，修正断言后重跑通过；未运行全量测试、构建、部署或真实渠道联调。

## 第六阶段：客服实时连接限制（2026 年 12 月 3 日）

- 每个后端进程最多 200 条客服 SSE，同一账号最多 3 条（用户及管理端合计），超限返回 429。建连中及断开后清理尚未完成的连接仍占用配额，防止反复断开绕过上限。连接异常与 Redis 订阅失败时清理资源，客户端可继续通过轮询补齐消息。
- 计数按进程而非集群共享，跨实例可分别达到上限；每条 SSE 仍使用独立 Redis 订阅，尚未实现共享订阅扇出。应按实例数量规划 Redis 连接容量。
- 本地静态验证：backend TypeScript `--noEmit`、相关客服及 Redis TypeScript 文件 ESLint（无错误）与 `git diff --check` 通过。
- 远端验证：`lch:/root/lumina` 在 `main` 的 `20aef58` 上运行客服控制器定向 Jest 测试，1 套 4 项通过。首次运行有一项测试未等待模拟订阅启动而超时，修正测试同步后重跑通过；未运行全量测试、构建或部署。

## 第七阶段：验证码错误次数控制（2026 年 12 月 3 日）

- 邮箱和短信验证码验证改为 Redis 原子校验：允许四次错误，第五次错误使验证码失效，正确时仍一次性消费。计数与验证码共用键并保留原到期时间，新验证码覆盖旧值时重置计数，兼容升级前已发出的验证码。
- 恶意请求仍可消耗目标验证码的错误次数并使其失效；凭据变更重新认证和旧令牌撤销见第十阶段。
- 本地静态验证：backend TypeScript `--noEmit`、改动的认证测试和 Redis 文件 ESLint（无错误）及 `git diff --check` 通过。
- 远端验证：`lch:/root/lumina` 的 `c85e7d2` 上使用临时隔离 Redis 容器运行认证服务及 Redis 并发集成测试，2 套 22 项通过；验证了错误次数、TTL 保留、新码重置及并发一次性消费。测试后容器自动清理；未运行全量测试、构建或部署。

## 第八阶段：生图响应大小限制（2026 年 12 月 3 日）

- 生图上游 JSON 响应限制为 Base64 形式的 20 MiB 图片加 1 MiB 额外数据；下载及 Stability 二进制响应限制为 20 MiB，URL 和 Stability 响应仅接受声明为 PNG、JPEG 或 WebP 的内容类型。Base64 解码前校验格式及长度，解码后也检查大小和非空。
- 本阶段当时尚未限制下载 URL 的目标主机或重定向；后续防护见第九阶段。内容类型只校验声明，未验证图片文件内容。
- 本地静态验证：backend TypeScript `--noEmit`、生图服务及测试文件 ESLint（无错误）和 `git diff --check` 通过。
- 远端验证：`lch:/root/lumina` 在 `main` 的 `447cbf9` 上运行生图服务定向 Jest 测试，1 套 25 项通过，包括本机 HTTP 服务发送超限响应的实际下载测试。首次运行因旧 Stability 模拟响应缺少内容类型而失败，补齐模拟后通过；未运行全量测试、构建或部署。

## 第九阶段：生图下载地址限制（2026 年 12 月 3 日）

- URL 图片下载必须使用无凭据的标准 HTTPS 地址，主机名精确匹配 `IMAGE_DOWNLOAD_ALLOWED_HOSTS`，默认空列表拒绝下载。DNS 全部结果必须为允许的公网地址，连接固定至已校验地址；禁止重定向和代理，避免验证后切换目标。Base64 与 Stability 二进制响应不受此白名单影响。
- 部署前需根据可信上游提供的实际图片下载域名配置白名单，并重建 backend 容器使配置生效。图片类型仍只检查响应声明；内网通过公网地址或其他非标准路由暴露服务时仍需网络层隔离。
- 本地静态验证：backend TypeScript `--noEmit`、生图相关 TypeScript 文件 ESLint（无错误）及 `git diff --check` 通过。
- 远端验证：`lch:/root/lumina` 在 `main` 的 `096ba40` 上运行下载目标与生图服务定向 Jest 测试，2 套 49 项通过，覆盖域名限制、特殊地址、混合 DNS 结果及固定连接地址；未进行真实上游联调、全量测试、构建或部署。

## 第十阶段：凭据变更与旧令牌撤销（2026 年 12 月 3 日）

- 绑定或更换手机号时须通过当前密码、已有邮箱验证码或已验证手机号验证码重新认证，同时验证新手机号；未设置密码的旧账号可使用已有验证码方式。认证尝试按账号和来源限流。
- 用户增加 `sessionVersion`，签发及校验 JWT 时绑定版本；成功修改密码或手机号会原子递增版本，使旧令牌对后续请求失效。旧版无版本令牌视为版本 0，在首次凭据变更前保持兼容；并发变更会检查版本。前端完成变更后清除本地凭据并提示重新登录。
- 新增数据库迁移；已有长期连接不会被主动中断，重连和后续请求会检查新版本。历史数据中未能确认是否验证的邮箱仍须核查，否则不应将其视为可靠的身份验证方式。
- 本地静态验证：更新 Prisma Client 后，backend 和 frontend TypeScript `--noEmit`、Prisma schema 校验、相关后端文件 ESLint（无错误）及 `git diff --check` 通过。
- 远端验证：`lch:/root/lumina` 的 `148e528` 上，认证服务、JWT 策略及用户服务定向 Jest 测试 3 套 36 项通过；临时隔离 PostgreSQL 中 16 项 Prisma 迁移全部成功，测试后容器自动清理。未运行全量测试、构建或实际数据库迁移。

## 第十一阶段：供应商密钥加密（2026 年 12 月 3 日）

- 新建或更新供应商配置时使用独立的 `PROVIDER_CONFIG_ENCRYPTION_KEY` 以 AES-256-GCM 加密 API Key；管理接口不返回密钥，上游路由时才解密。缺少有效密钥时不能保存供应商配置。
- 旧明文配置为兼容仍可读取，需执行 `providers:encrypt-keys` 才会在数据库中加密；独立轮换命令及操作要求见[安全配置与轮换](security-operations.md)。旧数据库备份中的明文及可能已泄露的上游凭据不受代码更新影响。
- 本地静态验证：backend TypeScript `--noEmit`、供应商相关 TypeScript 文件 ESLint（无错误）及 `git diff --check` 通过。
- 远端验证：`lch:/root/lumina` 在 `4f76076` 上的供应商加密、配置及审计测试 3 套 14 项通过；在 `86aa235` 上使用临时 PostgreSQL 的迁移、轮换和跨记录回滚集成测试 1 套 2 项通过，容器已清理。未修改实际数据库、运行全量测试或构建。

## 第十二阶段：聊天和生图资源限制（2026 年 12 月 4 日）

- 聊天消息和生图任务在保存附件或参考图前检查可用余额，检查会扣除现有预留；聊天初查至少 0.01 光子，生图初查至少一张的价格。聊天完整预扣失败时清理本次消息与附件。
- 每账号最多 200 个聊天会话，最多 5 个 `PENDING` 或 `PROCESSING` 生图任务。创建时通过 PostgreSQL 事务级锁串行检查并写入，支持多实例；生图上传前先检查一次数量，事务内再次检查，竞争失败会清理本次参考图。
- 余额初查不是资金预留，之后余额仍可能变化；生图仍在 worker 中逐张预扣，不能保证入队后余额充足。并发请求在最终配额检查前仍可能短暂上传对象，累计存储配额与上传流量限制尚未实现；清理失败也可能留下孤儿对象，需后续处理。
- 本地静态验证：backend TypeScript `--noEmit`、改动的聊天、生图、钱包及资源配额文件 ESLint（无错误）和 `git diff --check` 通过。
- 远端验证：在 `6411721` 上生图和钱包定向测试通过，聊天套件首次因旧测试的异步模拟不完整而失败；修正模拟后在 `b5fed77` 上聊天 7 项通过，三套合计 48 项通过。`0cd5f17` 上临时 PostgreSQL 的并发配额集成测试 2 项通过，确认超限请求因配额被拒绝；容器已清理。未运行全量测试、构建或部署。

## 第十三阶段：支付订单数量与渠道配额（2026 年 12 月 4 日）

- 每个账号最多有 5 笔未过期、尚未确认付款的 `CREATED/PENDING` 订单；使用 PostgreSQL 事务级锁原子检查和创建，多实例共用上限。已过期、终态及已确认付款的订单不占用该配额，已有幂等键仍可读取原订单。
- 每个渠道在所有账号间共享每分钟 60 次下单或恢复动作、120 次主动查单的 Redis 配额。渠道饱和会拒绝相应主动请求；重复查单复用已有订单状态。支付通知、易支付回调必要的服务端查单和已确认付款的入账恢复不受主动请求配额限制。
- 固定配额可能需根据渠道实际限额和业务流量调整；多实例须共用 Redis 和 PostgreSQL。因并发或数据库失败被拒绝的创建请求也可能已消耗渠道请求配额。
- 本地静态验证：backend TypeScript `--noEmit`、支付与资源配额相关 TypeScript 文件 ESLint（无错误）及 `git diff --check` 通过。
- 远端验证：`lch:/root/lumina` 在 `ae5b289` 上支付服务定向 Jest 测试 33 项通过；临时 PostgreSQL 资源配额集成测试 3 项通过，覆盖并发订单限制及过期、已确认付款订单排除。测试容器已清理；未运行真实渠道联调、全量测试或构建。

## 严重

### 生产部署接受公开的默认凭据和配置加密密钥

Compose 为 `JWT_SECRET`、`ADMIN_PASSWORD` 和数据库密码提供已知默认值。保留默认签名密钥时，服务端可能接受冒充已有账号的令牌；首次创建管理员时，默认密码也可用于登录。`.env.example` 还提供公开固定的支付、短信和对象存储配置加密密钥，Compose 只要求它们非空。若直接使用示例值，数据库或备份泄露后，渠道与存储凭据可被离线解密。生产启动应拒绝所有缺失或已知示例凭据。已使用这些值的环境需要轮换 JWT 密钥和管理员密码、撤销旧会话；配置密文须先用旧密钥解密并以新随机密钥重加密，再轮换可能已泄露的支付、短信和对象存储凭据。[数据库默认密码](../docker-compose.yml#L7) · [认证默认值](../docker-compose.yml#L55) · [示例密钥](../.env.example#L54) · [支付与短信示例密钥](../.env.example#L86) · [密钥派生](../apps/backend/src/modules/payments/services/payment-config-crypto.service.ts#L43) · [JWT 校验](../apps/backend/src/modules/auth/strategies/jwt.strategy.ts#L14) · [管理员初始化](../apps/backend/src/modules/users/users.service.ts#L43)

## 高危

### 易支付 `submit.php` 模式存在未付款入账风险

下单会对用户可控的商品名签名，并把签名返回浏览器。回调使用相同密钥和字段边界存在歧义的签名规则，验签后可直接触发充值。应使用服务端固定的商品名、严格校验回调字段，并在入账前独立向渠道核对商户、订单、金额和支付状态。该发现针对 `submit.php` 模式。[下单签名](../apps/backend/src/modules/payments/channels/epay/epay.adapter.ts#L84) · [回调验签](../apps/backend/src/modules/payments/channels/epay/epay.adapter.ts#L163) · [入账逻辑](../apps/backend/src/modules/payments/services/payment.service.ts#L398)

### 注册可预占未验证邮箱，后续管理员初始化可能导致提权

注册只验证所选方式，却同时保存邮箱和手机号。短信注册可占用他人的邮箱，同时保留注册者的密码和短信登录能力。如果这个邮箱后来被配置为 `ADMIN_EMAIL`，启动流程会直接提升现有账号。应逐一验证登录标识再绑定，并使用独立流程创建管理员。[注册](../apps/backend/src/modules/auth/auth.service.ts#L237) · [启动时角色更新](../apps/backend/src/modules/users/users.service.ts#L56)

### 默认部署入口以明文传输登录凭据

Compose 将仅监听 HTTP 的 Nginx 发布到宿主机。客户端可直接访问该端口且没有 TLS 时，密码、验证码和令牌会走明文。应强制公网入口使用 HTTPS，并限制源站端口仅供受信代理访问。[端口发布](../docker-compose.yml#L100) · [Nginx 监听](../nginx/Dockerfile#L7)

### 聊天上下文查询会消耗共享上游配额

普通登录用户查询上下文用量时，无需余额即可占用真实生成请求共用的配额。配额耗尽后，其他用户的聊天请求可能失败。查询应只读取模型元数据，在实际发起上游请求前再占用配额。[上下文查询](../apps/backend/src/modules/chat/chat.service.ts#L247) · [共享配额](../apps/backend/src/modules/providers/providers.service.ts#L492)

## 中危及其他风险

> 本节下列支付与账务条目是第一阶段审查时的原始发现。微信优惠券金额及响应验签、支付宝收款身份、在途订单配置版本、钱包并发增减、提示词优化幂等键、预扣时限、结算后的错误处理、迟到支付和缺失用量估算现已按“第二阶段：支付与账务正确性”更新源码。静态检查通过；动态测试未取得结果。原描述用于保留审查基线，不代表这些项目仍按原状态运行。

- **微信优惠券支付可能已扣款却无法入账。** 下单使用订单总额 `amount.total`，回调和主动查单却取扣除优惠券后的 `payer_total` 与本地总额比较；使用优惠券时合法成功支付会被拒绝。应以 `amount.total` 核对订单，另存 `payer_total` 用于对账。[下单金额](../apps/backend/src/modules/payments/channels/wechat/wechat.adapter.ts#L91) · [回调金额](../apps/backend/src/modules/payments/channels/wechat/wechat.adapter.ts#L179) · [查单金额](../apps/backend/src/modules/payments/channels/wechat/wechat.adapter.ts#L194) · [本地金额校验](../apps/backend/src/modules/payments/services/payment.service.ts#L537) · [微信支付字段说明](https://pay.wechatpay.cn/doc/v3/merchant/4013070368)
- **微信 API 可能误拒有效的签名响应。** 适配器让 Axios 先解析 JSON，再用 `JSON.stringify(response.data)` 重建报文验签。微信支付要求使用原始响应正文；只要空白、转义或数字格式在重建时变化，正确签名也会验不过，下单和查单等调用可能失败。应保留原始响应字节验签，通过后再解析 JSON。[响应重建](../apps/backend/src/modules/payments/channels/wechat/wechat.adapter.ts#L254) · [微信支付验签规则](https://pay.wechatpay.cn/doc/v3/merchant/4013053420)
- **支付宝回调未核对商户身份。** 验签后仅提取订单号、状态和金额，未核对通知中的 `app_id` 与 `seller_id` 是否属于该订单的收款商户；支付宝官方要求验签后逐项检查。跨商户错认取决于公钥和服务商配置，当前静态审查未证明可直接利用。应在入账前绑定并比对应用和卖家身份。[回调解析](../apps/backend/src/modules/payments/channels/alipay/alipay.adapter.ts#L122) · [支付宝通知校验规则](https://developer.alibaba.com/docs/doc.htm?articleId=106448&docType=1&treeId=204)
- **修改支付渠道配置会影响在途订单对账。** 订单只保存渠道 ID，回调验签和主动查单读取渠道的当前配置。若订单创建后更换商户或密钥，原订单可能无法验签或查询，付款后不能自动入账。应为订单固定配置版本，并保留旧配置直到在途订单结清。[渠道更新](../apps/backend/src/modules/payments/services/payment-channel.service.ts#L74) · [查单与回调](../apps/backend/src/modules/payments/services/payment.service.ts#L334) · [订单结构](../apps/backend/prisma/schema.prisma#L334)
- **钱包入账依赖无续租的 30 秒锁。** 充值和管理员调账读取余额后写入绝对值；如果数据库阻塞或进程暂停超过 Redis 锁期限，后续操作可取得新锁并并发写入，导致一笔余额更新被覆盖。应使用数据库原子增减并维持流水幂等，避免仅靠有时限的进程外锁保证资金正确性。[锁期限](../apps/backend/src/modules/wallet/wallet.service.ts#L77) · [充值写入](../apps/backend/src/modules/wallet/wallet.service.ts#L692) · [管理员调账](../apps/backend/src/modules/wallet/wallet.service.ts#L746)
- **提示词优化的毫秒幂等键可能漏扣并发请求。** 同一用户同毫秒发起的优化请求共用 `prompt-opt:${userId}:${Date.now()}`；钱包将重复预扣与结算视为已完成，但每个请求都会调用上游。应为每次请求生成唯一 ID，并在账本层明确区分重试与独立调用。[键生成与上游调用](../apps/backend/src/modules/image/image.service.ts#L118) · [预扣幂等](../apps/backend/src/modules/wallet/wallet.service.ts#L120) · [结算幂等](../apps/backend/src/modules/wallet/wallet.service.ts#L200)
- **预扣过期后已交付内容可能无法结算。** 钱包预扣在 Redis 中仅保留 10 分钟，过期后 `settle` 直接拒绝。聊天流在预扣后持续向客户端发送内容，直到上游结束才结算；流超过 10 分钟时可能已交付内容却没有收款。应给上游调用设总时长，或使用可续期、可恢复的持久预留和补记流程。[预扣期限](../apps/backend/src/modules/wallet/wallet.service.ts#L73) · [过期拒绝](../apps/backend/src/modules/wallet/wallet.service.ts#L224) · [聊天结算](../apps/backend/src/modules/chat/chat.service.ts#L659)
- **提示词优化扣款后仍可能向用户报失败。** 完成 `settle` 后还要写 Redis 上游状态；若这一步失败，统一异常处理尝试退回已经清理的预扣，向用户返回错误，但账本扣费不变。应隔离非关键的上游状态记录错误，并按持久交易状态进行退款或恢复结果。[扣费与后续操作](../apps/backend/src/modules/image/image.service.ts#L153) · [异常处理](../apps/backend/src/modules/image/image.service.ts#L177) · [退款逻辑](../apps/backend/src/modules/wallet/wallet.service.ts#L307)
- **默认注册赠额可被批量领取。** 生产 Compose 默认给每个新账号 10 光子；邮箱注册没有来源限流或奖励领取主体限制。控制多个邮箱的用户可以重复领取赠额并消耗付费上游配额。应按业务政策限制奖励领取，评估生产默认赠额，并监控新账号的集中消费。[生产默认值](../docker-compose.yml#L65) · [赠额创建](../apps/backend/src/modules/users/users.service.ts#L101) · [注册入口](../apps/backend/src/modules/auth/auth.controller.ts#L83)
- **未支付订单和主动查单缺少请求配额。** 登录用户可不断换 `Idempotency-Key` 创建最低 0.1 元的订单而不付款，再反复同步订单触发渠道查单。全局限流守卫未启用，也没有按账号限制待付订单数或查单频率；大量请求可堆积订单并消耗渠道接口配额。应限制未结订单数和同步频率，并复用短期查单结果。[下单与查单入口](../apps/backend/src/modules/payments/controllers/payments.controller.ts#L33) · [创建订单](../apps/backend/src/modules/payments/services/payment.service.ts#L66) · [主动查单](../apps/backend/src/modules/payments/services/payment.service.ts#L323)
- **邮件验证码可用于枚举账号并批量触发 SMTP。** 登录与注册发码按邮箱存在与否返回不同错误；邮件只按目标邮箱设置冷却，没有按来源和全局邮件量限流。攻击者可轮换邮箱批量触发发送。应统一公开响应，并限制来源与全局邮件配额。[发码入口](../apps/backend/src/modules/auth/auth.controller.ts#L31) · [邮箱检查和冷却](../apps/backend/src/modules/auth/auth.service.ts#L111) · [未挂载的限流模块](../apps/backend/src/app.module.ts#L29)
- **客服实时订阅没有连接数上限。** 任意登录用户可反复开启 SSE，每条连接都会复制独立的 Redis 订阅客户端；单账号堆积长连接可耗尽 Redis 连接和后端句柄。应限制单账号与全局并发连接数，并用共享订阅向连接扇出事件。[订阅入口](../apps/backend/src/modules/support/support.controller.ts#L62) · [Redis 客户端复制](../apps/backend/src/redis/redis.service.ts#L121) · [长连接代理](../nginx/Dockerfile#L30)
- **聊天和生图查询的分页大小没有上限。** 普通用户可传很大的 `limit`，服务直接用于 Prisma 查询；聊天消息还逐条生成对象存储签名 URL。已有较多自身数据的账号可用单请求占用大量查询、内存和签名计算。应给所有分页接口设合理的 `limit` 上限。[聊天 DTO](../apps/backend/src/modules/chat/dto/chat.dto.ts#L26) · [生图 DTO](../apps/backend/src/modules/image/dto/image.dto.ts#L60) · [聊天消息查询](../apps/backend/src/modules/chat/chat.service.ts#L172)
- **登录保护和会话撤销不足。** 全局限流模块未挂载守卫，密码登录可反复尝试。错误验证码会立即作废目标账号当前的验证码。持有有效令牌的人还能凭新手机号的验证码更换短信登录方式，修改密码后旧令牌仍有效。应按账号和来源限流，对验证码失败做原子计数，要求通过现有登录方式重新认证后才能变更凭据，并在变更后撤销旧会话。[限流配置](../apps/backend/src/app.module.ts#L29) · [验证码消费](../apps/backend/src/redis/redis.service.ts#L148) · [手机号绑定](../apps/backend/src/modules/auth/auth.controller.ts#L122) · [JWT 校验](../apps/backend/src/modules/auth/strategies/jwt.strategy.ts#L21)
- **余额不足的账号仍可占用存储和队列。** 聊天在余额检查前保存附件及消息，单次附件上限为 20 MiB。生图在余额检查前保存参考图并入队。创建空聊天会话也没有单账号数量限制。应在持久化和入队前执行配额检查或预留余额，并限制单账号存储量、会话数及待处理任务数。[聊天附件](../apps/backend/src/modules/chat/chat.service.ts#L509) · [生图入队](../apps/backend/src/modules/image/image.service.ts#L231) · [创建会话](../apps/backend/src/modules/chat/chat.service.ts#L55)
- **生图下载和解码缺少响应大小限制。** 如果上游返回的 URL 或重定向可被控制，后端可能访问内网服务，或将超大响应保存为用户可访问的对象。Base64 图片路径同样未限制上游响应体大小，直接解码可能占用大量内存。应限定可信 HTTPS 域名、校验每一跳的目标地址，并限制响应类型和大小；上游 POST 与 Base64 解码也应设置上限。[生图下载](../apps/backend/src/modules/image/image.service.ts#L932) · [Base64 解码](../apps/backend/src/modules/image/image.service.ts#L953)
- **供应商 API Key 明文入库。** 数据库及备份包含原始密钥。仅修改供应商地址时，旧密钥会被保留并用于访问新地址。应使用独立密钥存储，将密钥绑定到上游来源，并在地址变更时要求重新配置密钥。[供应商写入](../apps/backend/src/modules/providers/providers.service.ts#L227) · [配置更新](../apps/backend/src/modules/providers/providers.service.ts#L266)
- **迟到的成功支付回调可能无法入账。** 本地订单过期后会停止查单并拒绝成功回调，即使用户已付款。应使用渠道确认的支付时间，并保留幂等对账及补记或退款路径。[订单查询](../apps/backend/src/modules/payments/services/payment.service.ts#L323) · [入账期限](../apps/backend/src/modules/payments/services/payment.service.ts#L435)
- **上游缺失用量时可能按零费用结算。** 聊天正文已经发送给用户，流式适配器仍可用零用量结束请求；非流式提示词优化也把缺失的 `usage` 记为零，优化结果照常返回。应对已交付内容使用可追溯的估算规则，并持久化需要重试的结算。[流式用量](../apps/backend/src/modules/chat/adapters/openai.adapter.ts#L154) · [聊天结算](../apps/backend/src/modules/chat/chat.service.ts#L669) · [非流式用量](../apps/backend/src/modules/chat/adapters/openai.adapter.ts#L64) · [优化结算](../apps/backend/src/modules/image/image.service.ts#L149)
- **开发 Compose 会向宿主机全部接口发布基础设施端口。** 开发配置把使用示例密码的 PostgreSQL、无密码的 Redis 和 MinIO 映射到 `0.0.0.0`。若开发机可被不可信网络访问，这些服务可被直接连接。应将端口绑定到 `127.0.0.1` 或隔离开发网络。[开发端口](../docker-compose.dev.yml#L14)

## 依赖与验证范围

- 锁文件中的 Next.js `14.2.35` 与生产镜像中的 Node.js 20 均已结束官方支持。应升级到受支持的版本，并在注册表可用时重跑生产依赖审计。[锁文件](../pnpm-lock.yaml#L6735) · [生产镜像](../apps/frontend/Dockerfile#L25) · [Next.js 支持策略](https://nextjs.org/support-policy) · [Node.js 生命周期](https://nodejs.org/en/about/eol)
- 原审查记录显示：前端认证存储功能检查通过；后端 30 套测试中，16 套共 82 项通过，其中支付与钱包 7 套共 47 项通过。其余 14 套因本机 Prisma 生成类型过旧和缺少 bcrypt 原生模块而未运行。本轮未重新运行测试。
- 本轮补充采用静态源码审查，未做线上或真实支付动态验证；锁过期竞态、同毫秒幂等碰撞等条件性路径也未做压力复现。原审查的 `pnpm audit --prod` 因注册表连接失败未完成。
