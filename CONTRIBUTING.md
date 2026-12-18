# 贡献指南

感谢参与 TeamFlow！本文是团队协作与提交流程的入口；编码规范、契约优先级、DoD 与评审红线以 [docs/DEV_CONSTRAINTS.md](./docs/DEV_CONSTRAINTS.md) 为准。

## 快速开始

```bash
cp .env.example .env
docker compose up -d postgres redis
pnpm install
pnpm --filter @teamflow/shared build
pnpm --filter @teamflow/api db:generate
pnpm --filter @teamflow/api db:deploy
pnpm --filter @teamflow/api db:seed
pnpm dev
```

演示账号（seed 后）：`alice@example.com` / `Passw0rd!`、`bob@example.com` / `Passw0rd!`。

## 提交流程

1. **先开 Issue**：缺陷用「缺陷报告」模板，需求用「功能建议」模板；写清背景、验收标准与影响面。一个 Issue 只做一件事。
2. **切分支**：从 `main` 创建 `feat/<scope>`、`fix/<scope>`、`refactor/<scope>`、`docs/<scope>`、`test/<scope>`、`chore/<scope>`；生命周期建议 ≤3 天。
3. **小步提交**：使用 Conventional Commits（`feat|fix|refactor|test|docs|chore|perf|build|ci(scope): subject`）；每个提交保持可构建；禁止提交 `.env`、密钥、构建产物与临时文件。
4. **提交 PR**：按 PR 模板逐项自检；关联 Issue（如 `Closes #123`）；单 PR 聚焦一件事（参考 `DEV_CONSTRAINTS.md` ≤400 行 diff）。
5. **评审与合并**：CI 的 `quality`、`web-e2e` 两个检查必须全绿；至少 1 位维护者 Approve 且 review 讨论全部解决；使用 Squash merge，合并后自动删除分支。

`main` 分支受保护：默认要求走 PR、CI 通过且至少 1 位评审；仓库管理员与组织所有者拥有 bypass 权限，可直接合并或处理紧急情况（团队约定仍建议走 PR 并等待 CI 全绿）。

## 本地检查

```bash
pnpm openapi:lint               # OpenAPI 契约校验
pnpm lint                       # ESLint（api/web）
pnpm typecheck                  # 全仓类型检查
pnpm test                       # shared / api / web 单测
pnpm build                      # 全仓构建
pnpm --filter @teamflow/api test:e2e   # API e2e（需 Postgres/Redis 已启动）
pnpm --filter @teamflow/web test:e2e   # Playwright（需 dev 服务运行且已 seed）
```

## 契约与数据变更

- **API 契约**：同一次 PR 更新 `docs/openapi.yaml`、`docs/API_CONTRACT.md`（新错误码登记到 §6）与 `packages/shared` schema；先改契约再改实现。
- **数据库**：提交新的 Prisma 迁移（`prisma migrate dev --name <snake_case>`）；禁止手改已合并迁移，禁止对共享环境使用 `db push`；生产使用 `db:deploy`。
- **权限与租户边界**：新增项目级端点必须叠加 `PermissionGuard` + `@RequirePermission` 并做资源归属解析；测试覆盖「有权限成功 + 无权限 403/404」。
- **敏感配置**：账号级集成配置（IM 机器人等）只存加密密文，接口不回传密钥；日志与错误消息不得包含密钥、token 或完整 webhook。

## 依赖与版本

- 主版本锁定：Next 14 / React 18 / NestJS 10 / Prisma 6 / Node 24 / pnpm 10（详见 `DEV_CONSTRAINTS.md` §1）。
- 实时层版本精确锁定（Yjs / Hocuspocus / y-protocols），禁止浮动升级。
- Dependabot 每周提 minor/patch 组合 PR；主版本升级需单独 Issue/PR 并附回归说明。

## 评审要点

评审对照 [docs/DEV_CONSTRAINTS.md §20](./docs/DEV_CONSTRAINTS.md#20-评审清单reviewer-快速对照)：契约一致、权限与归属、事务与并发、输入校验、输出脱敏、前端状态、实时链路、测试边界与可观测性。

- 不放宽既有断言来让测试变绿；不跳过 CI 或 Git hooks。
- 作者不 Approve 自己的 PR；需要紧急合并时联系其他维护者。

## 安全

漏洞请按 [SECURITY.md](./SECURITY.md) 私密报告，不要在公开 Issue 中披露细节。

## 文档索引

- [README](./README.md)：功能概览、本地开发、部署与测试
- [PRD](./docs/PRD.md)：需求与验收标准
- [ARCHITECTURE](./docs/ARCHITECTURE.md)：模块划分、实时与队列架构
- [DATA_MODEL](./docs/DATA_MODEL.md)：数据模型与不变量
- [API_CONTRACT](./docs/API_CONTRACT.md) / [openapi.yaml](./docs/openapi.yaml)：REST 契约与错误码
- [REALTIME_PROTOCOL](./docs/REALTIME_PROTOCOL.md)：实时协议
- [DEV_CONSTRAINTS](./docs/DEV_CONSTRAINTS.md)：开发约束、DoD 与评审清单
