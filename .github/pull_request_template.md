## 变更内容

<!-- 这个 PR 做了什么、为什么；关联 Issue 用 Closes #123 -->

-

## 变更类型

- [ ] feat 新功能
- [ ] fix 缺陷修复
- [ ] refactor 重构
- [ ] docs 文档
- [ ] test / chore / ci / build

## 自检（对照 `docs/DEV_CONSTRAINTS.md` §18 Definition of Done）

- [ ] 已本地运行 `pnpm lint && pnpm typecheck && pnpm test && pnpm build`
- [ ] 涉及 API 契约：已同步 `docs/openapi.yaml`、`docs/API_CONTRACT.md`（含错误码表）与 `packages/shared`
- [ ] 涉及数据库：已提交新的 Prisma 迁移（未手改已合并迁移）
- [ ] 权限/多租户用例：覆盖「有权限成功 + 无权限 403/404」
- [ ] 新增/修改逻辑有单测或 e2e 覆盖，未放宽既有断言
- [ ] UI 变更：已附截图，空态/加载态/错误态完整，键盘可操作
- [ ] 无密钥、无 `any`、无 TODO 残留、日志无敏感信息

## 测试与证据

<!-- 关键命令输出、截图、冒烟记录；未验证项请如实说明并给出原因 -->

## 风险与回滚

<!-- 迁移/兼容性/依赖升级影响，以及回滚方式 -->
