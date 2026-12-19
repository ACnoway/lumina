# 生图项目与无限画布

## 使用

1. 通过主导航进入 `/canvas`，也可从 `/image` 的「打开无限画布」或历史记录的「打开画布」进入 `/canvas?project=项目ID`。每个画布对应一个项目，已有布局和图片继续使用。左侧「＋」可新建画布，名称 1–60 字，每个账号最多 100 个。未指定项目时优先恢复上次使用的项目，其次选择最近新建的项目；还没有项目时，首次主动生成会先新建画布。仅访问页面或填入示例不会创建项目。普通生图页的未分组生成仍不建项目。
2. 新作品按提交时所选项目归档，成功图片自动排入项目画布。要整理旧作品，切回「未分组」，从最近作品或历史记录打开一组任务，选目标项目后点击「整组加入项目」。归档不生成新图片、不计费。重复归档会被拒绝。
3. 拖动空白处平移，滚轮围绕指针缩放，手机支持双指缩放。「选择」可拖动图片，用右下角手柄等比缩放，双击预览；「抓手」可从图片上拖动整个画布。点击缩放百分比恢复 100%，「适应」只调整视角，「整理」确认后重排并重置图片尺寸。「详情」打开右侧结果面板，选中图片也可直接「用作参考」。
4. 画布聚焦时用 `V` 切换选择工具，`H` 切换抓手，`[` / `]` 切换作品，方向键移动作品或平移视口，`Shift` 加大步长，`+` / `-` 缩放，`0` 适应全部，`1` 原始比例，空格预览，回车打开详情，`Esc` 取消选择并退出抓手模式。
5. 切换项目时，本页最多保留 8 组离开的编辑草稿（含参考图），不上传草稿、刷新即失效。浏览器记住账号最近选择的项目；从历史打开指定任务时以任务归属为准，优先恢复未完成任务。生成或布局保存期间不能切换或删除项目。
6. 项目删除只移除项目与布局，任务、图片和计费记录不删除，任务回到「未分组」。画布按任务创建时间展示最近 500 张成功作品；超过上限的旧图不再显示，下一次保存也不保留其画布坐标，完整任务仍可从历史记录分页查看。

## 同屏创作

- 顶部「画布」「结果与作品库」可分别收起两侧面板。宽度不足 1024 px 时默认收起，点按钮打开抽屉。点击左上角返回普通生图页，保留当前项目；草稿仅在当前页面内存中保存，不跨页面迁移。
- 底部创作栏可选择模型、输入提示词，用「参数」选比例、张数、反向提示词或执行单独计费的优化。支持拖入、粘贴或上传一张参考图。检查预计费用后点箭头或按 `Ctrl+Enter` / `⌘+Enter` 生成。
- 「结果」显示当前任务和最近记录，「作品库」按页展示本人所有项目及未分组任务。点击图片可预览下载，也能复用提示词或单张参考图，不改变原作品归属。选择支持参考图的模型后才能使用图片继续创作。

## API 和存储

所有接口沿用登录认证并按账号隔离。路径相对后端，浏览器请求加 `/api` 前缀。

| 方法与路径 | 约定 |
| --- | --- |
| `GET /image/projects` | 返回 `{id,name,revision,taskCount}` 数组；计数单位为任务，不是图片 |
| `POST /image/projects`、`PATCH /image/projects/:id` | 请求 `{name}`，分别新建、重命名，返回项目摘要 |
| `DELETE /image/projects/:id` | 删除项目并解除任务归属，不改写执行中的任务心跳 |
| `PATCH /image/tasks/:id/project` | 请求 `{projectId}`，仅可将自己的未分组任务原子归档至自己的项目 |
| `POST /image/generate` | 可选 `projectId`；按[请求幂等规则](image-request-idempotency.md)区分项目 |
| `GET /image/history` | `projectId` 缺省为全部，`unfiled` 为未分组，其他值按项目筛选 |
| `GET /image/projects/:id/artworks` | 返回 `{items,truncated}`，按任务时间、ID 降序及子图序号升序排列，提示词预览限 120 字 |
| `GET /image/projects/:id/layout`、`PUT /image/projects/:id/layout` | 读取、替换 `{revision,nodes,viewport}`，保存返回新的 `{revision}` |

节点为 `{taskId,sequence,x,y,width}`，以任务和序号唯一定位当前项目内的成功图片；旧单图序号为 0。坐标为图片左上角，宽度 64–2048。视角为 `null`（自动适应）或 `{x,y,zoom}`，中心点按画布世界坐标计，缩放 0.1–4，坐标范围 ±1,000,000。布局不存原图、提示词或临时签名地址。

同一窗口串行提交布局，在途期间合并连续调整。服务端按账号、项目及版本条件更新；旧版本返回 409。网络失败可重试，冲突时可确认放弃本页调整后重新载入，避免覆盖其他窗口的修改。保存失败时先处理提示再离开页面。

## 升级与专项验证

先备份数据库，部署 `20261219000000_image_projects` 迁移，再启用配套的新后端与前端。迁移新增 `image_projects` 表和 `image_generations.projectId` 可空外键及索引，无需回填旧图。没有新增运行依赖或环境变量。

以下命令使用已安装依赖的开发工作区。`TEST_DATABASE_URL` 必须显式指向独立、可销毁的测试数据库，未设置时集成测试跳过。不要在业务库中执行测试迁移。

```bash
pnpm --filter @lumina/shared build
pnpm --filter backend exec prisma generate
pnpm --filter frontend test
DATABASE_URL="${TEST_DATABASE_URL:?需要独立测试库}" pnpm --filter backend exec prisma migrate deploy
pnpm --filter backend exec jest --runInBand --runTestsByPath \
  src/modules/image/image-project.service.spec.ts \
  src/modules/image/image-project.integration.spec.ts \
  src/modules/image/image-request-idempotency.spec.ts \
  src/modules/image/image.service.spec.ts
```
