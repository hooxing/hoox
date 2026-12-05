# 命令参考

所有命令默认在仓库根目录执行。使用 `corepack pnpm` 可以确保采用 `package.json` 固定的 pnpm 版本。

## 安装与构建

| 命令 | 用途 |
| --- | --- |
| `corepack pnpm install --frozen-lockfile` | 按锁文件安装依赖，不允许隐式更新 |
| `corepack pnpm build` | 按 Workspace 拓扑构建所有支持构建的包 |
| `corepack pnpm clean` | 清理 TypeScript 构建状态 |
| `corepack pnpm format` | 使用 Biome 写入格式修复 |
| `corepack pnpm format:check` | 只检查格式 |
| `corepack pnpm lint` | 执行 Biome lint |
| `corepack pnpm typecheck` | 构建并执行根与各包类型检查 |
| `corepack pnpm toolchain:check` | 校验 Node.js、pnpm、PostgreSQL 镜像在全部 GitHub Actions 工作流、Compose 配置、脚本与 Dockerfile 中的版本契约 |
| `corepack pnpm deps:check` | 校验 Workspace 依赖声明完整且符合[依赖规则](../architecture/repository-map.md#依赖规则) |
| `corepack pnpm unused-exports:check` | 校验生产源码导出有真实导入引用（领域与协议包、持久层公开入口另须可由生产代码到达），白名单项须有理由 |

## 测试与工程 Gate

| 命令 | 访问外部服务 | 适用场景 |
| --- | --- | --- |
| `corepack pnpm test` | 否 | 构建并运行普通 Vitest 测试 |
| `corepack pnpm test:web:file-preview` | 本地 Vite 与 Chromium | 真实浏览器验证文件预览、选区和大小屏；首次运行前执行 `pnpm exec playwright install chromium --only-shell` |
| `corepack pnpm check` | 仅在有 Docker 时解析 Compose 配置（本地缺 Docker 时提示跳过，CI 必选） | 单次拓扑构建后复用产物执行工具链、依赖、导出、生成产物（模型目录与 OpenAPI）、格式、lint、补充类型检查、测试、集成套件清单及开发／生产配置检查 |
| `corepack pnpm check:clean-workspace` | 仅在有 Docker 时解析 Compose 配置（本地缺 Docker 时提示跳过，CI 必选） | 删除全部 Workspace `dist` 后执行单次构建的完整工程 Gate（CI `engineering-checks` 复用同一入口） |
| `corepack pnpm test:process-runtime` | 否 | API、Worker、Scheduler、统一 Admin API 的进程生命周期 |

日常小改动执行受影响包测试、`format:check`、`lint` 和类型检查即可；跨 Workspace 依赖、构建、发布或无法确定影响范围时执行完整 Gate。

## 配置

| 命令 | 用途 |
| --- | --- |
| `corepack pnpm config:check` | 校验 `.env.example` 与 development Compose 契约（本地缺少 Docker 或 Compose v2 时明确提示跳过 Compose 展开；CI 环境中必选） |
| `corepack pnpm config:check:production` | 校验 production 环境变量示例与契约 |
| `corepack pnpm security:audit:production` | 审计生产依赖漏洞（访问 npm registry） |

校验器只允许输出变量名和稳定错误分类，不能输出真实值。

## 数据库

| 命令 | 用途 |
| --- | --- |
| `corepack pnpm migration:new <名称>` | 取本地 `origin/main` 与工作区的最大迁移号加一，创建只含注释的 up/down 文件；名称只允许小写字母、数字和下划线 |
| `corepack pnpm migration:renumber [基准引用] [--dry-run]` | 将分支新增迁移顺延到基准之后并更新主干引用；默认基准为本地 `origin/main`，`--dry-run` 只列出变更，不写入工作区或 Git 索引 |
| `corepack pnpm db:migrate:up` | 执行向前迁移 |
| `corepack pnpm db:migrate:down` | 显式允许破坏性回退；只用于受控环境 |
| `corepack pnpm dev:identity:provision` | 幂等初始化两个 development 身份及个人 Tenant |

重编号会暂存已跟踪迁移的改名；引用更新保留在工作区。运行后请检查并暂存所需变更。迁移文件的修改限制见[持久化与数据库](../architecture/persistence-and-database.md#routine-与迁移)。

数据库角色 bootstrap 见[开发指南](../development.md)。不要对共享或生产数据库执行 development 黑盒和破坏性 down。

## 启动 Development

| 命令 | 进程 |
| --- | --- |
| `corepack pnpm dev:up` | 预检并启动 API、Worker、Scheduler、Web 和默认 Admin 服务；支持 `-- --skip-build`、`-- --core-only`、`-- --no-browser` |
| `corepack pnpm dev:api` | API，默认 `127.0.0.1:3001` |
| `corepack pnpm dev:worker:check` | 只读探测 PostgreSQL、S3、Sandbox 和模型后退出 |
| `corepack pnpm dev:worker` | Agent Worker |
| `corepack pnpm dev:scheduler` | Scheduler |
| `corepack pnpm dev:web` | 用户 Web，`127.0.0.1:4173` |
| `corepack pnpm dev:admin-control:api` | 统一 Admin API，默认 `127.0.0.1:3003` |
| `corepack pnpm dev:admin:web` | Admin Web，`127.0.0.1:4174` |
| `corepack pnpm dev:trajectory` | 内部轨迹查看器 |

跨平台一键启动推荐使用 `corepack pnpm dev:up`。Windows 兼容入口为 `./scripts/start-development.ps1`。

默认拓扑已包含统一 Admin API 和 Admin Web。跨平台选项及对应的 PowerShell 参数：

- `-- --core-only`（`-CoreOnly`）：省略管理服务。
- `-- --skip-build`（`-SkipBuild`）：跳过工作区构建，只适用于已有最新 `dist`。
- `-- --no-browser`（`-NoBrowser`）：服务就绪后不打开浏览器。

启动器不会启动或修改 PostgreSQL、MinIO、CubeSandbox、模型服务和代理，只会复用已有服务并启动缺失的应用进程。

## 真实集成与冒烟

这些命令可能创建外部资源。CubeSandbox、Pi+Cube 和 PostgreSQL 黑盒要求显式开关；E2B 冒烟以显式配置真实 E2B 凭据作为启用条件。

### CubeSandbox 生命周期

```powershell
$env:REAL_CUBE_SMOKE = "1"
corepack pnpm test:cube:real
Remove-Item Env:REAL_CUBE_SMOKE
```

CubeSandbox 冒烟（含下方 Pi+Cube 纵向链路与 Scheduler `smoke:cleanup:real`）只读取 `CUBESANDBOX_API_URL`、`CUBESANDBOX_TEMPLATE_ID`，以及可选的 `CUBESANDBOX_API_KEY`、`CUBESANDBOX_PROXY_NODE_IP`、`CUBESANDBOX_PROXY_PORT`、`CUBESANDBOX_PROXY_SCHEME`；未设置 Proxy 节点时从 API URL 推导。

### E2B 生命周期

```powershell
corepack pnpm test:e2b:real
```

该命令直接读取 `.env` 或进程环境中的 `E2B_API_KEY`、`E2B_DOMAIN` 和 `E2B_TEMPLATE_ID`，会创建真实 Sandbox 并在 `finally` 中清理。不要在命令参数或日志中输出凭据。

### Pi 与 CubeSandbox 纵向链路

```powershell
$env:REAL_PI_CUBE_SMOKE = "1"
corepack pnpm test:pi-cube:real
Remove-Item Env:REAL_PI_CUBE_SMOKE
```

该 Gate 使用真实 Sandbox，但模型侧使用 Faux Provider，不需要外部模型凭据。

### Pi 与 E2B 纵向链路

```powershell
corepack pnpm test:pi-e2b:real
```

该命令构建受影响工作区并读取 `.env` 或进程环境中的 E2B 配置。独立夹具按 Worker 的 E2B 基线建立普通用户拥有的 `/workspace`，再与 Pi+Cube 共用纵向断言，验证两次真实工具执行、逐调用授权、回执返回模型、文件结果和 `agent.settled`，最后销毁 Sandbox。模型侧使用 Faux Provider，不需要外部模型凭据；该 Gate 不经过 PostgreSQL 调度、S3 或本机 Docker。

### PostgreSQL M4 黑盒

```powershell
$env:RUN_PG_RUN_WORKER_INTEGRATION = "true"
corepack pnpm test:integration:m4
Remove-Item Env:RUN_PG_RUN_WORKER_INTEGRATION
```

该命令会使用管理连接创建、迁移和清理隔离角色与 Schema，只能指向专用测试数据库。

### PostgreSQL 集成套件清单

`tests/integration/suites.json` 是 CI 选用 PostgreSQL 集成用例的唯一清单。每个 `*.integration.test.ts` 必须归属一个套件，或登记为延期并写明原因；新增未归属的文件时 `corepack pnpm check:integration-suites` 失败。按标题选择的文件，`check` 会用 `vitest list` 收集文件中的全部用例（不连接数据库），文件中出现清单之外的用例即失败。Job 名以 `nightly-` 开头的套件由定时工作流执行（`.github/workflows/nightly-integration.yml`），不进入 PR 门禁。执行单个套件时，脚本会按 JSON 报告核对每个声明的文件或标题确实执行且通过，零执行、静默跳过或改名都会失败：

```powershell
node scripts/integration-suites.mjs check
node scripts/integration-suites.mjs run postgres-installation
```

安装套件需要先运行 `corepack pnpm --filter @hoox/domain build` 构建迁移依赖，再由 `corepack pnpm --filter @hoox/persistence prepare:ci:setup` 创建 `hoox_setup_ci` 空库（需 `SETUP_CI_ALLOW_EPHEMERAL_DATABASE_PREPARE=true` 与 `SETUP_CI_DATABASE_PASSWORD`，且只能指向一次性测试库）；其余套件的环境变量与 CI 的 `m4-development-blackbox` 与 `postgres-integration` 任务一致。

### MinIO 集成

```powershell
$env:RUN_MINIO_INTEGRATION = "true"
node --env-file-if-exists=.env node_modules/vitest/vitest.mjs run runtime-ts/packages/persistence/src/s3-minio.integration.test.ts
Remove-Item Env:RUN_MINIO_INTEGRATION
```

## Skill 开发

| 命令 | 用途 |
| --- | --- |
| `corepack pnpm dev:skill:publish:csv-pdf` | 发布仓库维护的 CSV-to-PDF Skill |

## 腾讯云 AGS 真实冒烟

`pnpm test:tencent-ags:real` 从 `.env` 或进程环境读取 `TENCENT_AGS_API_KEY`、`TENCENT_AGS_DOMAIN` 和 `TENCENT_AGS_TEMPLATE_ID`，创建真实沙箱并在 finally 中清理。命令验证命令与 Python、JavaScript 执行、文件读写、状态查询、暂停与恢复、恢复后的文件保留，以及销毁后实例不存在；不打印凭据。该冒烟不代替[完整 Provider 验收](../architecture/sandbox-providers.md#接入与验收)。
