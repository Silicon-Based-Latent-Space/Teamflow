# 安全策略

## 支持的版本

仅 `main` 分支的最新提交接受安全修复，不单独维护历史版本分支。

## 报告漏洞

请**不要**在公开 Issue、讨论或 PR 中披露漏洞细节。请使用 GitHub 私密漏洞报告提交：

<https://github.com/Silicon-Based-Latent-Space/Teamflow/security/advisories/new>

报告中请尽量包含：

- 受影响的端点、页面或模块，以及复现步骤 / PoC
- 影响评估（权限提升、数据泄露、越权访问等）
- 修复建议（如有）

我们会在确认后尽快回复，并在修复发布后与你确认披露方式。

## 安全范围

- 认证与会话：JWT 轮换、Refresh Cookie、登出吊销
- 授权：17 项细粒度权限、成员/角色/权限覆盖、邀请流程、非成员 404 边界
- 看板与实时：REST 写库 → Redis → Yjs 广播链路、Hocuspocus 认证、awareness 身份
- 数据与上传：任务/评论/附件/报告接口、MIME 与魔数校验、签名下载链接、SSRF 防护
- 账号级集成：IM 机器人 / AI / 邮件凭据的按账号加密存储与隔离
- 依赖与 CI/CD 配置

## 不在范围

- 上游依赖的已知漏洞（请参考 Dependabot 安全公告或直接反馈给上游）
- 需要攻击者已持有管理员权限或数据库直连权限的问题
- 默认演示种子账号（固定密码仅用于本地开发，不应部署到公网）

## 部署方注意事项

- 生产必须设置唯一随机的 `JWT_SECRET`（同时用于派生账号集成配置加密密钥，轮换后需重新绑定 IM 机器人）；不要使用仓库示例值。
- 生产设置 `COOKIE_SECURE=true`、`AI_ALLOW_LOOPBACK=false`，并经 HTTPS 访问。
- Postgres / Redis / MinIO 端口不要直接暴露公网；经反向代理部署时设置 `TRUST_PROXY`，否则限流会将所有用户计为同一 IP。
- 非一次性演示环境不要执行 `db:seed`（生产必须显式 `ALLOW_DEMO_SEED=true` 才允许）。
- 发现泄露的凭证（AI Key、IM webhook、JWT_SECRET 等）后立即轮换，并检查 `audit` 相关记录与绑定状态。
