# 快速上手与开发指南

[English: from quick start to a published agent](getting-started.en.md)

本页涵盖两种本地启动方式：**一键 Quickstart**（推荐首次体验）与**手动本地开发**（适合修改源码或连接外部 PostgreSQL），以及常用开发与验证命令。架构约束见[架构概览](architecture/overview.md)，环境变量详解见[配置参考](reference/configuration.md)。

## 前置环境

- macOS、Linux 或 Windows
- Node.js `24.18.0`（与 `.node-version`、`.nvmrc`、`package.json#engines.node` 严格一致）
- Corepack 与 pnpm `10.15.1`
- Docker Compose v2（Quickstart 或本地 PostgreSQL 17 / MinIO）
- 执行对话需要模型 API Key 和 Sandbox（[E2B](https://e2b.dev/)、CubeSandbox、腾讯云 AGS 或阿里云 Agent Sandbox）；服务启动后在后台配置。

## 方式一：一键 Quickstart（推荐）

首次构建与镜像拉取通常需要 **10–30 分钟**（已有缓存约 5–15 分钟）。

```sh
git clone https://github.com/hooxing/hoox.git && cd hoox
corepack enable
corepack pnpm install --frozen-lockfile
corepack pnpm quickstart
```

1. 打开 `http://127.0.0.1:4174/admin/` 创建本地管理员（回环访问无需安装令牌）。按引导在「模型」保存供应商、模型与 API Key，再点「沙箱」[配置沙箱并应用分配](reference/configuration.md#后台沙箱配置)。
2. 打开 `http://127.0.0.1:4173/app` 对话。新实例已内置一个发布好的默认助手。
3. 想换成自己的 Agent：在「Agent → 新建 Agent → 导入 YAML」导入 `examples/agents/general-work-assistant.yaml`，创建新草稿，不修改已有 Agent。打开详情，在「配置」检查草稿，可在「验证」试跑或评测；然后在「发布与交付」发布版本，点击「设为用户端 Agent」并确认。
4. 如需清理本次启动的容器与数据卷，执行 `corepack pnpm quickstart:clean`，核对清单后输入 `yes` 确认（**会永久删除本次 PostgreSQL / MinIO 数据**；不含本次所有权标记的资源会保留）。`.env` 需自行备份或删除。

### Quickstart 隔离与常见问题

- **隔离机制**：首次运行会生成随机本地凭据写入权限受限的 `.env`，Compose project 名由仓库绝对路径固定，容器与卷带本次随机所有权标记；数据库与对象存储只绑定回环地址。
- **端口冲突 / 同名资源**：启动器直接停止并提示，**不会**杀进程、接管或清理既有资源。请只停止确认属于自己的占用服务。
- **Docker 未就绪**：启动 Docker Desktop / Engine，确认 `docker compose version` 可用后重试。
- **迁移失败**：查看终端错误并确认数据库配置，按下方 [PostgreSQL bootstrap 与迁移](#postgresql-bootstrap-与迁移)显式选择开发模式后重试。不得修改已执行迁移或手工改 checksum。
- **任务仍在排队**：后台可在缺少模型或 Sandbox 时使用，Worker 等两项配置都可用后开始领取任务。

## 方式二：手动本地开发

### 1. 安装依赖并创建 `.env`

```sh
corepack enable
corepack pnpm install --frozen-lockfile
cp .env.example .env   # Windows PowerShell: Copy-Item .env.example .env
```

编辑 `.env`（已被 Git 忽略，**不得提交或粘贴到公开 Issue**），把所有 `replace-` 开头的值换掉（`QUICKSTART_*` 两行只供 Quickstart 使用，可保留）：

- 数据库：每个 `*_URL` 里的密码按角色各设一个；`database_admin` 的密码与 `POSTGRES_BOOTSTRAP_PASSWORD` 一致。
- 密钥：`*_SECRET`、`*_KEY` 各用一段不同的随机值（至少 32 字节，可用 `openssl rand -base64 32`）。`THREAD_CURSOR_SIGNING_KEYS` 写成 `development-current:<随机值>`。
- 对象存储：Runtime 与 Skill 发布各用一套访问凭据。

`RESOURCEFS_PROXY_ENABLED` 默认关闭；只有需要让 Cubelet 访问资源文件时才开启并填齐监听地址与证书路径。模型、沙箱、记忆和标题策略可在启动后的后台配置，无需在 `.env` 预填供应商密钥。

### 2. 启动本地 PostgreSQL 与对象存储

```sh
# 同时启动本地 PostgreSQL 17 与 MinIO（端口仅绑定 127.0.0.1）
docker compose --profile local-postgres -f docker-compose.dev.yml --env-file .env up -d
docker compose --profile local-postgres -f docker-compose.dev.yml --env-file .env ps
```

- 启用 `local-postgres` profile 前，必须在 `.env` 设置非空 `POSTGRES_BOOTSTRAP_PASSWORD`（与 `DATABASE_BOOTSTRAP_URL` 密码一致）。
- 使用外部专用 PostgreSQL 时，省略 `--profile local-postgres`（仅启动 MinIO），并在 `.env` 填入外部连接。
- 默认 MinIO 入口：S3 API `http://127.0.0.1:19000`、Console `http://127.0.0.1:19001`。
- `minio-init` 创建 bucket，并按 `.env` 中的两套 S3 访问凭据建立 MinIO 用户；两个身份不能复用同一套凭据。
- 停止本地容器：`docker compose -f docker-compose.dev.yml --env-file .env down`（除非明确删除开发数据，不要加 `-v`）。

**没有 Docker 时**：自行安装 PostgreSQL 17，创建超级用户 `database_admin` 和数据库 `agent_runtime_dev`。MinIO 官方二进制与镜像已停止发布，对象存储可用 [SeaweedFS](https://github.com/seaweedfs/seaweedfs/releases)（CI 使用 4.53）或任意 S3 兼容服务。SeaweedFS 用 `-s3.config` 指向下面的文件即可建立两套身份（密钥换成 `.env` 中的值）：

```json
{"identities":[
  {"name":"runtime","credentials":[{"accessKey":"replace-runtime-key","secretKey":"replace-runtime-secret"}],"actions":["Admin","Read","List","Tagging","Write"]},
  {"name":"skill","credentials":[{"accessKey":"replace-skill-key","secretKey":"replace-skill-secret"}],"actions":["Admin","Read","List","Tagging","Write"]}
]}
```

```sh
weed server -ip.bind=127.0.0.1 -dir=<数据目录> -s3 -s3.port=19000 -s3.config=<上面的文件>
echo "s3.bucket.create -name agent-runtime-dev" | weed shell
```

### PostgreSQL bootstrap 与迁移

业务迁移不创建集群级登录角色。应用使用互不相同且无角色成员关系的 8 个登录角色（Migrator、Runtime、Skill Publisher、Admin Control、Worker Coordinator、Team Coordinator、Webhook Dispatcher、轨迹目录）；只允许需要的角色连接该库，业务 Schema 仅让 Migrator 成为 owner。

首次准备专用数据库（包括手动启动的 Compose PostgreSQL）时按顺序执行，SQL 由 Database Admin 在 `agent_runtime_dev` 上运行。角色名与 Schema 名以 `.env` 为准：

```sh
export RUNTIME_ENV=development    # Windows PowerShell: $env:RUNTIME_ENV = "development"
psql "<DATABASE_BOOTSTRAP_URL>" -c "REVOKE CONNECT, CREATE, TEMPORARY ON DATABASE agent_runtime_dev FROM PUBLIC; REVOKE ALL ON SCHEMA public FROM PUBLIC;"
corepack pnpm db:roles:bootstrap
psql "<DATABASE_BOOTSTRAP_URL>" -c "CREATE SCHEMA agent_runtime AUTHORIZATION agent_runtime_migrator_local;"
corepack pnpm db:migrate:up
```

没有本机 `psql` 时，Compose PostgreSQL 可用 `docker compose -f docker-compose.dev.yml --env-file .env exec -T postgres psql -U database_admin -d agent_runtime_dev -c "<SQL>"`。

Schema 建好后，升级代码只需执行 `corepack pnpm db:setup`（角色补齐加迁移）。跳过建 Schema 直接运行它，迁移会以「执行向前迁移失败」结束。

- 开发模式下，数据库 CLI 用仓库根 `.env` 填充未注入的配置，不覆盖已有进程环境变量；执行前确认终端无指向其他库的残留变量。
- `db:roles:bootstrap` 补齐缺失的应用登录角色和派生的 NOLOGIN 评测角色，可重复执行，不修改已有角色密码、属性或成员授权选项。
- 同一 PostgreSQL 集群的开发、预览与生产库应使用不同角色集合；若角色被同集群其他库依赖，补齐事务会失败回滚。
- **新增与重编号迁移**：使用 `corepack pnpm migration:new <名称>` 创建成对 up/down 文件（名称仅允许小写字母、数字和下划线）。并行分支合并前，先同步 `origin/main`，再执行 `corepack pnpm migration:renumber` 将分支新增且**尚未执行**的迁移顺延到基准之后并更新引用。已合并或已执行的迁移禁止修改或重编号。
- **迁移基线重置**：若 `pnpm db:setup` 报告旧压缩前迁移 checksum 不一致，须停止全部本地服务后由 Database Admin `DROP SCHEMA <schema> CASCADE` 并以 Migrator 重建 Schema，再重跑 `pnpm db:setup`；禁止手工改写 `runtime_schema_migrations`。

需要隔离测试身份时，才启用 `DEV_AUTH_ENABLED=true` 并运行 `corepack pnpm dev:identity:provision`（幂等；已存在数据不匹配时失败关闭）。默认关闭固定开发身份。

### 3. Worker 预检与启动服务

```sh
corepack pnpm dev:worker:check   # 探测 PG、S3 与已配置的 Sandbox/模型（会真实调用），不领取 Run
corepack pnpm dev:up             # 启动 API、Worker、Scheduler、Web、统一 Admin API 与 Admin Web
```

- `dev:up` 支持 `--core-only`（省略管理面）、`--skip-build`（复用已有 `dist`）和 `--no-browser`（不自动打开浏览器），例如 `corepack pnpm dev:up --skip-build --no-browser`。Windows PowerShell 可用 `./scripts/start-development.ps1` 的 `-CoreOnly`、`-SkipBuild`、`-NoBrowser` 参数。
- 启动器只复用健康服务并启动缺失进程，不修改数据库或外部依赖；日志保存在 `.tmp/development-runtime/`（已被 Git 忽略）。
- **Scheduler 是完整拓扑的必需进程**（负责 Sandbox 清理、生命周期、定时任务与标题生成）。
- 首次启动后访问 `http://127.0.0.1:4173/admin/` 创建管理员并配置模型与沙箱；非直接回环或生产安装必须提供至少 32 字节的 `INSTALLATION_SETUP_TOKEN`。

| 服务 | 默认本地地址 | 单独启动命令 |
| --- | --- | --- |
| 用户工作台（Web） | `http://127.0.0.1:4173/app` | `corepack pnpm dev:web` |
| API（live / ready） | `http://127.0.0.1:3001/live` · `/ready` | `corepack pnpm dev:api` |
| Admin Web | `http://127.0.0.1:4173/admin/`（独立 `4174`） | `corepack pnpm dev:admin:web` |
| 统一 Admin API | `http://127.0.0.1:3003/live` · `/ready` | `corepack pnpm dev:admin-control:api` |
| Agent Worker | 无公开端口 | `corepack pnpm dev:worker` |
| Scheduler | 无公开端口 | `corepack pnpm dev:scheduler` |
| Trajectory Viewer | `http://127.0.0.1:4188` | `corepack pnpm dev:trajectory` |

用户 Web 的 Vite 代理默认转发到 `http://127.0.0.1:3001`；修改 API 地址时设置 `VITE_WEB_API_TARGET`。

### 手动开发排查

- **预检失败**：终端给出缺失的配置键或失败的依赖类别。经 `dev:up` 启动时还会附带脱敏后的原因；单独运行时加 `HOOX_QUICKSTART_DIAGNOSTICS=true`。
- **API 未就绪**：查看 `.tmp/development-runtime/api.log`，其中的「启动诊断（脱敏）」给出原因。
- **API `/live` 正常但 `/ready` 失败**：`/ready` 探测数据库角色与外部依赖，查看对应进程日志（勿打印连接串或密钥）。
- **Web 可打开但 Run 不执行**：确认 Worker 与 Scheduler 均已运行、`dev:worker:check` 通过，且后台已保存启用模型（或配置完整的部署回退模型）。
- **Sandbox 无法访问 `/resources`**：确认 Worker 可通过供应商文件 API 写入模板，且模板具备标准文件工具及 root / 无交互 sudo 权限。

## 常用命令

本地容量或延迟测量使用独立的 [Hoox Benchmark](../benchmark/README.md)。

所有命令在仓库根目录执行；完整脚本定义见根 [`package.json`](../package.json)。

| 命令 | 用途 |
| --- | --- |
| `corepack pnpm install --frozen-lockfile` | 按锁文件安装精确依赖 |
| `corepack pnpm build` | 按 Workspace 拓扑构建全部包 |
| `corepack pnpm format` / `format:check` | Biome 格式化 / 格式检查 |
| `corepack pnpm lint` | Biome lint 检查 |
| `corepack pnpm typecheck` | 构建并执行全库类型检查 |
| `corepack pnpm test` | 构建并运行普通单元测试（不访问网络） |
| `corepack pnpm check` | 完整本地门禁（工具链、依赖、零引用导出、模型目录、OpenAPI、格式、lint、构建、类型、单测、集成清单、开发/生产配置） |
| `corepack pnpm check:clean-workspace` | 清除全部 `dist` 后执行 `pnpm check`（与 CI `engineering-checks` 一致） |
| `corepack pnpm config:check` / `config:check:production` | 校验 `.env.example` 与 `deploy/production.env.example` 契约 |
| `corepack pnpm api:openapi:generate` / `api:openapi:check` | 生成 / 校验 `docs/reference/openapi/public-v1.json` |
| `corepack pnpm admin:pi-catalog:generate` / `check` | 生成 / 校验后台公开模型目录快照 |
| `corepack pnpm toolchain:check` / `deps:check` / `unused-exports:check` | 分别校验工具链版本、Workspace 依赖方向、生产源码零引用导出 |
| `corepack pnpm security:audit:production` | 审计生产依赖漏洞（访问 npm registry） |
| `corepack pnpm db:setup` / `db:roles:bootstrap` / `db:migrate:up` | 开发环境角色补齐与向上迁移（需显式 `RUNTIME_ENV=development`） |
| `corepack pnpm db:migrate:down` | 破坏性回退迁移（仅限受控开发/测试环境） |
| `corepack pnpm migration:new <名称>` / `migration:renumber` | 新建迁移 / 顺延分支未执行迁移 |
| `corepack pnpm test:web:file-preview` / `test:admin-web:browser` | Playwright 浏览器测试（需先 `pnpm exec playwright install chromium`） |
| `corepack pnpm test:process-runtime` | 四个后端进程生命周期与入口测试 |
| `corepack pnpm check:integration-suites` | 校验 `tests/integration/suites.json` 集成用例清单 |
| `corepack pnpm skill:publish:office` | 将仓库内置的文档 Skills（`docx`/`pptx`/`xlsx`/`pdf`）幂等发布到 Skill Center；沙箱双版镜像与加包说明见 [`deploy/sandbox/README.md`](../deploy/sandbox/README.md) |

### 显式外部服务测试

以下测试会连接真实外部服务或创建云端资源，默认不随 `pnpm test` 执行，使用后自动清理（只能指向专用测试库/账号）：

- **PostgreSQL M4 黑盒**：`RUN_PG_RUN_WORKER_INTEGRATION=true corepack pnpm test:integration:m4`
- **MinIO 集成**：`RUN_MINIO_INTEGRATION=true node --env-file-if-exists=.env node_modules/vitest/vitest.mjs run runtime-ts/packages/persistence/src/s3-minio.integration.test.ts`
- **对象存储兼容性**：`corepack pnpm storage:conformance`
- **E2B 冒烟 / 纵向链路**：配置 `E2B_API_KEY`、`E2B_DOMAIN`、`E2B_TEMPLATE_ID` 后运行 `corepack pnpm test:e2b:real` 或 `corepack pnpm test:pi-e2b:real`
- **CubeSandbox 冒烟 / 纵向链路**：配置 `CUBESANDBOX_*` 后以 `REAL_CUBE_SMOKE=1 corepack pnpm test:cube:real` 或 `REAL_PI_CUBE_SMOKE=1 corepack pnpm test:pi-cube:real` 运行
- **腾讯云 AGS 冒烟**：配置 `TENCENT_AGS_API_KEY`、`TENCENT_AGS_DOMAIN`、`TENCENT_AGS_TEMPLATE_ID` 后运行 `corepack pnpm test:tencent-ags:real`
- **阿里云 Agent Sandbox 冒烟**：配置 `ALIYUN_SANDBOX_API_KEY`、`ALIYUN_SANDBOX_REGION`、`ALIYUN_SANDBOX_TEMPLATE_ID` 后运行 `corepack pnpm test:aliyun:real`
- **沙箱浏览器端到端冒烟**：配置对应供应商的 `*_BROWSER_TEMPLATE_ID`（基于 `hoox-office-browser` 且内存 ≥ 2 GiB）后运行 `corepack pnpm test:browser:real -- --e2b`、`corepack pnpm test:browser:real -- --tencent-ags`、`corepack pnpm test:browser:real -- --aliyun` 或 `REAL_PI_BROWSER_SMOKE=1 corepack pnpm test:browser:real`
