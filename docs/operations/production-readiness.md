# 部署与生产就绪说明

本页提供自托管部署的最小拓扑说明、配置安全边界，以及正式上线前必须在目标环境完成的验收清单。Hoox 当前处于 `0.x` 阶段（`v0.1.11`），仓库维护[单机自托管 Compose](self-hosting.md) 和 [`deploy/demo/`](../../deploy/demo/) 演示部署两条单机路径，均以 development 运行模式装配，**不提供 production 模式的部署编排或自动回滚保障**。v0.1.8 起公开发布运行镜像（同样以 development 运行模式运行），用法见[拉取已发布的镜像](self-hosting.md#拉取已发布的镜像)。

## 仓库已证明 vs 仍需目标环境验收

- **仓库当前可证明**：
  - API、Scheduler、Worker 使用独立 production 装配，不回退到 development 身份、Fake Sandbox 或内存队列。
  - production 配置解析拒绝 development 变量、明文依赖端点、错误 TLS/角色与未声明环境键（由 `corepack pnpm config:check:production` 校验）。
  - 依赖使用精确版本并锁定 `pnpm-lock.yaml`，CI 执行生产依赖漏洞审计；vendored 源码保留来源与许可证（见 [`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md)）。
- **目标环境必须自行验收**：
  - 生产镜像的 runtime-only 闭包、非 root 运行、只读文件系统与 SBOM。
  - 真实 PostgreSQL 17、S3/OSS、Sandbox（E2B / CubeSandbox / 腾讯云 AGS / 阿里云 Agent Sandbox）、模型端点与网络代理的联合 readiness。
  - Better Auth / 自定义 OIDC 身份、账号恢复、会话撤销与组织级权限。
  - 跨 Tenant 越权矩阵、配额、限流与运维访问审计。
  - 对象存储 / CDN 的 CORS、`nosniff`、CSP、缓存与独立下载 origin。
  - 容量基线、故障阈值、告警、备份恢复、多副本滚动发布与破坏性迁移演练。
  - 部署平台 admission policy、entrypoint/command 防覆盖与网络策略。

## 最小部署拓扑（参考 `deploy/demo/`）

完整单机部署包含 PostgreSQL 17、S3 兼容对象存储（如 MinIO 或云端 S3/OSS）、反向代理（TLS 终止），以及 6 个应用组件：

| 组件 | 默认回环监听 | 反向代理路径建议 |
| --- | --- | --- |
| 用户 Web（静态） | `127.0.0.1:4173` | `/`、`/en/`（公开首页）、`/app*` 与 `/join*`（工作台 SPA，带 `noindex`） |
| Hoox API | `127.0.0.1:3001` | `/api/`（健康检查 `/api/live`、`/api/ready`；**禁止暴露 `/internal/`**） |
| Admin Web（静态） | `127.0.0.1:4174` | `/admin/`（后台静态页，建议独立鉴权与 `noindex`） |
| 统一 Admin API | `127.0.0.1:3003` | `/v1/admin/`（CLI 使用 `hoox_at_` 后台访问令牌访问 Agent 配置路由） |
| Agent Worker | 无入站端口 | — |
| Scheduler | 无入站端口 | — |

- PostgreSQL、对象存储与各后端进程只监听回环或私网地址，禁止直接暴露数据库与内部端口到公网。
- 内部端点 `/internal/` 仅供控制面从私网/回环调用；反向代理**必须**拒绝直接或重写访问（含 `/api/internal/` 去前缀转发）。
- `API_PUBLIC_ORIGIN` 为浏览器/API 对外 HTTPS origin；`S3_PUBLIC_ENDPOINT` **必须**使用独立的专用对象 origin，禁止经应用同源路径代理对象正文。
- 首次初始化管理员（非直接回环或生产环境）必须配置至少 32 字节的 `INSTALLATION_SETUP_TOKEN`；初始化完成后令牌不能再次提权。模型、沙箱、品牌与用户端功能开关可在 `/admin/` 在线配置。
- 参考文件包括 `Dockerfile.demo`、`deploy/demo/docker-compose.yml`、`deploy/demo/nginx*.conf.template`、`deploy/demo/*.env.example` 与 `deploy/production.env.example`。凭据由部署环境提供。

### CLI 登录与代理

在 Admin Control API 配置 `ADMIN_WEB_URL`，如 `https://admin.example.invalid/` 或 `https://hoox.example.invalid/admin/`。控制 API 根据该配置返回浏览器授权链接。留空时使用控制 API 同源的 `/admin/access-tokens`。

- CLI 使用的控制 API 入口将 `POST /v1/admin/control/cli-login/start` 和 `POST /v1/admin/control/cli-login/redeem` 转发给 Admin Control API。两条路由无需浏览器会话，可在代理限制请求速率。`hoox logout` 使用的 `POST /v1/admin/control/cli-login/revoke` 同样转发，保留 `Authorization`。后台命令路由按实际使用范围转发，保留 `Authorization` 和 `Idempotency-Key`，由 Admin Control API 复核 `hoox_at_` 令牌的权限。Demo 的 Nginx 白名单与命令行可用操作按方法和路径对账（`tests/deployment/demo-cli-gateway.test.ts`），新增命令行操作时需同步放行。
- 后台 Web 入口提供 `/access-tokens` 或 `/admin/access-tokens` 页面并保留 `cli-code` 查询参数。浏览器同源代理将 `POST /v1/admin/control/cli-login/inspect` 和 `POST /v1/admin/control/cli-login/approve` 转发给同一 Admin Control API，保留现有后台会话鉴权。`/api/` 继续代理登录所需的 Hoox API 路由。
- CLI 模型草稿、用户端绑定预览和 Skill/MCP 管理路由也必须转发到 Admin Control API。模型草稿创建路由为 `POST /v1/admin/control/model-providers/cli-drafts`，用户端绑定预览为 `POST /v1/admin/control/user-app/cli-binding/<definitionId>`。后台为 `hoox_at_` 凭据复核各自的委托权限。开发者使用后台会话填写密钥和确认用户端绑定。
- CLI 读取和筛查用户端 Run 的代理路由位于 `/v1/admin/control/user-app-runs` 和 `/v1/admin/control/user-app-screenings`。按管理 API 契约转发这些路由，控制面复核界面上单独勾选的委托权限并记录审计。[管理 API OpenAPI](../reference/openapi/admin-v1.json)

### 沙箱镜像与云端模板

在官方仓库 `main` 上手动运行 GitHub Actions [沙箱镜像构建与冒烟](../../.github/workflows/sandbox-images.yml) 时按 `publish_target` 分别发布：默认 `e2b` 将通过验收的办公版和浏览器版镜像推送到 GHCR 并按摘要注册 E2B 模板；选择 `aliyun` 仅推送 `ghcr.io/hooxing/hoox-office-browser-aliyun:<12位短SHA>` 并匿名回拉核对摘要，不改动 E2B 模板或其他镜像标签。相关 PR 和 `main` 推送只做构建与验收。

取得模板 ID 后，按[部署验收与回滚指南](../../deploy/sandbox/README.md#新模板的部署验收与回滚)验收，并在[后台沙箱服务](../reference/configuration.md#后台沙箱配置)应用分配。E2B 凭据配置见 [E2B 注册指南](../../deploy/sandbox/README.md#使用-github-actions-发布和注册)，阿里云模板创建见[阿里云镜像说明](../../deploy/sandbox/README.md#4-阿里云-agent-sandbox-极速版providersaliyun)。

### Demo 公网入口

官网主地址为 `https://hooxing.cv`，`www.hooxing.cv` 和 `hoox.hooxing.cv` 也提供官网。`https://app.hooxing.cv/` 直接提供用户端，例如 `/threads/<id>` 和 `/join`。`https://admin.hooxing.cv/` 直接提供后台，例如 `/agent-definitions` 和 `/runs`。两个应用子域名上的旧 `/app` 和 `/admin/` 链接通过 308 转到对应子域名的去前缀地址，保留查询参数。备用域名 `https://hoox.aisay.cc` 和默认自托管保留同站路径。各域名独立建立浏览器登录态。

主域名和四个子域名使用 `/etc/letsencrypt/live/hooxing.cv/` 的 `fullchain.pem` 和 `privkey.pem`。备用域名使用 `/etc/letsencrypt/live/hoox.aisay.cc/` 的同名文件。证书续期后重载 Nginx。已启用第三方登录时，在供应商侧登记各登录域名的 `/api/auth/callback/<provider>` 回调。

发布工作流设置 `HOOX_DEMO_DOMAIN=hooxing.cv`。在 `/opt/hoox-demo/shared` 的配置文件中设置以下字段。API 使用用户端 origin 生成邮件中的 `/join` 链接。后台使用同一 origin 判断邮件邀请是否就绪，缺省时报告邮件邀请未就绪，后台其它功能仍可使用。还没有账号的受邀人需要后台「身份与登录」已打开「开放注册」才能注册并接受邀请。

| 文件 | 变量 | 值 |
| --- | --- | --- |
| `api.env`、`admin-control.env` | `DEMO_PUBLIC_ORIGIN` | `https://app.hooxing.cv` |
| `api.env` | `BETTER_AUTH_TRUSTED_ORIGINS` | `https://hooxing.cv,https://www.hooxing.cv,https://hoox.hooxing.cv,https://app.hooxing.cv,https://admin.hooxing.cv,https://hoox.aisay.cc` |

使用本机 path-style MinIO 时，`S3_PUBLIC_ENDPOINT` 可以使用任一已列出的 Demo HTTPS origin，下载按访问域名签名。使用外部 S3 或 OSS 时，沿用对象存储提供的 `S3_ENDPOINT`、`S3_PUBLIC_ENDPOINT`、`S3_FORCE_PATH_STYLE` 和桶配置，外部下载地址按配置的对象存储域名签名。

切换前，将候选版本的 `deploy/demo/` 放入 `/opt/hoox-demo/releases/domain-preflight/`，将线上 `shared/*.env` 复制到受限的暂存目录，核对上表。使用发布账号运行以下预检。若暂存值有调整，预检通过后备份并更新对应 env 文件。发布工作流安装 Nginx 配置，应用根挂载无需新增环境变量或手工修改 Nginx。

```sh
RELEASE_ID=domain-preflight HOOX_DEMO_DOMAIN=hooxing.cv \
  bash /opt/hoox-demo/releases/domain-preflight/remote-deploy.sh \
  --preflight-only /opt/hoox-demo/shared-domain-staging
```

发布时会再次核对域名配置、证书链以及根挂载和原入口两套 Nginx 候选配置，失败即停止。首次切换会保留旧入口，待静态服务回环检查确认可提供根挂载页面后再启用永久跳转。切换后从服务器回环验证各域名入口、旧链接跳转、内部路由隔离和后台鉴权。页面链接配置见 [Web 构建与部署说明](../../runtime-ts/apps/web/README.md)。

## 秘密分片与共享密钥

`deploy/production.env.example` 是多服务字段合集，**不得整包注入所有容器**。各进程按最小权限拆分环境变量（完整变量说明见[配置参考](../reference/configuration.md)）：

| 服务 | 应获得 | 不应获得 |
| --- | --- | --- |
| API | Runtime PG、S3、身份/JWT 秘密、TLS、公开 origin | 模型密钥、Sandbox 执行密钥、Migrator、对象存储 root |
| Scheduler | PG（Runtime / Webhook Dispatcher / 轨迹目录）、共享加密根、轨迹清理 S3、Sandbox 生命周期、可选标题模型 | 主模型密钥、API JWT 私钥、Worker Coordinator 身份、Skill 发布凭据 |
| Agent Worker | Runtime / Coordinator PG、S3、共享加密根、Sandbox 执行、主模型（或后台托管）、可选 OTel Header | API 身份私钥、Admin 管理凭据 |
| Admin API | 独立管理身份、Admin Control PG、Skill Publisher PG、发布专用 `SKILL_PUBLISHER_S3_*`、只读轨迹 S3、共享加密根 | 普通 Runtime 全量秘密 |

关键跨进程一致密钥（必须稳定保存并安全备份，更换会导致已有密文或会话失效）：

- `MODEL_CREDENTIAL_ENCRYPTION_KEY`：Admin API、Worker、Scheduler 保持一致（保护模型、记忆与沙箱凭据）。
- `BETTER_AUTH_SECRET`：API 与 Admin API 保持一致（至少 32 字节）。
- `WEBHOOK_SECRET_ENCRYPTION_KEY`：Admin API 与 Scheduler 保持一致（至少 32 字节）。
- 轨迹存储 `S3_*`：API、Worker、Scheduler、Admin API 指向同一 bucket，分别使用按用途受限的凭据。Scheduler 通过专用只读目录连接枚举 Tenant ID，再逐租户经 Runtime RLS 执行轨迹与 Sandbox 清理、Thread Sandbox 生命周期与标题生成，不复用 Worker Coordinator 身份，也无需按租户单独部署。
- production 入口默认拒绝非空 `NODE_*`（仅允许 `NODE_ENV`、`NODE_VERSION` 与私有 CA `NODE_EXTRA_CA_CERTS`），同时拒绝环境代理与 OpenSSL 配置覆盖。

## 数据库 TLS 与评测角色升级

生产运维任务必须显式注入 `RUNTIME_ENV=production`，且命令**不会**隐式读取 `.env`。`DATABASE_BOOTSTRAP_URL` 与 `MIGRATION_DATABASE_URL` 必须仅携带 `?sslmode=verify-full`；私有 CA 通过 `NODE_EXTRA_CA_CERTS` 注入。

### 评测角色升级

从早期数据库升级（缺少派生 NOLOGIN 评测角色）时，按顺序执行：

1. 将受控 PostgreSQL 超级用户连接 `DATABASE_BOOTSTRAP_URL` 与 `DATABASE_RUNTIME_ROLE` 注入一次性运维任务（**不得**注入常驻服务或 Migrator）。
2. 执行 `corepack pnpm db:evaluation-role:bootstrap`（仅创建或校验从 `DATABASE_RUNTIME_ROLE` 派生的评测角色与 `INHERIT FALSE, SET TRUE, ADMIN FALSE` 成员关系，不修改应用密码，不跑迁移）。
3. 撤销超级用户凭据，再以受限 Migrator 连接（`MIGRATION_DATABASE_URL`）执行 `corepack pnpm db:migrate:up`。
4. 两条命令均可安全重试；失败时事务回滚且不输出凭据。不得用 `db:roles:bootstrap` 或 `db:setup` 代替该步骤（二者仅在显式 `RUNTIME_ENV=development` 下开放）。

## 对象存储与真实对话附件导入前提

- 启用真实对话附件导入前，须按实际 S3 IAM / OSS RAM 策略分别核验：Admin Control 轨迹身份只读轨迹前缀、Skill Publisher 仅访问发布前缀，API 仅对评测受保护副本前缀与租户 `staging/resource/deliver-eval-*` 具备所需条件创建、普通覆盖写围栏与删除权限。
- 上述前缀须支持同键条件创建与普通覆盖的原子顺序（写入零字节围栏后拒绝迟到的条件写入），不得开启保留旧字节的版本控制或由生命周期规则自动删除围栏。
- 兼容性验证命令：`corepack pnpm storage:conformance`（阿里云 `*.aliyuncs.com` 默认采用 `oss-forbid-overwrite`，其余默认 `If-None-Match: *`，可用 `S3_CONDITIONAL_WRITE` 覆盖）。

## 升级与回滚边界

- **先迁移再发布**：先执行向前兼容迁移，再灰度基于绿色 CI 提交构建的不可变镜像 digest；禁止在目标主机现场重建镜像。
- **前向修复优先**：应用涉及敏感列撤权或表结构变更的迁移后，**不得**自动回滚到旧镜像，也不要在生产直接执行破坏性 `db:migrate:down` 或修改 `runtime_schema_migrations`；应保留数据库并发布修复版本。
- **Demo Worker 交接**：重建 PostgreSQL 和 MinIO 前，先向旧 Worker 发送停止信号，最多等待 20 秒。Worker 停止领取，尝试中断在途执行并释放租约。交接未提交时，新 Worker 等待租约到期后接手。
- **用户端功能开关升级**：升级涉及用户端功能策略时，先阻断后台设置写入，确认旧 API、Scheduler、Worker 已停止接收/领取任务且在途执行已排空或移交新版恢复后，再放行写口；确保 API 与后台的 `API_PUBLIC_ORIGIN`（Demo 为 `DEMO_PUBLIC_ORIGIN`）指向同一可信 HTTPS origin。
- **评测应用回滚**：回滚前先停止新批次并排空在途调用；若已有模型评审配置或评分事实，保留新数据库 Schema，勿删除事实或关闭 RLS。

## 正式生产发布前检查清单

1. 建立 API、Scheduler、Worker 与 Admin API 的生产镜像构建流程，从受保护分支绿色 CI 构建一次并记录不可变 digest。
2. 在 Linux 预生产环境用最小权限数据库角色连接真实 PostgreSQL 17、S3/OSS、Sandbox 与模型。
3. 验证各进程启动、`/live`、`/ready`、排空与优雅关闭。
4. 验证身份、Membership、Tenant RLS、Artifact 预览下载与独立对象 origin 越权矩阵。
5. 验证 CDN / S3 的 CORS、CSP、`nosniff`、缓存与响应头；确认 `/internal/` 与 `/api/internal/` 从公网不可达。
6. 完成数据库与加密根密钥备份恢复演练，确认迁移兼容与回滚边界。
7. 设定容量、错误率、队列、租约、轨迹写入/清理失败日志与外部依赖观察阈值。
8. 演练灰度、停止扩容、应用回滚及必要时的只读/停服应急流程（发布证据严禁含连接串、令牌、私钥与用户正文）。
