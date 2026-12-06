## 第六轮完成：集中架构治理结束（2026-12-05）

- 第六轮依据 `arch-rescan-6.md` 的四个批次全部落地：批次一错误边界与重试语义；批次二 D-1 遗留空转路径与非公开入口死模块清理；批次三零引用导出门禁私有根修复与残余死依赖清理；批次四按主人决定处理 D-6.1、D-6.2、D-6.3 并收尾。
- D-6.1（删除）：删除 `PgResourcePromotionRepository`、其 5 项公开导出及只测它的集成用例，保留 `PgResourceCatalog` 及其测试；门禁白名单对应条目移除，`persistence/README.md` 同步。删前 `git grep` 确认生产零引用。
- D-6.2（追加迁移删表并收回权限）：新增迁移 `0083_drop_orphan_resource_and_delivery_tables` 删除 `artifact_deliverable_commands`、`workspace_artifact_publication_intents`、`resource_promotion_authorizations`、`resource_promotion_idempotency`。依赖核对：除授权表与幂等表之间的外键外，0001 基线与之后的迁移均无视图、函数、触发器或其他外键引用这四张表；`DROP` 不使用 `CASCADE`，未知依赖会使迁移失败回滚。已执行的迁移未改动；`role-bootstrap.ts` 对这四张表改为“表存在时才登记与授权”（同 0079 做法：当前 Schema 删除后不再授权，历史 Schema 在表存在时收敛迁移期 ACL），外部工具 ACL 的表键一致性测试因此保持不变。删表迁移应用时收敛 ACL，重复部署只校验（`aclConvergingMigrations`）。集成测试新增“删除孤立资源与交付表”与“回退重建空结构并可再次升级”两个用例，并登记到 `postgres-migration-integrity` 套件；`postgres-resource` 的资源种子改为直接写入 searchable Resource 的同形行，不再经过提升仓储。
- D-6.3（维持现状并关闭）：`LIMIT_EXCEEDED` 409/400、正文过大 413/400、评测路由独立错误信封（历史 P2）三项由主人决定维持现状，已在 [任务池](TASKS.md) 记为“已关闭”，以后不再重提。
- 结论：集中架构治理结束，不再开第七轮大规模扫描。后续架构约束由 `pnpm check` 常态化门禁维护（含 `unused-exports:check`、`deps:check`、`toolchain:check`、`idempotency-key:check`、`api:openapi:check`、`config:check`、`check:integration-suites`）；新问题按任务池的五问格式单条立项，不再以轮次集中扫描。

## 第六轮批次三：零引用导出门禁私有根修复与残余死依赖清理（2026-12-05）

- 以 `origin/main@e89a3eab`（PR #250 合并后）为基线，依据第六轮收敛扫描报告第五节第 3 项执行。
- 门禁私有根修复与规则二扩展（`scripts/validate-unused-exports.mjs`）：
  - 不再将非导出顶层声明无条件加入 `roots`，仅以非测试文件的模块顶层非声明语句（`*`）作为生产根；私有函数与内部声明必须由活跃根或可达导出沿引用图触达才算活跃，彻底消除死导出类借私有辅助函数反向保活公开导出的盲区。
  - 将规则二（只被测试或不可达生产代码引用即失败）从 `domain`/`protocol` 扩至全部 `runtime-ts/packages/` 非公开定义与全部 `@hoox/*` 公开入口，继续排除仅经 `/testing` 与 `/smoke-env` 子入口导出的定义，应用内未经公开入口暴露的导出维持规则一。
  - 删除脚本中已无调用方的 `pendingOwnerDecisionReason` 与 `pendingEntry` 辅助；同步更新[仓库地图](repository-map.md#依赖规则)中的门禁现状说明。
- 门禁暴露项处置：
  - 第六轮批次四已按 D-6.1 删除下列条目（历史记录）：`PgResourcePromotionRepository`、`ResourcePromotionCommitPort`、`ResourcePromotionCommitResult`（`packages/persistence/src/pg-resource-library.ts`）、`AuthorizedAgentResourceContext`、`PromotionCapabilityVerifier`（`packages/resource/src/contracts.ts`）、`normalizeWorkspaceRelativePath`（`packages/resource/src/path.ts`）。
  - 包内明确测试接缝（写明理由入白名单 4 项）：`PgRunExecutionSetup` 与 `InitializeRunExecutionInput`（`packages/persistence/src/pg-run-worker-state.ts`）、`bootstrapRuntimeAccess`（`packages/persistence/src/role-bootstrap.ts`）、`bindTestingPiModelContextCapability`（`packages/pi-adapter/src/pi-session.ts`）。
  - 确定无争议的残余死封装（直接删除）：`runtime-ts/packages/sandbox/src/env-text.ts` 的 `normalizedOptionalText` 自第五轮 `e2bConfigFromEnv` 迁入 `smoke-env.ts` 后仅剩 `smoke-env.ts` 单一调用方（零生产路径），已内联为 `smoke-env.ts` 私有函数并删除 `env-text.ts`。
- 反例与契约测试（`tests/unused-exports.test.ts`）：新增“死导出类的私有辅助函数不能保活公开导出（即使同文件另有活跃导出）”、“应用内死导出类的私有辅助函数也不能保活共享包的公开导出”与“未经公开入口的包内内部导出只被测试引用时失败”用例，同步既有断言以区分共享包规则二与应用内部规则一。
- 死依赖清理与台账整理：从 `runtime-ts/apps/api/package.json` 移除未使用的 `@hoox/tool-router` 与 `jose`，从 `runtime-ts/packages/chat-ui/package.json` 移除未使用的 `@hoox/ui-theme`，同步更新 `pnpm-lock.yaml`；清理 `docs/architecture/TASKS.md` 中重复的 `H4 · 待开工` 与已完成的 `R5-待决`，登记 `R6-门禁与清理` 与 `D-6.1` 待决项。
## 第六轮批次二：清理 D-1 遗留空转路径与非公开入口死模块（2026-12-05）

- 以 `origin/main@e89a3eab`（PR #250 合并后）为基线，依据第六轮扫描报告第 3.2 节第 1、3 点与第五节第 2 项执行。删除前逐项 `git grep` 核实：除被删除文件与其测试外，生产源码零引用。
- 删除 `settleWorkspaceArtifactIntents` 及其在 Run 提交事务中的调用。该函数每次提交查询 `workspace_artifact_publication_intents`，唯一写入方已于 PR #250 删除，表恒为空。它也是 `readCloudDriveGate` 在提交路径上的唯一调用，因此提交事务不再获取云盘功能共享锁。未改迁移、表结构与角色授权。
- 删除 `apps/scheduler/src/run-dispatch.ts`（`RunDispatchScheduler`）及单测；生产 Worker 直接消费 `PgRunDispatchOutbox`。集成测试的派发改用同一 Outbox 的领取与确认协议，执行结果到确认结果的映射与原调度器一致。
- 删除 `FailClosedWorkspaceRevisionVerifier` 及其 4 项单测，以及 `playground-mocks.ts`（`playgroundMockFor`）与单测。
- 删除 `CubeSandboxCleanupResolver` 与 `CubeThreadSandboxLifecycleResolver`。Cleanup 真实冒烟脚本改用 `SandboxCleanupRouterResolver`，装配方式为 `SandboxProviderRegistry`；线程 Sandbox 生命周期单测改用 `ThreadSandboxLifecycleRouterResolver`。
- 删除 `pg-webhooks.ts` 的 `artifactWebhookPayload`，因其唯一生产调用方随 settle 删除；对应单测删除，集成测试的 Run 探查用例改为内联同形载荷，断言不变。同理删除仅被 settle 使用的 `workspace-artifact-media.ts` 及其单测。
- 集成套件 `postgres-run-worker` 中“cleanup、Revision 终态与 Artifact 结算同事务”用例改为“cleanup 与 Revision 终态同事务，COMMIT 响应丢失后按幂等键重放”，删去 Artifact intent 相关夹具与断言；cleanup 与 Revision 终态的同事务和幂等断言保留。
- 未动：`PgResourcePromotionRepository`（待主人决定；第六轮批次四已按 D-6.1 删除）。
- 待主人决定：`artifact.published` 公开事件在删除后不再有生产入队路径，见 [待主人确认](TASKS.md#待主人确认) 中 R6-待决。
- 验证：见 PR 描述与 CI。

## 第六轮批次一：错误边界与重试语义（2026-12-05）

- SDK 尊重服务端 `retryable` 的显式布尔值，客户端工具结果遇到提交未知时不自动重放；CLI 在按 HTTP 状态重试前读取后台错误信封，`push` 遇到提交未知时提示先核对草稿。
- Skill 领域服务保留仓储的功能关闭与提交未知信号，不新增包依赖。用户端关闭 Skill Center 返回 403 `FEATURE_DISABLED`；控制面不再按路径限制 `UNAVAILABLE` 的 503 映射，控制面、Skill 发布与命名空间统一保留 500 `TRANSACTION_OUTCOME_UNKNOWN` 的不可重试语义。
- 回归测试贯通 SDK 客户端工具提交、CLI `push`、公开 Skill 安装及管理写入路由；Skill 安装与命名空间用真实 PostgreSQL 仓储和模拟驱动触发功能门禁与 COMMIT 断连。公开 OpenAPI、[公开接口参考](../reference/public-api.md)和 [CLI 参考](../reference/cli.md)同步说明。

## 第五轮：后台控制面 React Query 状态与请求收口（2026-12-05）

- 依据第五轮收敛扫描报告第 2.4 节第 1 点与第四节第 6 项，收口 `runtime-ts/apps/admin-web/src/control-console.tsx` 中 `AdminControlConsole` 的混合状态与多余请求，保持外观与文案零变化。
- 移除 6 份本地镜像 `useState`（`overview`、`items`、`audits`、`catalogProviders`、`users`、`identity`）、手动 `refreshSequence` 序号守卫以及 `useEffect` + `queryClient.fetchQuery({ staleTime: 0 })` 壳层，改为按当前 `view` 声明 `enabled` 的 6 个标准 `useQuery`（含 `identity` 视图）；共享单一 `["admin-control", "overview"]` 键，并在 `AdminControlConsole` 内层按 `key={view}` 隔离挂载边界，使跨共享视图切换在缓存 fresh（10s 内）时零请求复用、超过 `staleTime` 或曾失败时按 `refetchOnMount` 自动重拉，同时避免写操作失败后切换视图再切回时旧错误横幅重现。
- `users` 视图与 `audits` 视图不再启用 `overview` 查询；`users` 查询配置 `placeholderData: keepPreviousData`，搜索期间保留当前列表且不触发 `overview` 请求。`RuntimeSettingsWorkspace` 的会话标题模型 `<select>` 在 `overview` 已缓存而 `model-providers` 稍后返回时通过选项就绪键正确回显已保存选项。
- 写操作（用户状态更新、身份配置保存、运行设置保存、模型配置保存／探测／发布、记忆配置保存）不再在 `invalidateQueries` 后紧接手动 `refresh()`，改为仅对受影响的查询键调用 `invalidateQueries`：当前激活视图按需刷新一次，未激活视图仅标脏并在下次切换时拉取，避免二次拉取与无关目录重拉；手动「刷新」按钮仅重拉当前视图激活的查询并清除错误横幅关闭态。
- 测试与视觉核验：`control-console.test.tsx` 修正离线模型目录夹具并新增 7 项单测（用户搜索不清空列表／清除重拉且不触发 `overview`、各标签页切换缓存复用与操作单次刷新、`identity` 视图标准 `useQuery`、错误横幅关闭恢复、超过 `staleTime` 与瞬态失败跨共享视图重拉、写操作失败切走再切回不重现旧错误、以及 `overview` 缓存命中而 `model-providers` 晚到时的标题模型回显）；新增 Playwright 浏览器用例 `runtime-ts/apps/admin-web/browser-tests/control-console.spec.ts`（2 项测试覆盖全标签页切换、用户搜索、记忆／模型／运行设置保存单次刷新、瞬态 503 切页恢复与 409 错误切页清理），并在 1440×960 视口对比改造前后 8 张控制面截图，外观与文案零变化。

## 第五轮批次四：本地 pnpm check 与 CI 门禁对齐、工作流与 PostgreSQL 版本统一（2026-12-05）

- 以 `origin/main@f92493a2` 为基线，依据第五轮收敛扫描报告第 2.5 节第 3 点、第四节第 5 项与主人批准的 D-3（PostgreSQL 镜像统一到 `postgres:17.12-alpine`）执行。
- 对齐本地 `pnpm check` 与 CI `engineering-checks`：`package.json` 的 `check` 纳入 `api:openapi:check`（构建前快速失败）、`check:integration-suites`（置于单次 `build` 与 `test:built` 之后，确保 `vitest list` 可解析已构建的 workspace 包）及 `config:check:production`。`.github/workflows/ci.yml` 的 `engineering-checks` 经 `pnpm check:clean-workspace` 复用同一入口，仅保留联网的 `pnpm security:audit:production` 作为独立步骤，消除两套检查清单。
- Docker 依赖处理：`scripts/validate-env-example.mjs` 承接 `config:check` 的 Docker Compose 配置展开校验（`docker compose --env-file .env.example -f docker-compose.dev.yml config --quiet`）。在非 CI 环境中未找到 `docker` 命令或未启用 `docker compose v2` 时输出明确跳过警告而非静默放行或直接报错；在 CI 环境（`CI=true`/`1` 或 `GITHUB_ACTIONS=true`）中缺依赖仍失败关闭；Compose 展开校验自身返回非零退出码时本地与 CI 均失败关闭，且不透传原始子进程输出以防泄露宿主环境变量。
- PostgreSQL 镜像版本统一（D-3）：将 `.github/workflows/ci.yml`（`m4-development-blackbox`、`postgres-integration`）、`.github/workflows/nightly-integration.yml`（`blob-lifecycle`）从 `postgres:16.10-alpine` 升级至 `postgres:17.12-alpine`，将 `deploy/demo/docker-compose.yml` 从 `postgres:17.6-alpine` 升级至 `postgres:17.12-alpine`，与 `docker-compose.dev.yml`、`docker-compose.quickstart.yml` 及 `scripts/cleanup-quickstart-ci.mjs` 保持完全一致。Demo 17.6→17.12 属于同主版本小版本升级，复用现有 `postgres_data` 数据卷，未修改任何已执行迁移。
- 工作流与 PostgreSQL 版本门禁扩展：`scripts/validate-toolchain-versions.mjs` 扩展扫描 `.github/workflows/` 下全部 `.yml`/`.yaml` 文件、根与 `deploy/` 下全部 `docker-compose*.yml` 及 `scripts/` 脚本，校验：所有 `actions/setup-node` 步骤读取 `.node-version`、禁止硬编码 `node-version`、禁止 `pnpm/action-setup` 步骤硬编码 `version` 或声明不一致的 `pnpm@x.y.z`、所有 PostgreSQL 镜像声明必须固定精确小版本且全仓保持单一版本；允许不含 `setup-node` 的部署工作流（如 `cd-demo.yml`）通过，同时要求至少存在工作流、Compose 配置、`setup-node` 步骤与 PostgreSQL 镜像声明。
- 测试与文档：`tests/toolchain-versions.test.ts` 新增非 `ci.yml` 工作流漂移、其他 Action 的 `version` 不误报、空工作流与缺 `setup-node` 失败，以及 PostgreSQL 镜像跨工作流／Compose／脚本漂移、浮动标签和缺失声明的失败用例；`tests/ci-workflow-contract.test.ts` 锁定 CI 复用 `pnpm check:clean-workspace`、不重复声明三项子命令及 `build` 先于 `check:integration-suites`；`tests/env-contract.test.ts` 新增本地跳过提示、CI 失败关闭与 Compose 展开失败用例。同步更新[命令参考](../reference/commands.md)、[Runtime 开发边界](../maintainers/runtime-development-boundaries.md)与[任务池](TASKS.md#第五轮批次四本地-pnpm-check-与-ci-门禁对齐工作流与-postgresql-版本统一r5-门禁对齐d-3)。
- 验证：本地完成 `corepack pnpm check:clean-workspace` 无 `dist` 清理、全部静态与生成产物门禁、单次全工作区 `build` 与 `typecheck:built`、全量单元测试（低并发复跑通过超时用例）、`check:integration-suites`（15 套件 / 19 文件）、`config:check`（本机无 Docker 明确提示跳过，`CI=true` 时失败关闭）及 `config:check:production`；并入 D-3 后复核 `toolchain:check`、`format:check`、`lint`、`tests/toolchain-versions.test.ts`、`tests/ci-workflow-contract.test.ts`、`tests/env-contract.test.ts` 与 `tests/deployment/` 全部通过。CI 完整结果（含真实 PostgreSQL 17.12 集成、M4 黑盒、Docker Compose 展开与浏览器测试）见 PR。
## 第五轮批次三及跟进：提交结果未知与权限消费重试边界（2026-12-05）

- 复审确认 COMMIT 已发出但响应未知不能继承普通瞬态故障的自动重试语义。`TransactionCommitUnknownError` 经 `mapPersistenceError` 映射为 `OUTCOME_UNKNOWN`；API 返回 HTTP 500、`TRANSACTION_OUTCOME_UNKNOWN`、`retryable: false`，提示先查询写入结果且不要自动重试。普通 `UNAVAILABLE` 仍按既有契约返回可重试 503。
- 错误信封 Schema 与公开 OpenAPI 加入该错误码；公开 API 文档说明结果未知时客户端应先按业务幂等键查询，不得盲目重放。事务截止与 COMMIT 未知真实类型的映射、API 信封及 Worker 权限消费 SQLSTATE 重试分类均有测试覆盖。
- 权限消费此前最多六次事务、每次客户端截止约 10 秒，最坏等待约 60 秒。权限消费控制外部副作用的准入，额外等待会延长 Worker 阻塞；将其收紧到最多两次事务（约 20 秒上限，不含调度误差），仍保留一次确认机会，同时避免六次串行截止放大。重试仍只对 `mapPersistenceError` 判定为 `UNAVAILABLE` 的故障开放，COMMIT 结果未知走专门读回流程。
- 修正 `postgres.ts` 中提交结果未知语义注释的位置，使其紧邻 `TransactionCommitUnknownError`。

- 后续复审修正：Resource 上传或提升在 COMMIT 未知且幂等读回为空时仍是 `OUTCOME_UNKNOWN`；读回为空无法证明初始事务已回滚。公开 API 中间件也直接识别原始 `TransactionCommitUnknownError`，管理端发布结果未知改为 HTTP 500、`TRANSACTION_OUTCOME_UNKNOWN`、`retryable: false`，不再提示自动重试。
- 权限消费改为单层最多两次事务：正式非外部工具消费在 SERIALIZABLE 下自行处理一次明确回滚的序列化冲突/死锁重试，避免内部通用重试与外层确认次数相乘；补充上限配置测试、API 原始提交未知错误类型测试及 Resource 空读回测试。

## 第五轮批次三：持久层超时与瞬态错误映射（2026-12-05）

- 依据第五轮扫描报告第 2.1 节第 2 点与第四节第 4 项。将 PostgreSQL 事务客户端截止时间专用错误改为继承 `PersistenceUnavailableCause`，由 `mapPersistenceError` 收敛到 `UNAVAILABLE`。
- `mapPersistenceError` 统一将 SQLSTATE `57014`、`55P03`、`57P02`、`57P03`、`53300` 以及既有网络错误、`08*`、`57P01` 判为 `UNAVAILABLE`。删除 `pg-user-app` 的 `55P03`／`57014` 特判；Worker 的重试判断复用映射结果，因此同时识别 `PersistenceUnavailableCause`，不再维护重复错误码表。
- API 已将持久层 `UNAVAILABLE` 映射为 HTTP 503、`DEPENDENCY_UNAVAILABLE` 且 `retryable: true`。新增持久层 SQLSTATE 与不可用原因映射测试，并加强 API 错误信封断言和事务截止错误类型断言。
- 兼容影响：原来未纳入映射的五个 SQLSTATE 及事务截止异常，在多数仓储中从 `UNEXPECTED`／HTTP 500／不可重试改为 `UNAVAILABLE`／HTTP 503／可重试；`pg-user-app` 之前已有局部特判的两个 SQLSTATE 行为保持一致。该变化是将临时数据库故障纳入既有重试契约，没有找到需保留旧 `UNEXPECTED` 行为的调用方。
## 第五轮跟进：PR #247 复审非阻断项（2026-12-05）

- 以 PR #247 合并后的 `origin/main` 为基线，依据只读复审报告 `pr247-review.md` 的非阻断项执行；未修改 PR #247 分支。
- 命名空间路由：不支持的 `Content-Type` 返回 415（`UNSUPPORTED_MEDIA_TYPE`），5 条路由补 415 响应 Schema；`FST_ERR_CTP_INVALID_CONTENT_LENGTH` 返回 400。此前两者都被报为 500。
- `LIMIT_EXCEEDED` 在命名空间路由删除：该错误只由 Skill 安装路径抛出，命名空间管理路径不会产生，原映射与测试仅覆盖不可达分支。API 应用对其返回 409，Skill 管理 API 返回 400，两者仍不一致；公开行为未改，待主人决定统一语义。
- 日志脱敏：`FASTIFY_LOG_REDACT_PATHS` 的注释改为如实说明兜底性质。Fastify 5.12 默认请求序列化器不输出请求头，因此这些路径只在自定义序列化器把请求头写入日志时生效。本条未改为自定义序列化器。
- 启动就绪：`failedChecks` 为空的未就绪状态按阻断处理，不再因无失败项而被当作可容忍未就绪并报告已启动。
- 测试：补 415、Content-Length 不一致、空失败清单、API 与 Worker 入口的就绪编排与 RUNTIME_ENV 守卫（含 `DEVELOPMENT_API_ONLY`）、Scheduler 仅沙箱未就绪的等待说明；诊断测试改为真实覆盖 URL 编码替换。
- 未处理：Sandbox 轮询失败日志无节流（N-L1）；正文过大在命名空间路由仍为 400、API 应用为 413（N-S3，两者未统一）。

## 第五轮批次二：错误映射与四进程启动基线（2026-12-05）

- 以 `origin/main@45147614` 为基线，依据第五轮只读扫描报告第二节 2.1 第 1 点、2.2 节与第四节第 2、3 项执行。
- Skill 命名空间路由（`skill-namespace-routes.ts`）：`DEPENDENCY_UNAVAILABLE` 映射为 503 与 `dependency_unavailable`（`retryable: true`），5 条路由补 503 响应 Schema；Fastify 参数校验、JSON 解析与正文过大错误，以及 `LIMIT_EXCEEDED`，统一返回 400；角色 Schema 改用 `SkillPlatformRoleSchema`。
- 启动编排抽到 `@hoox/process-runtime` 的 `runServiceProcessMain`：四个进程（API、Agent Worker、Scheduler、Admin Control API）的生产与开发入口共用同一启动流程，包含脱敏的失败日志、`onShutdownFailure`、启动后的就绪校验与启动完成日志。未就绪检查失败时先关闭已启动资源再以失败退出；Worker 与 Scheduler 的容忍清单保持原语义。
- 配置错误统一输出脱敏的 `CODE:KEY` 诊断（`describeServiceStartupFailure`）；其他异常只输出稳定文案。API 开发入口的 Quickstart 诊断模式改用 `describeRedactedStartupError`，脱敏规则与原实现一致。API 开发入口补 `RUNTIME_ENV` 守卫。
- 日志基线：`beijingPinoTimestamp` 与 `formatBeijingLogTimestamp` 从 `apps/api` 迁入 `process-runtime/logging.ts`；`FASTIFY_LOG_REDACT_PATHS` 统一脱敏 `req.headers.authorization`、`req.headers.cookie` 与 `res.headers.set-cookie`，API 与后台两侧共用。后台 Fastify 日志因此补上 `set-cookie` 脱敏与北京时间戳。
- 评测重设计路由的错误处理补脱敏 warn 日志，只记录请求编号、状态码与稳定错误码。Scheduler Sandbox 轮询消费失败改为输出 `Sandbox cleanup 轮询失败` 等稳定类别，不再静默吞错。
- 测试：`process-runtime` 新增 `service-main.test.ts`、`startup-diagnostics.test.ts`，`logging.test.ts` 随迁移保留；Admin Control API 新增 `main.test.ts`；`skill-namespace-routes.test.ts` 补 503、LIMIT_EXCEEDED、非法 JSON／字段／超大正文、未知内部错误用例；`sandbox-polling.test.ts` 补失败日志用例。
- 未在本批处理：持久层超时与瞬态错误映射（报告 2.1 第 2、4 点）、外部工具重试对账（2.1 第 3 点）、`admin-control-api` 在 development 关闭 Fastify 日志（2.2 第 2 点，`production-assembly.ts`）、`pnpm check` 与 CI 门禁对齐（第四节第 5 项）、管理端 React Query 收口（第四节第 6 项）。
## 架构治理第五轮：删除对账重试与旧恢复包装，迁移接收方验签（D-2／D-4，2026-12-05）

- 依据第五轮扫描报告第五节 D-2、D-4，主人决定：不做对账重试，连同旧会话恢复包装一并删除；接收方验签辅助迁入对外 SDK。以 `origin/main@3d60e7a7`（PR #242 合并后）为基线。
- 删除前 `git grep` 确认生产零接线：`validateExternalToolRetry`、`ExternalToolUnknownCallReader`、`ExternalToolReconciliationPort`、`reconciliation` 与 `isExplicitlyReconciledRetry` 在 `agent-worker` 装配中均未传入。`isExplicitlyReconciledRetry` 只能触发对账分支，与 `reconciliation` 一并删除，发包前只剩一次 `persistStarted`。结果未知的现行处理（`requireRecovery(EXTERNAL_TOOL_RESULT_UNKNOWN)`）不变。
- 删除 `recoverSafePiSession`、`RecoverSafePiSessionResult`、`compareRecordedContextBudget`、`ContextBudgetCompatibilityDecision`，以及只服务于它们的 `RecordedContextBudgetIdentity` 与 `RuntimeRolloutLoadRecoveryResult.recordedBudget` 字段（生产无写入方）。生产继续经 `projectLoadedRuntimeRecovery` 投影、再由 `createSafePiSession` 创建 Session，与 `pg-observation-assembly` 同路径。原 Session 恢复测试改走同一路径，继续覆盖 Playground Mock 回执、PTC 安全选项与 allowlist、`context_too_large` 结构化错误；仅验证包装分支的用例删除。
- 验签迁移：`@hoox/sdk/verify` 导出 `verifyWebhookSignature`（对象参数）与 `verifyHttpToolSignature`，比较为常数时间，输入不合法返回 `false`。不从根入口导出，原因是根入口面向浏览器，`node:crypto` 不能进入其中。服务端发送端保持 `signWebhook`，并把 HTTP 工具的内联签名抽成 `signHttpToolRequest`，由传输层共用。
- 契约测试 `tests/sdk-signature-contract.test.ts`：用服务端真实签名函数签名，再由 SDK 验证；覆盖密钥错误、字段篡改、截断、大小写、重复头、缺失头、时间窗口边界、路径换行与随机正文。`http-transport` 测试改为断言线上签名等于共享签名函数的输出。
- 白名单移除 `verifyWebhookSignature` 条目。`verifyHttpToolSignature` 原本不在白名单，SDK 中由契约测试引用。
- 文档：[TypeScript SDK](../reference/sdk-typescript.md#接收方验签) 新增接收方验签说明，[Webhook 参考](../reference/webhooks.md#签名验证) 指向 SDK 辅助函数。
- 复审修正（PR #251 复审报告 B1、N1、N2）：`verifyWebhookSignature` 与 `verifyHttpToolSignature` 对缺失（`undefined`）、空串、非字符串、数组头、错误类型的输入一律返回 `false`，不再抛出 `TypeError`；契约测试逐项固定。真实 TLS 传输的 HTTP 请求与 Webhook 派发的原始正文字节，分别由 http-transport 与 webhook-dispatcher 测试用 `@hoox/sdk/verify` 验签。`verify.ts` 的 `/// <reference types="node" />` 仅用于源码编译，发出的 `verify.d.ts` 不含 Node 类型引用，因此不需要为消费方声明 `@types/node`。

## 第五轮批次一：零引用门禁规则二扩至全部公开入口与无争议死项（2026-12-05）

- 以 `origin/main@45147614`（PR #241 合并后）为基线，依据第五轮收敛扫描第二节 2.5、第四节第 1 项与第五节 D-1／D-2／D-4 执行。
- 门禁：规则二适用于全部 `@hoox/*` 公开入口（`package.json` exports），排除 `/testing` 与 `/smoke-env`。扩展后命中 51 项：46 项属待主人决定的旧实现，5 项为测试接缝或契约常量。两类均进白名单并写明理由；待决项理由以“待主人决定（第五轮 D-1/D-2/D-4）”开头。
- 删除：`installProcessSignalHandlers` 及其专属的两个信号单测（服务进程的信号处理由 `service-process.ts` 的 `installStartupSafeSignalHandlers` 与既有测试覆盖）、`usingSandbox` 及其单测、`externalTargetConnection`（DNS 固定测试改为断言传输收到的目标）、`scripts/remove-vendor-dist.mjs`。
- 迁移：`e2bConfigFromEnv` 从 `@hoox/sandbox` 根入口迁入 `@hoox/sandbox/smoke-env`，测试并入 `smoke-env.test.ts`；`pi-adapter` 冒烟与 `e2b-real-smoke.ts` 改用子路径。
- 环境键：核实 Compose、`deploy/`、`runtime-ts/`、`scripts/` 与测试无读取方后，删除 `CUBESANDBOX_WEB_URL`、`DATABASE_DOCKER_URL`、`S3_DOCKER_ENDPOINT`，同步 `scripts/env-contract.mjs`、`.env.example` 与 `tests/env-contract.test.ts`（含 `.env.example` 中数据库地址注释）。
- 待决 D-1（旧版交付物发布子系统与旧版资源库）、D-2（`recoverSafePiSession`、`compareRecordedContextBudget`、`validateExternalToolRetry` 及外部工具对账端口）、D-4（`verifyHttpToolSignature`、`verifyWebhookSignature`）未删除，主人裁定前保留在白名单。
- 测试：`tests/unused-exports.test.ts` 新增非领域包公开入口的测试引用失败用例，以及 `/smoke-env` 子入口排除用例。
- 未纳入本批：第五轮其余项（D-3 数据库版本统一、持久层超时映射、Skill 命名空间错误映射、四进程启动基线、`pnpm check` 与 CI 对齐）已由 PR #243、#246、#247 分别合入；管理端查询收口仍未实施。
- 验证：见 PR 描述。

## 第五轮 D-1：删除旧版交付物发布与资源库服务（2026-12-05）

- 以 `origin/main@3d60e7a7`（含 PR #242）为基线，依据 `arch-rescan-5.md` 第 2.5 节第 1 点与第五节 D-1 执行，主人决定彻底删除，需要时从 Git 历史找回。删除前逐项 `git grep` 核实：`ArtifactDeliveryService`、`PgArtifactDeliveryRepository`、`ResourceLibraryService`、`createPromotionCapabilityRegistry` 在生产源码中无构造，仅出现在旧单测与两个集成测试文件中。
- 删除：`packages/artifact` 的 `service.ts`、`pg-repository.ts`、`contracts.ts` 及 `service.test.ts`（`contracts.ts` 的接口全部只服务旧路径）；`packages/run-contracts` 的 `ArtifactPublicationPort`；`packages/resource` 的 `service.ts`、`cursor.ts`、`capability.ts` 及 `service.test.ts`，并移除只服务它们的契约类型（`ResourceCursorCodec`、`ResourceSearchResult`、`ResourceContentReader`、`ResourcePreviewResult`、导入计划与晋升请求相关类型、`PromotionCapabilityIssuer`、`PromoteResourceCapability`）。
- 迁出后保留：`safeDownloadName`（及 `protectWindowsDeviceName`）迁入 `packages/artifact/src/download-name.ts`，`normalizeSearchQuery` 迁入 `packages/resource/src/search-query.ts`，二者各附单测；导出名与调用方导入路径不变。附件下载名契约测试的白名单路径同步更新为新文件。`WORKER_ARTIFACT_DOWNLOAD_TTL_SECONDS` 仅余内部使用，取消导出。
- 集成测试：`postgres-artifact.integration.test.ts` 只保留 `PgRunExperienceReadRepository.listEvents` 的 Attempt 切换快照用例，`suites.json` 中 `minPassed` 由 8 改为 1；其余用例只经旧仓储或其夹具断言，随之删除。`postgres-blob-lifecycle` 的 deliver_file 闭环删去旧服务下载段，发布记录断言保留，因此该用例不再覆盖“下载字节一致”，线上下载的覆盖需由 API 或简单交付的测试承接。`postgres-resource` 的 `PgResourcePromotionRepository` 用例改由测试内夹具签发与校验 promote 能力，断言不变。
- 门禁：#244 为旧实现登记的 39 项待决白名单条目（`artifactDeliveryDetail`、`resourceLibraryDetail` 两组，以及 `ArtifactPublicationPort`）随删除一并移除，两组说明常量也已删除；`validate-unused-exports` 通过。
- 孤表与待核对（本批未处理，不新增删表迁移，已执行迁移未改）：
  - `artifact_deliverable_commands`：生产代码只剩角色授权（`role-bootstrap.ts`），无读写路径，是孤表候选。
  - `workspace_artifact_publication_intents`：写入方是旧仓储的 `acceptWorkspaceIntent`，已删除；`pg-run-worker-state.ts` 仍有一处读取，需要核对后再决定是否保留读取；该读取已于第六轮批次二删除。
  - `PgResourcePromotionRepository`（`persistence/pg-resource-library.ts`）生产零构造，仅集成测试使用；本批未删，因为超出主人指定范围，建议下一批决定。
- 验证：见 PR 描述与 CI。

## 第四轮：接入退役 Blob 与原始模型请求的保留任务（D-a／D-b，2026-12-05）

- 主人确认接入两项 Scheduler 周期任务后允许生产开启原始请求诊断。墓碑永久保留，模型请求按写入时的到期时间回收，原始请求访问控制与采集范围不变。
- 复用 Scheduler 的目录与 Runtime 身份，迁移 `0081_scheduler_retention_directory` 只新增 Tenant ID 投影。两项任务无单独开关；迁移 `0082_scheduler_retention_heartbeats` 保存目录角色写入、Runtime 只读的同存储心跳。Worker 未验证两项有效心跳时不采集原始请求；生产启用顺序见[诊断配置](../reference/configuration.md#诊断)。
- 两项保留任务已具备生产调用，移除零引用门禁中的四条候选白名单。真实 PostgreSQL＋MinIO 套件覆盖两 Scheduler 实例、退役键清扫与重跑幂等、到期记录和正文删除、未到期数据保留及目录角色隔离；生产 Worker 入口测试覆盖启用诊断后启动消费。

## 第四轮批次一：可直接安全实施的四项（2026-12-05）

- 以 `origin/main@bc160c83`（PR #237 合并后）为基线，依据第四轮扫描报告第二节 2.1(b)、2.2(e)、(f) 与第四节建议 1、3、4 执行。第四节建议 2（模型线路追踪闸门文档）由主人决定另行处理，本批不改文档。
- 删除持久层旧外部工具注册表 `PgExternalToolRegistry`、`ExternalToolAdminProjection` 及其单元测试。原测试断言中，发布只写密文、单版本写入失败回滚、撤销追加事实并绑定管理身份、投影只读取 `credentialConfigured`，分别由 `tests/integration/postgres-external-tool-registry.ts` 与 `postgres-core` 的外部工具用例覆盖。撤销锁此前没有断言，新增 `pg-external-tool-admin.test.ts` 验证批次撤销在写入撤销事实前取得 `EXTERNAL_TOOL_REVOCATION_LOCK`。`postgres-core` 的外部工具夹具改为经 `insertExternalToolVersion` 写入版本，撤销经 `PgExternalToolAdminRepository.revokeBatch`，消费与撤销的阻塞用例因此走生产撤销路径。
- 删除 `readRunSkillSnapshot`。报告称其“包括测试”零调用，实际两个集成测试文件使用它断言租户隔离；测试已改用 `readRunSkillSnapshotForExecution(...).skills`，断言不变。
- 平台角色：持久层 `requireRole`、`resolveRole` 与 admin-web 的 `getPublicationAccess` 角色类型改用 `@hoox/protocol` 的 `SkillPlatformRole`。前端需要该类型，因此保留 `SkillPlatformRoleSchema`。`@hoox/skill` 的 `SkillPublicationRole` 仍是领域端口类型，未改动。
- 门禁白名单移除 `ExternalToolAdminProjection`、`PgExternalToolRegistry`、`readRunSkillSnapshot`、`SkillPlatformRoleSchema` 与 `SkillPlatformRole` 五项。
- 文档：`docs/architecture/adr/0004-external-tool-version-write.md` 删去对旧入口的现行描述。

## 架构治理第四轮 批次一：删除工作区写租约领域函数（D09，2026-12-05）

- 以 `origin/main@bc160c83` 为基线，依据第四轮只读扫描报告 2.1(a) 与第四节 D-c（主人 2026-12-05 批准“核对后删除”）执行。删除 `domain/src/content.ts` 的 `acquireWorkspaceLease`、`renewWorkspaceLease`、`releaseWorkspaceLease`、`expireWorkspaceLease`、`prepareWorkspaceRevision` 及其私有辅助函数，同时移除零引用门禁白名单中对应的 5 项；新增 1 项测试接缝白名单 `rehydrateWorkspaceRevision`（WorkspaceRevision 的快照恢复入口，夹具据此构造版本提交命令，生产无读取路径）。
- 更正扫描报告：报告称“五个领域函数无调用”仅对生产代码成立。这些函数还被 `agent-worker` 的测试替身（`testing/fakes.ts`）、领域单元测试与 `postgres-core` 集成夹具引用。替身与夹具已改为经持久化快照入口 `rehydrateWorkspace` 构造，并新增 `rehydrateWorkspaceRevision`（WorkspaceRevision 的 rehydrate 入口，即上一轮记录的前置条件）。`WorkspaceRevisionCommit` 类型仍被持久层端口使用，保留。
- 等价性核对（规则 → 数据库保护 → 测试）见 PR 说明中的对照表。核对中补充的集成测试：`postgres-core` 新增“有效租约拒绝并发取得、续期、释放后由下一 epoch 重新取得、过期后由新 epoch 接管”，以及“版本提交要求未过期且 epoch 匹配的租约”；`postgres-run-worker` 新增“未过期的 claim 与工作区租约不能被恢复协调器清理”。
- 缺口（未修改授权逻辑，见 PR 说明）：恢复路径 `recoverExpiredAttempt` 不直接判断 `workspace_write_leases.expires_at` 是否过期，而是依赖 claim、队列与 writer 的组合条件；若 writer 或队列认领已过期而工作区租约仍有效，恢复会删除仍有效的租约。当前未找到可达路径（续租与认领在同一事务中同步写入），也未复现。复审意见：定为低严重性、生产不可达的观察项，记入 TASKS D09，不改代码。

## 登录会话拆分：后台独立会话键（F14，2026-12-05）

- 后台改用 `hoox.admin-session.v1`，只读写自己的键，且只持久化 `accessToken` 与 `expiresAt`；用户端保持 `hoox.auth-session.v2` 与 `profile` 的完整载荷校验。删除为共享键保留的宽松解析与相关注释。
- 破坏性变更，主人已确认：已登录的后台用户需重新登录一次，不迁移旧键；未改 API、令牌格式或服务端权限判定。
- 契约测试 `tests/browser-session-isolation.test.tsx` 覆盖两端键名不同、一端登录或登出不影响另一端存储，以及后台不写用户端键。后台的 admin-access、evaluation-redesign、playground 与浏览器用例改为新键。
- 未改动的读取方：`apps/trajectory-web` 的内嵌脚本仍读取用户端键 `hoox.auth-session.v2`，其运行方式见 [Demo 当前拓扑](../operations/demo-cd.md#当前拓扑)（Demo 不运行该服务）。

## 第三轮批次五：评测导入幂等键与持久层公开入口门禁（2026-12-05）

- 以 `origin/main@4690d447`（PR #235 合并后）为基线，依据 S1-契约与 S1-规则二范围两项执行。
- 评测导入提交（`POST cases/import`，`mode=commit`）在缓冲正文前由 `process-runtime` 的 `requireIdempotencyKey` 守卫校验，缺失或非法返回 400 `INVALID_REQUEST`。预检（`mode=validate`）不写入，不要求幂等键。协议 `EvaluationCaseFileCommitHeadersSchema` 与 admin-web 客户端（commit 已带幂等键）一致，未改动。主人已许可该破坏性变更，无部署。
- 零引用门禁规则二扩展到 `@hoox/persistence` 公开入口的导出链：仅测试引用即失败；未经公开入口的持久层内部导出不受规则二约束。门禁以 `packageEntries` 找到 `@hoox/persistence/*` 入口，沿 `export` 链解析到定义。
- 命中 13 项，本批**零删除**。逐项核对后全部进白名单，各写理由：测试接缝 5 项（`createInProcessEvaluationAttachmentProxy`、`TestingWaitingRecoveryEffectAdapter`、`TestingWaitingRecoveryReceiptVerifier`、`createTestingPgWaitingRecoveryStore` 及其 `PgWaitingRecoveryStore` 类型）；契约 1 项（`verifyWebhookSignature`，接收方校验算法）；需核对的数据保留、凭据与隔离项 7 项：`StableBlobRetiredTombstoneScrubber`、`createS3RetiredBlobTombstoneScrubber`（退役 Blob 墓碑清扫，生产未接线）、`PgModelWireTraceCleanupRepository` 与其选项类型（模型线路追踪到期清理，生产未接线）、`PgExternalToolRegistry` 与 `ExternalToolAdminProjection`（已被 `PgExternalToolAdminRepository` 取代，仍承担凭据写入与撤销的集成夹具）、`readRunSkillSnapshot`（租户隔离读取，生产无调用）。这些项删除会改变数据保留、凭据或隔离行为，需主人确认是接线还是删除。
- `EvaluationCaseFileCommitHeadersSchema` 原白名单理由已过时，改写为「生产以守卫执行同一规则，本 Schema 由协议测试固定」。
- 测试：`tests/unused-exports.test.ts` 新增公开入口仅测试引用失败、内部导出不受影响、公开入口被生产使用通过三条用例；`admin-control-api` 的 `app.test.ts` 新增 commit 缺失或非法幂等键返回 400 且不调用持久层、预检不要求幂等键两条用例。

## 后台请求头与幂等键收口（H4，2026-12-05）

- `process-runtime` 是幂等键格式、必需校验及原始头读取的单一事实源，三个 API 使用 `headerValues`；Skill service 层的二次校验保留。Authorization 重复头与单值逗号头均拒绝为 400 `INVALID_REQUEST`。
- 可见状态码变化（均为 Authorization 输入）：`apps/api` 受保护路由的重复头或单值逗号头由 401 改为 400；可选认证的登录、登出等路由此前继续走匿名／正常处理，现在遇此无效头统一返回 400（`INVALID_REQUEST`）。`admin-control-api` 的受保护路由由 401 改为 400；Skill Admin 逗号单值由 404 `not_found` 改为 400 `INVALID_REQUEST`，重复 Authorization 原已拒绝为 400。上述修改只收紧，不扩大授权或幂等接受范围。
- OpenAPI 生成器直接引用执行正则；静态文本门禁扫描 `runtime-ts/` 与 `scripts/`，仅允许 process-runtime 执行正则及 protocol 对外 Schema 声明，迁移 SQL CHECK 正则因迁移不可变而保留。静态门禁只作文本护栏，Schema 与执行正则的逐字一致及共用合法／非法样例由契约测试验证。
- 回归测试以真实 HTTP socket 发送两行原始 Authorization，并直接测试 `authorizationHeader`。另覆盖三个 API 的重复／缺失／畸形 Idempotency-Key，以及协议 Schema 与执行校验的一致性。PR #223 的完整门禁与 CI 结果见 PR；登录／登出等端点因无效 Authorization 返回 400 是显式兼容变化。

# 架构治理验证记录

本页记录批次范围和验证；当前约束见[架构文档](README.md)，剩余任务见[任务池](TASKS.md)。

## 已撤销 Agent 的显式恢复（2026-12-05）

- 普通发布不能使已撤销 Agent 上线；独立恢复选择未撤销版本，沿用发布的权限、引用校验与 Definition 锁。追加迁移 0080 允许 `restored` 审计，旧撤销事实不修改；存在恢复审计时降级迁移拒绝收紧旧约束。
- 删除仅由单测调用的领域生命周期状态机；管理端只新增接口客户端，不变更界面。当前行为见 [Agent 定义架构](agent-definition.md#发布与评测参考)。
- PostgreSQL 集成用例覆盖普通发布拒绝既有草稿与历史版本、恢复权限与幂等、独立审计、不可恢复的 Revision 撤销事实、以及恢复与撤销的 generation 争用。恢复用例使用独立 Schema，验证有恢复审计时拒绝降级，不影响其他迁移回退用例。

## 架构治理收尾：附件守卫、Worker 探测与等长比较（H5／E22 收尾，2026-12-05）

- 附件单源守卫 `tests/attachment-fact-single-source.test.ts` 按类别检查：附件标题与 `文件地址` 行解析的结构性写法（转义斜杠的地址正则字面量、`.文件地址` 读取、`文件地址?:` 类型形状、`["文件地址"]` 索引）只允许 protocol 的 `attachment-facts.ts` 出现。扫描范围增加 `scripts/`，并覆盖 `.js`／`.mjs`／`.cjs`。这是文本护栏，拆分字符串或别名等等价写法仍会漏过；未转义的 API Schema 路径 pattern `"^/resources/"` 不解析附件事实行，不计入。
- Worker 探测改用 `@hoox/protocol/attachment-facts` 的宽松策略，新增可选项 `listItemsOnly`（默认行为不变）。它只接受精确 `- ` 前缀的行、不去除首尾空白，因而与旧门槛逐字节等价；路径形状校验由协议完成，前缀匹配、长度、子路径和控制字符过滤保留。Worker 中的第三份事实行解析已删除。
- 本地口令比较改用 `@hoox/domain` 的 `bytesEqualConstantTime`。派生值与记录长度不一致时直接按未授权处理，不再抛出 Node 的长度错误；新增回归测试锁定该行为。`byte-comparison-contract` 的允许清单删除本地口令项，只保留 JWT 补零调用点。
- 幂等键静态门禁（PR #223 N2）：确认是纯文本匹配，`[\w.:-]`、`{7, 127}` 或拆分常量等等价写法仍会漏过。AST 改造需要识别跨文件常量拼接，成本高于收益，因此保留文本护栏，并在 `scripts/check-idempotency-key-single-source.mjs` 头部注释写明局限；防漂移依靠协议契约测试。
- 未做：`arch-rescan-2` 低价值一节的其余条目（JSON Content-Type 守卫、`safeInteger` 等）保持原状；OpenAPI 生成器与 SQL CHECK 的幂等键例外不在本批。
- 验证：`format:check`、`lint`（无错误，既有警告）、`typecheck`、`deps:check`、`unused-exports:check`、`idempotency-key:check`、`admin:pi-catalog:check` 通过；`test:built` 全量单测通过。`config:check` 在本机失败，原因是缺少 `docker` 命令；其中的环境变量示例契约校验通过。

## 架构治理第三轮 批次二：删除剩余领域成员规则（D08，2026-12-05）

- 主人决定团队 Owner 可以移除或降级另一名 Owner，只保护最后一名 Owner，因此维持持久层现状，不再把这一差异当作缺口。删除生产零引用的 `identity.ts` 函数 `createMembership`、`createTeamTenant`、`revokeMembership`、`revokeMembershipForTeamDissolution` 及只为它们存在的测试；`identity.test.ts` 改为覆盖保留的快照规则（团队名称规范化与 1–200 字符边界、个人租户集成身份 Member 快照、已撤销成员的任务归属）。`domain-model.test.ts` 删除"个人 Tenant 拒绝加入其他用户"用例，该规则只剩领域工厂在执行。`rehydrateTenant`、`rehydrateMembership` 仍是生产行映射路径，保留。
- 团队名称：生产由 API 层（去首尾空白后 1–200 字符，`apps/api/src/routes/teams.ts`）与 DB CHECK（`length(btrim(display_name)) BETWEEN 1 AND 200`）执行。删除前原本没有覆盖长度边界的测试，因此补充：API 应用测试覆盖创建与改名的空白及 201 字符拒绝；集成测试覆盖 200 字符接受、201 字符以 `23514` 拒绝。
- 工作区租约与 revision 领域函数未动，因为 `postgres-core` 的夹具仍依赖它们。
- 个人租户成员 DB 约束未实施（主人决定，方案 C 不在本批次）。约束需要判断租户类型，而 `memberships` 不保存租户类型，因此只能在数据库内额外读取 `tenants` 与 `app_users`。API Key 会在其所属租户（可以是个人租户）插入 `member` 类型的集成身份，约束必须保留这条路径。验证过两种实现，均被阻塞：
  - 触发器函数：`role-bootstrap` 的 `assertRoutinePrivilegeBoundary` 禁止业务 Schema 包含任何 Routine，新增函数会使迁移失败。放宽该边界属于安全决定，没有擅自改动。
  - RESTRICTIVE RLS 策略并在策略中子查询 `tenants`／`app_users`：团队协调角色写入时出现 `infinite recursion detected in policy for relation "memberships"`（团队 link 策略链），创建团队失败；API Key 集成身份路径报 `permission denied for table tenants`。
  - 若要数据库强制保证，只能采用方案 C：在 `memberships` 上冗余租户类型与用户类型列，用复合外键 `(tenant_id, tenant_kind) → tenants(id, kind)` 与 `(user_id, user_kind) → app_users(id, kind)` 保证其正确，并以部分唯一索引或 CHECK 表达规则。这需要改 7 处生产插入与若干测试夹具。
- 验证（本地）：`format:check`、`lint`、`typecheck` 通过；`integration-suites check` 与 `unused-exports:check` 通过；全量 `vitest run` 362 个文件通过（修改集成测试之前执行）；本地 PostgreSQL 16 的 `postgres-core-remaining`（含新增团队名称用例）与 `postgres-run-worker` 通过。

## 架构治理第三轮 批次一：删除已由持久层等价保护的领域授权规则（D07，2026-12-05）

- 主人批准以数据库实现为唯一来源，但要求逐条核对等价保护。删除生产零引用且已核对等价的 5 个函数：`identity.ts` 的 `changeTeamMembershipRole`（DB 检查 Owner／Admin 权限、最后 Owner 降级与活动成员）；`agent-definition.ts` 的 `deactivateAgentDefinition`、`revokeAgentRevision`（DB 检查 generation、Revision 归属与状态、当前 Revision 撤销后 Definition 置为 revoked）；`api-key.ts` 的 `apiKeyIsActive`（SQL 中 `revoked_at IS NULL` 与 `expires_at > clock_timestamp()`）和 `apiKeyMetadata`（属性校验由 `apiKeyAttributes` 承担，创建路径已使用）。
- 测试：删除仅覆盖上述函数的领域用例；属性校验改由 `apiKeyAttributes` 覆盖。集成测试 `postgres-core` 新增断言：已停用的 Agent Definition 再次停用返回 `CONSTRAINT_VIOLATION`。
- 保留为缺口（未删除，待主人决定，见 TASKS D07）：
  - 团队 Owner 撤销：领域禁止撤销 Owner，DB 只禁止撤销最后一名 Owner（`pg-team-collaboration.ts` 的 `removeMember`、`leave`）；非最后 Owner 可被移除，与领域规则不一致。`revokeMembership`、`revokeMembershipForTeamDissolution` 因此保留。
  - 个人租户仅所有者加入：DB 未约束（代码路径保证）；集成身份只能是 Member 由迁移 0016 的 RLS 约束。`createMembership` 因此保留。
  - 团队名称：领域按修剪后 UTF-16 长度限制 1–200，DB CHECK 按修剪后码点长度限制，仅补充星形字符的差异。`createTeamTenant` 因此保留。
  - Agent 发布：DB 未拒绝已撤销 Definition 下的草稿发布，代码路径中也未见对非草稿 Revision 的拒绝；需集成测试复现后决定。`publishAgentRevision` 与 `createAgentRevision` 因此保留。
  - 工作区租约与版本提交：`content.ts` 的 `acquireWorkspaceLease`、`renewWorkspaceLease`、`releaseWorkspaceLease`、`expireWorkspaceLease`、`prepareWorkspaceRevision` 的 DB 等价保护位于 `pg-run-worker-state.ts`（claim、续租、释放、恢复、revision 提交）与 `pg-core-repositories.ts`（`compareAndSetLease`、`commitRevision`，仅被集成测试使用）。`postgres-core` 以这些函数构造命令，删除需先为 WorkspaceRevision 提供 rehydrate 入口，单独处理。

## 架构治理第二轮 批次五：删除未接线的 Agent 领域状态规则（D06，2026-12-05）

- 主人决定以持久层 SQL 为准。删除 `domain/src/agents.ts`（Agent Tree 与 Thread 的创建、转换、恢复）与 `domain/src/agent-turn.ts`（Turn 排队与转换）；两者在仓库内零引用，仅被对应领域测试调用。`domain` barrel 不再转发这两个模块，`AgentThreadId` 等仍被使用的 ID 保留；`validation.ts` 的 `arrayValue` 因失去唯一调用方而一并删除。
- `agent-collaboration.md` 的事实归属改为：Agent 状态规则唯一来源是 `persistence/src/pg-agent-control.ts`；`TASKS.md` 的 D06 标记完成。
- 测试：删除 `tests/domain/domain-model.test.ts` 中针对已删函数的断言（终态 Run 不能建 Tree、JSON 恢复 Tree、子 Agent 终态顺序、Turn 生命周期），其余 Workspace、Resource 与 Run 状态机断言保持不变。行为不变：这些函数无运行路径。

## 架构治理第二轮 批次二：移除旧草稿 POST 路由（H2，2026-12-05）

- 主人已批准删除。删除 `admin-control-api` 的 `POST /v1/admin/control/model-providers` 与 `POST /v1/admin/control/memory-providers`，去掉对应 Schema 导入与控制面依赖声明；admin-web 的 `createModelDraft`、`createMemoryDraft` 客户端方法同步删除。这是对外能力移除。
- 保留：`PUT …/current` 保存、`probe`／`publish`、运行设置写入口；控制面服务与持久层的草稿方法保留（集成测试仍在使用），协议中的草稿 Schema 仍是保存请求的组成部分。
- 测试：新增回归断言两条旧 POST 返回 404 且不调用保存；删除针对旧路由的 200／400 断言及两处 `not.toHaveBeenCalled`。运行设置与模型／记忆保存的既有测试不变。

## 架构治理第二轮 批次四：附件事实段解析单源化（H5，2026-12-04）

- 段标题、段定位与 `文件地址` 行解析收口到 `@hoox/protocol/attachment-facts`，以 `strict`／`lenient` 策略保留两种语义。模型投影改用严格策略；资源引用恢复、历史剥离与写入端使用同一标题与宽松策略；Worker 探测只复用段定位。删除 `@hoox/resource` 的旧定位导出及 `file-reference-prompt.ts` 的正则，`@hoox/resource` 新增 Protocol 运行依赖。
- 模型可见 prompt 字节不变：`file-reference-prompt.test.ts` 新增旧标题、重复事实、段后记忆及段内坏行的黄金断言；Protocol 单测覆盖两种策略的坏行、重复行与旧标题；`tests/attachment-fact-single-source.test.ts` 禁止标题字面量或正则出现在生产源码的唯一定义之外。
- Worker 探测仍只接受列表项并拒绝缺失路径，因此保留其本地行解析；它是后续需要决定的剩余一份。

## 前端分片：第 5 批（F08 团队、邀请与功能开关收口，2026-12-04）

- 对应 [PR #220](https://github.com/hooxing/hoox/pull/220)。以 `main@e9eae6ab` 为基线（#176 与 #191 已合并）重建基线。收口：邀请失败码映射由预览与接受两处合为一个函数（`team-invite-page.tsx`）；团队“生效中”链接与邮箱筛选合为一处（`team-workspace.tsx`）；个性化 2000 字符／8 KiB 上限由 `personalization.tsx` 导出，团队页不再硬编码；用户端功能开关的失败关闭默认值合为 `CONSERVATIVE_USER_APP_FEATURES`（`main.tsx` 两处）；管理端五项开关名称合为 `USER_APP_FEATURE_LABELS`；两个 409 冲突判定共用一个内部判定；团队网页分页查询串合为 `pageQuerySuffix`。
- 团队展示函数与团队错误文案迁至 `team-display.tsx`，账号菜单与邀请确认页不再依赖工作台组件模块。删除管理端未引用的 `UserAppSettingsApiContract` 类型。
- 保持：所有可见文字、样式、交互与空态不变（个性化计数的显示文本仍为 `2000`）；未改 API 契约、认证、会话、权限判定、后端与迁移。候选 F16–F20 只登记未实施，见[任务池](TASKS.md)。
- 测试：新增团队展示基线与单一来源契约、邀请预览／接受的 400 与成员上限映射基线、个性化上限边界、团队邀请分页 URL、失败关闭默认值、管理端冲突判定与开关名称单一来源契约。复审后补充四项防回归：生效中邀请筛选（撤销、过期、已接受均不计入）、管理端开关名称的 JSX 文本、首次读取前开关状态（经 `initialUserAppFeatures` 且工作台必须调用它）、接受阶段“已满”视图的团队名。四项变异（去掉 active 过滤、JSX 标题还原字面量、初始状态改回全开、接受阶段不传团队名）均被对应测试捕获。命令 `vitest run runtime-ts/apps/web/src runtime-ts/apps/admin-web/src`：改动前 64 个文件、652 个用例；改动后 66 个文件、671 个用例全部通过。
- 验证：`corepack pnpm format:check`、`lint`（仅既有警告，无错误）、`typecheck`、`deps:check` 通过；本批 17 个改动文件经 `biome check`（含 import 整理，复审后修正 7 个文件的导入顺序）无诊断。
## C7 P4：退役连续性 Schema（2026-12-05）

- 追加 0079 删除无运行时消费者的租户连续性策略、legacy anchor 与 rollout profile 表；保留 backfill 明细作运维对账，并移除对 anchor 主表的外键。已执行的 0001 与此前迁移均未改动，回滚脚本明确不伪造空表恢复历史数据。
- 当前 Schema 的 Runtime ACL bootstrap 不再登记或授权被删除的表；0079 前的历史 Schema 仅在表实际存在时保留迁移期 ACL 收敛。连续性指标表仍保留并继续按需授权。
- V2 队列、Context 与统一输入是唯一执行路径，不提供急停或降级开关。运维说明、配置参考与架构事实同步；Thread V2 退役环境键不会进入配置契约，残留键会导致启动失败。
- 验证：迁移执行与旧表删除、回填明细保留、ACL bootstrap 和 checksum 兼容由 PostgreSQL CI 集成套件覆盖；本地没有专用 `DATABASE_URL`，未运行 PostgreSQL 集成用例。定向迁移单测 23 项与开发／生产环境契约测试 71 项通过；`pnpm build`、`pnpm typecheck:built`、`pnpm format:check`、`pnpm lint`（仅既有警告／提示）及 `git diff --check` 通过。

## C7：P3 统一输入唯一化（2026-12-04）

- 退役 `THREAD_INPUT_ROUTING_V2_ENABLED`；API 写入装配始终开放 `/inputs` 与回执读取，Worker 安全点始终处理 steer。Web 不再改投 `/runs` 或合成回执，发送失败保留草稿。公开 `/runs` 仍走同一 FIFO；所有已退役 Thread V2 环境键在进程选择配置时拒绝，持久层不再装配非队列 `runSetup` 写入口。
- 真实 PostgreSQL HTTP 覆盖同键回执重放、异载荷冲突与真实资源 404；Agent 改绑后 follow-up 保持 FIFO。环境样例不再登记已退役键；不改迁移。

## C7：P2 Context 唯一化（2026-12-04）

- 删除三项 Context V2 环境配置及每 Run Session 回退。Worker 写入后由单一持久读路径重建；API 常注册 Context／Continuity，已注册的读取路由标记资源 `NOT_FOUND`，Web 不掩盖路由异常。
- 可识别的旧历史缺口呈现为低信任 Runtime 提示；功能策略暂停后重领仍保留缺口游标且不重复落库；不造 Assistant 消息，不让缺口本身导致 Attempt 失败。损坏的 checkpoint digest 或被缺口跳过的正文摘要仍失败关闭。无效游标、坏摘要与依赖错误仍失败关闭。独立的 Compaction、Sandbox 能力和统一输入开关不变，未改迁移。
- 回归覆盖旧历史缺口中的真实 Faux Pi 执行、无效游标、claim 与 Context `run_started` 的原子边界、`model_start` 后的保守恢复、waiting 重启和 Agent 交接 digest。Web 仅容忍明确标记的资源 404；本地完整单测、PostgreSQL Run Worker／迁移／恢复及 PostgreSQL + 对象存储回归通过。

## C7：P1 串行队列唯一化（2026-12-04）

- `/runs`、统一输入与其他生产 Run 创建入口共享 V2 FIFO；Outbox 领取和 Worker 写入不再接受无队列 Run。新的队首初始投影字节不变；历史终态仍可读取和按原键重放。
- Demo 原地升级的门禁和取消命令见[运维步骤](../operations/demo-cd.md#存量-demo-原地升级)。门禁在旧业务写入停止后复查；不清库、不补造队列行，不提供急停或降级开关。不改已执行的迁移，也未连接 Demo。
- 移除串行队列环境键，保留尚待 P2／P3 移除的 Context 与统一输入配置。回归覆盖历史 Run 拒绝领取、取消、幂等重放、同租户两 Thread 公平性，以及部署门禁失败不启动迁移。

## C7：Thread V2 兼容基线与启动校验（2026-12-04）

- API 和 Agent Worker 对五个 Thread V2 配置的显式 `false` 启动失败；省略或设为 `true` 均可。Persistence 的 API 装配缺省开启串行队列，显式编程选项与既有兼容路径保留。开发及生产环境样例校验与[运维手册](../operations/thread-continuity.md#启动配置)同步。
- 兼容基线覆盖旧 Run 排空异常和结果、Web 缺失路由回退与 `legacy-` 回执、Worker Context `unsupported` 回退；真实 PostgreSQL 使用夹具盘点无队列行的 `queued`／`running`／`waiting` Run，并排除终态和 V2 队列项。
- 本地验证：`pnpm build`、`pnpm typecheck:built`、`pnpm format:check`、`pnpm lint`（仅既有诊断）、`git diff --check`；API／Worker／Web 与环境契约 221 个用例，独立临时 PostgreSQL 实例的 M4 套件 91 个用例；开发与生产环境样例校验、集成套件清单校验通过。
- 未接触 Demo 或生产数据库，不改迁移、不删除开关或兼容路径。P1 等待 Demo 升级与急停方案确定，并在移除 Worker 兼容栅栏前核验历史 Run 排空。

## D03 第 7 批：收口用户端响应与品牌投影（2026-12-04）

- 工作台只消费现行嵌套绑定响应；正常停用、不可识别的响应和依赖故障分别处理，不通过 Agent 列表猜测绑定。后台从绑定接口读取展示信息，版本取自 Agent 目录；可选的展示数据缺失不补写默认绑定。
- 工作台与邀请页用独立功能接口判定入口。公开品牌只读外观和交付面板设置，功能读取故障不会影响品牌；新增迁移仅替换 `public_branding` 视图，保留数据和权限，旧品牌模块迁移仍由 0056 完成。
- Web 的事件分页和 SSE 使用公开信封中的类型与元数据；不从宽松 payload 推断事件类型。SSE 404 不再切到分页，普通重连和显式分页保留。V2 依赖的 Thread 接口回退不变；D4／D6 因收益不足关闭，见[价值审查](TASKS.md#d03-第-7-批用户端旧响应与回显d1d2d3)。
- 真实 PostgreSQL 与 API 验证独立开关、品牌、绑定、分页与 SSE 响应；迁移往返验证旧数据、公开投影和功能读值不串联。

## E22：后台开发令牌等长比较收口（2026-12-04）

- 后台开发令牌原样保留 UTF-8 字节输入和拒绝分支，复用 Domain 的等长原语。改前与改后运行同一装配用例；源码契约只允许 JWT 补零与本地口令的原有调用点，不再整文件豁免。

## D03 第 6 批：Demo 旧拓扑回滚兼容清理（2026-12-04）

- 删除 `deploy/demo/remote-deploy.sh` 回滚分支中的 `compose config --services` 探测以及 `admin-control`/`admin-web` 条件追加和 `trajectory` 服务恢复分支；自动回滚固定按当前八服务单机拓扑重建。
- 保留当前同拓扑回滚、`--remove-orphans`、Nginx 内部路由隔离与旧 worker 排空、迁移状态保护（应用新迁移或结果不确定时不自动回滚并保留 `forward-repair-required`）、首次安装路径、全局运行配置备份恢复，以及 `/trajectory` 到 `/admin/runs` 的 308 书签重定向与 `trajectory` 保留桶名校验。同步更新[Demo 单机持续部署](../operations/demo-cd.md)与[任务池](TASKS.md#d03-第-6-批demo-旧拓扑回滚b4d7)。
- 移除 `tests/deployment/demo-remote-deploy.test.ts` 与 `demo-deploy-mocks.sh` 的 `legacy-*` 和 `trajectory` 回滚夹具，补充首次安装成功、接管前失败、接管后迁移前失败及迁移后前向修复用例；在 `tests/deployment/demo-cd-contract.test.ts` 禁止恢复 `config --services` 与旧拓扑恢复分支。
- 验证：`bash -n` 语法检查、`pnpm deps:check`、`pnpm format:check`、`pnpm lint`（仅仓库既有诊断）、`pnpm config:check:production`、`git diff --check` 与 `tests/deployment/` 全套 5 个测试文件共 146 个用例全部通过。未连接 Demo 服务器或执行真实部署。

## D03 第 2 批：删除本地开发旧入口参数（2026-12-04）

- 以 `main@68924c2e` 为基线。删除 Web 代理的 `WEB_API_TARGET` 回退，Vite 配置只经 `loadEnv` 读取 `.env` 与进程环境中的 `VITE_WEB_API_TARGET`；删除 `cubeConfigFromEnv` 的 6 个 `CUBE_*` 回退；删除启动器的 `--include-skill`、PowerShell `-IncludeSkill` 与互斥校验。`.cmd` 不转发参数，未改。
- 测试改为断言旧名称不再生效：旧 Web 变量回落默认地址，只有 `CUBE_*` 时报缺配置、旧 Proxy／API key 键被忽略，旧启动参数按未知参数拒绝；保留显式 Proxy 配置优先与非法端口拒绝的用例。开发文档、命令参考、维护者边界与变更记录同步。价值审查见[任务池](TASKS.md#d03-第-2-批本地开发旧入口参数价值审查)。

## 附件下载名：H 复用 Artifact 规则（2026-12-04）

- 在 `main@a9c96948` 上先验证 API 与 Artifact 服务两份基线：API 不保护 Windows 设备名，可能截断 emoji 的代理对，并把 `Cc`／`Cf` 替换为 `_`；Artifact 服务保护保留名、完整保留码点，但拒绝 `Cc`／`Cf`。两者的空名回退与路径分隔符替换一致。两条路径的上限都是 180 个 UTF-16 码元。
- 删除 API 副本，三条 HTTP 下载路由与 Artifact 服务共用一个实现。对持久名称继续签发下载 URL，将 `Cc`／`Cf` 替换为 `_`，但保留 ZWJ／ZWNJ 以维持 emoji 组合与文字连写；不改内联预览、发布输入校验和 `Content-Disposition` 编码。现状见[下载与预览](workspace-and-files.md#下载与预览)。
- 改前行为基线 42 个用例通过；改后的回归测试覆盖 Artifact 服务与三条路由的签名参数：家庭 emoji、波斯语 ZWNJ 及 NUL、ESC、方向覆盖符不再因名称被拒绝。恢复已删除的 API 副本时，源码契约按预期失败。隔离 MinIO 的对象存储集成测试 16 个用例通过。未改 #176 文件。
- 下载名补齐未配对代理项、`CONIN$`／`CONOUT$` 与截断后去尾。6 个新增单测在修正前均失败；修正后受影响的 293 个用例通过。隔离 MinIO 验证含未配对代理项的名称仍可签发，实际 GET 返回清理后的 `filename*` 和原始文件内容。

## D05：统一规范 JSON 摘要（2026-12-04）

- [当前契约](persistence-and-database.md#规范-json-与摘要)以 `@hoox/domain` 负责唯一通用编码；#195 的黄金向量改为固定统一字节，保留外部工具 Schema 和 PTC 的字段预处理，并新增覆盖 TS、JS 和脚本中 `JSON.stringify` 摘要数据流的源码归属检查。
- 追加数据库迁移回填可重算的摘要，清理临时幂等回执，阻止旧许可重新授权和旧 Rollout 恢复，不改历史迁移。追加配置修订及有效评审钉选的回填，保留品牌审计和已提交的 Thread 输入，只淘汰旧 API 重放键。Demo 保留管理员、示例 Agent、对话与文件；升级可见变化见[保留数据卷升级](../operations/demo-cd.md#保留数据卷升级)。
- 本地 PostgreSQL 17 受限角色验证核心持久化、Rollout、Run Worker、waiting 恢复和 Artifact，共 279 个用例通过。升级夹具验证 Agent、外部工具与历史摘要回填、回执失效、旧许可拒绝及 `FORCE RLS` 恢复；waiting 恢复同时拒绝取得新领取和使用升级前领取。PTC 黄金用例固定混合大小写 SDK 序列；旧工具身份明确报告需重建 Attempt。

## D03 第 1 批：内部包入口（2026-12-04）

- Thread 历史逻辑归 `run-contracts`；删除 Pi 适配器的旧历史子入口、Cube 工作区旧名和 Worker 测试旧名。Pi 根仅保留 #176 集成测试仍使用的摘要转发。Persistence 只提供职责子入口，测试不再依赖聚合根入口。
- 移除 Identity 的重复哈希比较导出，仍由 Domain 保持等长常量时间比较；旧导出无生产调用方。未改公开 HTTP API、迁移或 #176 改动的文件。
- 独立 Node 进程验证两个旧包路径不可导入，并验证现有历史摘要和依赖隔离。定向测试 267 个通过，1 个真实 Sandbox 用例未启用。

## D03 第 4 批：移除旧评测发布门槛（2026-12-04）

- 下线门槛读取、替换和预检路由，移除发布兼容警告、套件旧门槛引用与过滤器；套件关联改由批次记录提供。Admin Web 的发布确认仍显示目标版本的评测参考。
- 发布的权限、工具校验、409 冲突、原子审计和幂等保持不变；仍存在的成功回执只重放原结果的现行 Agent 定义字段。未改 D05 的回执失效策略、旧门槛表或历史审计。
- PostgreSQL 回归覆盖失败评测不阻断发布、旧响应重放、权限、冲突、独立套件的跨 Agent 关联，以及 0050／0052 上下文中的历史记录保留；现行工具校验由 Agent 发布集成用例覆盖。

## 安全等价整理：E22 共享字节比较（2026-12-03）

- 9 处等长保护迁至 `@hoox/domain` 的 `bytesEqualConstantTime`，保留 Identity 的 API Key 兼容导出。安装令牌和 Webhook 仍比较 UTF-8 字节；API／Resource 游标和 ResourceFS 仍以 base64url 解码后比较 HMAC；外部工具继续以 hex 解码，持久层 API Key 和后台令牌继续比较二进制 SHA-256 哈希。
- 长度不同仍立即返回 `false`，只对等长内容做常量时间比较。JWT 仍补零后调用原语；本地口令继续比较固定长度的 scrypt 值，不改变拒绝顺序。单测验证等长与非等长分支是否实际调用原语；运行时源码契约拒绝新增直接调用，临时加入调用时按预期失败。
- 重构前签名、哈希、安装和资源单测共 73 个用例通过；隔离 PostgreSQL 的 API Key 5 个用例和 CLI／后台访问令牌 14 个用例通过。未改 #176 文件；后台开发令牌和临时检查例外的收尾见[任务池](TASKS.md#e22-等长字节比较价值审查)。

## 配置归并：E21 共享对象存储环境字段（2026-12-03）

- 以 `main@3c081fff` 为基线；API、Worker 和 Scheduler 改用 `@hoox/process-runtime` 的共用 S3 字段，删除三个内联字段块。API 公网端点与各进程的装配保持原位，省略条件写入时仍交由存储适配器决定默认行为。
- 重构前进程运行时 212 个用例通过。契约测试对照开发配置的必填／选填键，验证三个入口的诊断不变，并拒绝新增内联副本；临时加入副本时契约按预期失败。隔离 MinIO 的真实对象存储兼容性测试 16 个通过。
- 未改 #176 文件；Admin Control API 字段与临时检查例外的收尾见[任务池](TASKS.md#e21-对象存储环境字段价值审查)。

## #176 后端持久化与配置收尾：E07、E16、E21（2026-12-04）

- 改前先跑真实 PostgreSQL 的 Run 往返基线：同键创建重放、Worker 栅栏期限、输入回执缺省字段、跨入口重放和带时区偏移的毫秒输出。Dispatch 与 Thread 输入改用 `mapRun`；输入回执与 Worker 仍校验自身时间。Worker 冲突和重试分支不变，移除时间与唯一冲突码临时例外。改前定向 2 个用例通过；改后完整 PostgreSQL Run Worker 集成 90 个用例通过。
- 后台入口迁入共用的 S3 字段定义，独立的 Skill Publisher 字段不动；改前 15 个进程用例与改后 54 个入口／契约用例通过。契约覆盖应用与共享包运行源码。无迁移、配置键或权限变更。

## D03 第 8 批：收回 Thread 历史 anchor 表权限（2026-12-04）

- C6 追加 `0076` 并收窄 bootstrap，撤销已退役的两个回填表的 Runtime 权限。保留历史数据、外键、gap 读取和当前连续性指标权限，无公开 HTTP 变化。
- 升级验证从旧 Runtime `SELECT`／`INSERT` 权限出发，覆盖迁移、重复执行和全量 bootstrap；空库仍执行全部迁移并可读取默认 Agent。

## E17：Resource ID 校验与媒体类型兼容边界（2026-12-03）

- 三个入口保留各自的授权、错误码和错误文案，共用包内 ID 谓词；删除三个私有 `validId` 定义，不导出新 API，也不改变 Capability 的对象身份授权。契约测试约束包内正则归属。
- 媒体类型只加测试和[当前说明](workspace-and-files.md#用户附件与-resourcefs)，不改实现。改前后同一组测试覆盖参数剥离、大小写与空白、255／256 字符及非法语法：目录接受语法有效的超长结果，上传在存储前拒绝；两端非法语法分别保持 `CONTENT_INTEGRITY_ERROR` 和 `INVALID_REQUEST`。持久化目录规则同样无长度上限，未修改。
- Resource 改前基线 63 个用例通过，改后连同包内 ID 归属约束共 64 个用例通过。

## E16：持久层错误码和时间戳收口（2026-12-03）

- `errors.ts` 统一仓储 PG 错误码的形状判定与唯一冲突码，删除 Persistence 和 Artifact 五份唯一冲突谓词；保留严格比较、旧有字符串转换、错误脱敏和 COMMIT 结果未知对账行为。
- `row-mappers.ts` 统一 `Date` 与字符串的 UTC ISO 转换，删除九处重复格式化函数和其它内联副本；保留较严格入口的错误语义及 Skill 的品牌时间校验。`pg-run-worker-state.ts` 属于 #176，未改；E07、`safeInteger` 不在范围。
- 改前基线 49 个用例通过；改后 Persistence、Artifact 和持久层契约测试 436 个用例通过，2 个外部 MinIO 用例未启用。新增契约防止旧仓储之外重新定义唯一冲突码或通用时间转换。
- 复审把时间转换契约扩展到类型守卫后的分支返回，迁移 `pg-thread-creation.ts` 并保留其失败语义。扩展后的断言在迁移前只报出这一个新发现的副本；#176 叠栈涉及的三个临时例外登记在任务池。

## D03 第 8 批：Worker 领取必须带 Run 发起者（2026-12-04）

- C4 只收窄内部领取契约。个性化使用领取投影的 Run 发起者，不再尝试使用记忆主体；PostgreSQL 仍在没有 Skill 快照时提供历史主体投影。用户端改绑、等待恢复和公开接口不变，无数据迁移。
- PostgreSQL 回归检查现行调度与无 Skill 快照的领取都带发起者；Worker 回归区分发起者与记忆主体。

## E15：保留开发启动器的 `.env` 兼容语义（2026-12-03）

- 复审在隔离启动器复现 Node 解析使 UTF-8 BOM 后的首个端口键无法覆盖继承值，并截断未加引号值中的 `#`。撤回解析器归并，保持 `dev:up` 已有写法和覆盖顺序；显式去 BOM，删除私有解析器的模块与类型导出。
- 两条兼容用例在切换 Node 解析时失败，在保留旧解析后通过；另验证默认模板写法和模块不再导出私有解析器。常驻开发进程的加载规则不变。

## 前端收口：F15 Skill 来源地址判定（2026-12-03）

- 预填与申请详情复用 `skill-metadata.ts` 的单一判定，删除了详情内只检查协议的副本；保留预填 NFC 规范化和详情的原导航目标。现状见 [Skill Runtime](skill-runtime.md#管理发布)。不改样式、发布接口或服务端校验。
- 旧版申请详情会链接 `https://user@example.invalid/repo`、`https://:placeholder@example.invalid/repo` 及 2049 字符的 HTTPS 地址；三者现在只显示文字。改前这三条页面断言失败、其余五条通过；改后 8 条均通过，页面与元数据专项合计 36 条通过，覆盖长度边界、输出形式与原已拒绝的输入；契约检查详情仍调用共享实现。
- 未接触 #176 改动的文件；与 #191 的交叉只有 `app.tsx`，该文件仅更新一处导入并删除旧函数。

## 前端复核：F14 保留 Demo 同源会话（2026-12-03）

- [Demo 当前拓扑](../operations/demo-cd.md#当前拓扑) 和引入该门控的提交 `89f03da0` 确认工作台和后台有意共享会话。未更名、未增加禁止共享的契约，也未改变授权或要求重新登录。
- 同一 `localStorage` 的测试确认：后台能读取工作台令牌；工作台清空后两端都读不到持久会话。仅令牌与过期时间的后台写入会覆盖原记录，工作台下次读取时因缺 `profile` 判为无会话（不代表已打开标签页即时退出）。实际安装登录和初始化返回含 `profile` 的完整会话，后台序列化整个响应对象，正常写入会替换令牌但不会丢掉 `profile`。
- 后台使用共享令牌请求 `/v1/auth/admin-principal`；准入前不显示管理内容，服务端拒绝时清除共享记录，工作台下次读不到原会话。默认 Demo 后台 API 还经过 Nginx 的 Demo 管理员会话关卡。未改这些行为，是否调整载荷或清理语义留待决定。

## D03 第 3 批：旧导入字段与 Skill 错误码（2026-12-04）

- Agent YAML 不再过滤 `definition.availability`。共享解析器和后台导入返回 `/definition/availability` 的 `UNKNOWN_FIELD`；CLI 在发送请求前拒绝并按原有规则隐藏未知字段路径。现行 YAML 字节往返不变。
- 工具安全投影将无 Runtime 写入方的 `SKILL_INCOMPATIBLE` 当作未知码，使用 `TOOL_FAILED`；其他 Skill 错误码和固定提示不变。未改旧记录、已执行迁移或 `replyLanguage` 持久读取。#176 交叉仅限获准更新的后台导入测试。
- 移除前，三个新增回归均因仍接受旧字段或旧错误码而失败；移除后 Protocol、CLI、Skill、Tool Router 和 Worker 的 6 个定向测试文件共 194 个用例通过。后台控制 API 的 43 个用例覆盖现行文件导入成功，以及旧文件 dry-run、实际导入失败的错误路径。

## D03 第 5 批：移除旧 Agent 归属评测路由（2026-12-04）

- 删除旧 Agent 路径的套件、模型、批次、比较、取消、导入来源及附件路由。独立读取、来源搜索和受保护附件继续按现行权限运行；取消只按套件与批次匹配，保留异步清理和重试语义。
- 验证旧路径统一返回 404，配置专用令牌仍被独立评测拒绝；PostgreSQL 覆盖历史数据读取、来源筛选、附件审计和不匹配套件的详情及取消拒绝。未更改迁移、历史数据或评分双写。

## D03 第 8 批：保留默认 Agent Revision 投影与 Run 压缩选源（2026-12-04）

- C1 关闭删除候选：空库迁移仍写入含 `replyLanguage` 的默认 Revision；保留原始摘要校验后的现行投影。未改 YAML、快照身份或迁移。
- C3 关闭删除候选：当前 Run 先固定运行配置 Revision，再固化压缩设置；保持固定 Revision 优先，避免两个快照跨配置代。

## 协议清理：E09 隔离评测测试夹具（2026-12-03）

- 沿用 Sandbox 的 `/testing` 子入口约定。`evaluationRedesignFixtures` 仅从 `@hoox/protocol/testing` 导出；迁移协议契约测试与管理端 API、页面、安全三个测试文件。构建后用原生 Node 验证两个入口的导出边界。
- 契约测试断言生产根入口不导出夹具；临时恢复根导出时断言按预期失败，撤销反例后协议契约测试通过。
- 根目录 `format:check`、`lint`（仅既有诊断）、`deps:check`、`typecheck` 与 `git diff --check` 通过；Protocol、Admin Control、Admin Control API 和 Admin Web 共 62 个测试文件、618 个用例通过。F13 与 E09 最终改动在隔离 PostgreSQL 17 上验证评测集成，27 个用例通过，1 个需显式启用的矩阵执行计划用例跳过。

## D03 第 8 批：统一附件事实段定位（2026-12-04）

- C5 由 Resource 统一定位最后一个附件事实段；Worker 仍按可信 Resource 及版本核对 Sandbox 探测路径。旧提示可读、新提示字节不变；不改当前授权、历史正文或摘要。

## 协议清理：F13 下线旧发布阻断错误（2026-12-03）

- 从 `main@deb82964` 开工。核对旧错误码、`EvaluationRedesignError` 构造调用和实际发布事务：只有错误映射和类型残留，无服务端发出路径。删除协议结构、服务端映射、管理端专用提示与识别、旧夹具，不改迁移或其他错误码。
- 发布冲突仍走通用 `409 CONFLICT`；管理端测试断言保留原错误码、不可重试标志和刷新提示。
- 根目录 `format:check`、`lint`（仅既有诊断）、`typecheck` 与 `git diff --check` 通过；Protocol、Admin Control、Admin Control API 和 Admin Web 共 62 个测试文件、617 个用例通过。

## 前端分片：第 4 批（E12 开发代理归并价值审查，2026-12-03）

- 从 `main@94c21425` 开工。核对 `apps/web` 与 `apps/admin-web` 的 `vite.config.ts`：内部 API 放行门控 `bypassInternalApi` 与安装来源标记 `preserveInstallationSource` 两处逐字一致。双份门控的修改记录只有 `878c578f` 与 `6002284c` 两次；生产由静态服务与 nginx 的 `/api/internal` 规则独立门控，代理只影响本地开发与 preview。
- 结论：价值不明。跨应用共享需要违反 `runtime-ts/apps/README.md` 的边界，或新建包，代价超过收益；未改应用源码、测试、依赖或锁文件。E12 条目与五问记录见[任务池](TASKS.md)。
- 验证：改动前的代理与品牌资产基线（`tests/development-proxy.test.ts`、`tests/brand-assets.test.ts`）58 个用例通过。本批只改文档，因此执行 `pnpm format:check`、`pnpm lint` 与 `git diff --check`；未运行 typecheck 与生产构建，因为没有源码改动。
- 本批不触碰 #176 相关文件（团队、邀请、功能开关）。

## 前端小清理：删除已下线发布门槛的废弃样式（2026-12-03）

- 以 `main@2503b9c9` 为基线，删除 `admin-web` `styles.css` 中“Agent 发布门槛”一节（`.eval-gate-add-row`、`.eval-gate-check-item` 及 `.is-met`／`.is-warn`／`.is-block` 变体）与文件头注释中的该字样。搜索 admin-web 与 web 的 tsx、ts、测试及动态拼接，无任何引用；外观零变化。
- 验证：根目录 `format:check` 通过，`lint` 无错误（仅既有警告）；admin-web 测试 29 个文件、298 个用例通过；admin-web 生产构建通过。

## 第 5 批：CI 的 SeaweedFS 测试夹具（2026-12-03）

- 从合并 E13 的 `main@2503b9c9` 开工。E10 删除 M4 和夜间 Blob 两处内联启动块，均调用 `.github/scripts/start-ci-seaweedfs.sh`；镜像摘要、端口、Bucket、重试和最终未签名请求的 403 判定保持不变。未合并工作流、改变套件归属或修改数据库、浏览器、Demo 过程。
- 改动前两个旧启动块的 17 行运行命令逐字一致，工作流契约和集成清单 26 个用例通过；迁移后的脚本保留这 17 行命令，`bash -n` 通过。重构后 28 个用例通过，15 个套件（19 个集成文件）清单验证通过；格式、lint（仅既有诊断）、根 TypeScript 检查和 `git diff --check` 通过。新增契约分别防止两个实际 Job 绕过共享入口或把启动移到下游套件之后；恢复旧工作流时接点断言失败。真实 Docker 和 S3 验证见 PR Checks 与该分支的夜间工作流运行。
- 其它候选完成价值复核：E05、E08 价值不明；E06 等 #176；E09、F06 须先确认兼容或可见契约。未改任何应用源码。

## 第 4 批：外部工具版本与凭据写入（2026-12-03）

- 从 `main@c6ef8ac9` 开工，复审前同步包含 #183、#185 的 `main@f5adb853`。[PR #181](https://github.com/hooxing/hoox/pull/181) 将既有单版本适配器迁到生产 MCP 批量发布使用的 `insertExternalToolVersion`，删除该适配器内联的版本与凭据两条 INSERT；各入口仍拥有事务与授权，未改变 HTTP API、数据库、加密格式、环境变量和 Demo 部署。取舍见 [ADR 0004](adr/0004-external-tool-version-write.md)。
- 开工时同一外部工具专项改动前后均为 22 个单测、27 个真实 PostgreSQL 用例通过。新增的两个接点断言分别在临时恢复对应内联写入时失败，反例已撤销。契约覆盖 HTTP 方法、MCP 空方法、凭据写入失败时回滚，以及幂等回执重放不再次写入。
- 同步 main 后，根目录格式、lint（仅既有诊断）、Admin Control API 及依赖构建、Persistence 和 Admin Control API 类型检查、`git diff --check` 通过。Persistence、Admin Control、Admin Control API 共 583 个单测通过、2 个真实 MinIO 用例未启用；隔离 PostgreSQL 17 实例的外部工具注册、快照与密文专项 27 个通过（同文件其余 115 个不在此过滤范围）。PR Checks 记录整体 CI。

## 前端分片：第 3 批（F10 死符号删除，2026-12-03）

- 从 `main@b0679e08` 开工。依据 `65a21f2f` 的“下线发布门槛”决定，核对 `AgentPublishGateModal`、`formatBpsAsPercent`、`gateStateInfo`、`canCreateThread` 在 `runtime-ts/apps` 全部源码与测试中无引用，并用 `git log -S` 确认各自最后一个调用方已移除。删除这 4 个符号（管理端 `agent-evaluation-gates.tsx`、`evaluation-redesign-session.tsx`，用户端 `workspace-view.tsx`），共 44 行；无样式、夹具或测试需同时删除。
- 本批保留 `EvaluationGateDecision` 及 23 个仅因 `export` 被 knip 报告的内部辅助；旧阻断错误的客户端识别随后由 F13 删除。
- 验证：根目录 `format:check`、`lint`（仅既有警告，无错误）、`typecheck`（含递归构建）与 `git diff --check` 通过；admin-web 测试 29 个文件 298 个用例通过，web 测试 35 个文件 317 个用例通过，admin-web 生产构建通过。未改动测试断言。

## 第 3 批：Scheduler Sandbox 单飞轮询（2026-12-03）

- 从 `main@75ec7195` 开工并更新至包含 #179 的 `main@1c6a7043`。E04 删除两个应用内轮询状态机，Cleanup 和 Thread Sandbox 生命周期共用 `SandboxPollingLoop`；保留各自诊断、持久栅栏和装配顺序。E03c 补两处 Provider 选择接点和 Scheduler 默认项未启用的原有诊断。
- 原实现 Scheduler 专项 60 个通过（含 6 个新增契约）；修改后 Scheduler、Worker 入口与 Sandbox Provider 选择共 121 个通过。临时恢复双份 Provider 解析时两条接点测试失败；临时移除轮询关停等待时两个入口的排空测试失败。反例均已恢复。
- 本地格式、lint、受影响应用构建、`typecheck:built` 与依赖检查通过。[PR #180](https://github.com/hooxing/hoox/pull/180) 的 Checks 记录完整 CI。E07 的两个实现文件均与 #176 叠栈相交，等合并后再审查。

## 第 2 批：部署 Sandbox Provider 选择（2026-12-03）

- 从 #177 合并后的 `main@ad82019b` 开工。E03 将 Worker 和 Scheduler 的两份 Provider key、列表与默认选择校验迁到 `@hoox/sandbox`，删除应用内旧实现。各进程保留自身凭据与 TLS 要求；不改后台路由、持久身份、部署变量或脚本。
- 原实现的两个进程测试 75 个通过。重构后 Worker、Scheduler、Sandbox、Process Runtime 与配置和依赖契约共 308 个通过，1 个既有测试跳过；回归用例覆盖空值回退、显式顺序、重复／未知 key 与默认项不匹配。
- 本地格式、lint、构建、类型检查及生产／开发配置样例验证通过；本机未安装 Docker，Compose 由 CI 验证。
- 完整测试发现 Scheduler 装配测试的包级 mock 未透传新解析器；改为调用真实纯解析，仍替换远端网关，原装配顺序断言不变。
- [PR #179](https://github.com/hooxing/hoox/pull/179) 的 Checks 记录完整 CI；同步修正 #177 复审发现的三处文档不一致。生产身份校验未随本批迁移，保留在 E03b，等 #176 合并后先做价值审查。

## 第 1 批：地图与低风险闭环（2026-12-03）

- 以 `main@4fd405a7` 为基线，核对 #172、#176 文件范围；完成架构地图、12 个审计维度、循环清单和任务池。
- E01 将 Session 读取分类、当前 manifest 限额和完成结果的 Workspace Scope 比对归入既有包内支持模块，删除两边私有副本；实际 Worker 两条路径、历史限额和端口维持不变。不改前端源码、CI workflow、测试配置、HTTP 契约或数据库。
- E02 在原 `deps:check` 增加内部运行依赖环检查，覆盖间接环、可选依赖、自依赖与非运行边；未新增 CI 或分析器。
- 改动前 `corepack pnpm check` 通过格式、lint、构建及 `typecheck:built`，全量 Vitest 在此主机基线已有失败（9 文件、100 用例，涉及后台 Web、API 和 Pi PTC）。改动前窄范围行为基线 143/143 通过。
- 重构后 Workspace / Worker 等 178 个用例通过；依赖契约 12 个用例通过，旧检查上新增的间接环及可选依赖/自环测试按预期失败。
- [PR #177](https://github.com/hooxing/hoox/pull/177) 的 Checks 是 CI 状态入口；不会将本地基线失败算作通过。下一轮从合并后的 `main` 复核 E03；CI 与团队/功能开关的重叠区域等 #172/#176 合并后处理。

## 前端分片：第 2 批（F07 扫描结论，2026-12-03）

- 以 `main@e31288e9` 为基线。核对用户端 `formatDate` 与管理端 `formatTimestamp`、用户端 `accountErrorMessage` 与管理端失败回退，结论为语义不同或无同语义副本，不合并。
- 临时运行 `knip@5`（未加入依赖）扫描两个应用：27 个未用函数／常量导出（4 个定义后无引用）、28 个未用类型导出、3 个未用依赖；`user-app-gate.d.mts` 与 `browser-tests/harness.tsx` 为误报。逐项判定后，无价值明确项，本批未改源码、依赖或锁文件。
- 新增 F09（管理端与用户端同一运行状态的可见文字不一致，待设计确认）、F10–F12（价值不明的死符号、类型导出、未用依赖声明与 `formatDate` 非法时间的防御性问题）；F07 标记为完成。
- 验证：根目录 `format:check`、`lint`（仅既有警告，无错误）与 `git diff --check` 通过；未改动源码，故未执行 typecheck、应用测试与生产构建，本批不构成运行行为的验证。

## 前端分片：第 1 批（管理端时间戳与错误文案，2026-12-03）

- 以 `main@ad82019b` 为基线，[PR #178](https://github.com/hooxing/hoox/pull/178) 完成 F01 与 F02：`formatTimestamp` 与 `formatAgentTimestamp` 合并到 `format-time.ts`，通用失败文案统一到 `admin-error-message.ts`；删除旧定义，迁移全部调用方。
- 防回归契约测试禁止其他源文件声明 `errorMessage`、`formatTimestamp`、`formatAgentTimestamp`，并禁止重新出现通用失败文案字面量；反例用例覆盖 `function` 与 `const` 声明形式。
- 验证：根目录 `format:check`、`lint`、`typecheck` 通过；admin-web `tsc`、`vite build` 与受影响的 12 个测试文件（182 个用例）通过。整套 admin-web 测试在此主机并行运行时仍有与本改动无关的超时失败，main 上同样出现。
- 待办见任务池 F03 至 F08；前端台账 `frontend-entropy.md` 已并入此处并删除。

## #176 后端权限路径复核：E03b、E06、E08、E11（2026-12-04）

- API 与 Worker 的生产开发身份拒绝、API 与 Skill Admin 的原始头读取迁入 `process-runtime`。各调用方的诊断顺序、路由授权和幂等规则不变。入口与读取器改前基线 111 项通过。
- 团队和邀请的等价错误映射收口；Outbox 暂缓、Worker 代数栅栏、后台 SMTP 布尔投影和 API 有效功能展示仍独立。未改 SQL、团队前端或迁移。未发现值得搬迁的类型回边；扫描取舍见[任务池](TASKS.md#e11-价值审查)。

## 第二轮扫描批次一：零引用死代码与导出门禁（H1／H3，2026-12-04）

- 以 `origin/main@8c8bdd87` 为基线，依据只读扫描报告的 H1、H3 与附录执行。删除 Plan、Artifact、Sandbox 的领域函数与对应模块导出（`sandbox.ts` 整文件移除，领域 barrel 不再转发），`agent-definition` 的 5 个未用协议 schema（两个 Status 常量改为模块内私有），protocol-mapper 的 7 个导出，以及若干仅有类型声明的未用协议 DTO、Command 与持久化运行时工厂。`domain/src/agents.ts` 与 `agent-turn.ts` 未改动，归属见 [D06](TASKS.md)。
- 报告的“零引用”不完全准确：`createPlan`、`transitionPlan`、`createSandboxSession`、`createArtifact`、`mapDomainError`、`toUserDto` 等仍被测试引用。按 H1 删除定义后，同步删除只验证这些死代码的测试用例，保留无关断言。`PgArtifactDeliveryRepository` 仅被集成测试使用，未在本批删除，因为 blob 生命周期集成测试依赖它验证交付保留；`createNotFoundEnvelope` 由协议测试固定“越权与不存在共用安全信封”的契约，也保留。
- H3 新增 `scripts/validate-unused-exports.mjs`：扫描 `runtime-ts/packages` 与 `runtime-ts/apps` 的生产定义（`export` 的函数、类、常量、类型、接口、枚举），在仓内代码（含测试与脚本）中查找引用。重导出语句不算引用，声明文件不参与扫描，测试文件中的定义不作为检查对象。判定保守：同名标识符出现在其他文件即视为引用，因此只会漏报、不会误报。白名单当前为空，失效项同样失败。接入 `pnpm check`；CI 的 `check:clean-workspace` 已经调用 `pnpm check`，不需要另加步骤。
- 验证：`corepack pnpm build`、`typecheck`、`biome format`/`lint`（仅既有警告）、`deps:check`、`unused-exports:check`、`api:openapi:check` 通过；`tests/unused-exports.test.ts`、`tests/workspace-dependencies.test.ts`、`tests/domain`、`tests/protocol` 通过。全量 `vitest run` 为 360 个文件、3959 个用例通过（3 跳过）。
- 仍需决定或后续处理：`domain/README.md` 删除了“Sandbox 厂商实例 ID 首次绑定后不可替换”的领域声明，该规则的实际执行位置需在持久化层核对，之后再补回权威文档；H2、H4、H5 按任务池分批推进。

## 第三轮扫描批次一：死协议契约、死恢复协调器与台账修正（2026-12-05）

- 以 `origin/main@65df5d8a` 为基线，依据第三轮只读扫描报告的 S2、S6 与 P3 执行。删除 `dto.ts` 中的 `UserDtoSchema`、`TenantDtoSchema`、`MembershipDtoSchema`、`WorkspaceRevisionDtoSchema`、`ResourceVersionDtoSchema` 及对应类型，删除 `createNotFoundEnvelope`。`not_found` 失败类型仍由生产 `createErrorEnvelope` 发出，协议测试改为直接固定其对外形状，替代原先的包装函数断言。
- 删除 agent-worker 的 `waiting-recovery.ts`，包括 `coordinateWaitingRecovery`、`WaitingRecoveryStorePort` 与只为二者存在的类型。`decideWaitingRecovery` 及其输入输出类型移至 `apps/agent-worker/src/testing/waiting-recovery-oracle.ts`，仅作集成测试的期望值；`index.ts` 不再 `export *` 该模块。生产恢复路径（`packages/persistence` 的 `pg-waiting-recovery` 与 `run-execution` 入口）不导入该模块，行为不变。
- 报告把 `admin-control.ts` 的四个符号列为零引用，核对后保留：`RuntimeSettingsConfigurationDtoSchema` 是 `SaveRuntimeSettingsConfigurationRequestSchema`（admin-control-api 的保存路由）的组成部分；`RuntimeStatisticsDtoSchema` 是 `AdminControlOverviewDtoSchema`（概览路由）的组成部分；`PlatformUserSummaryDtoSchema` 与 `PlatformUserPageDtoSchema` 是平台用户路由成功信封的组成部分。这些是传递引用，删除定义会破坏生产 schema。
- 台账：H5 标为完成（[PR #222](https://github.com/hooxing/hoox/pull/222)）；F03、F06、F09 按主人 2026-12-05 的决定标为不实施，F05 标为维持现状。D02 同日由主人决定先不拆持久化包与 Worker 进程，标为不实施；出现真实隔离或扩容需求时再重新评估。

## 第三轮批次三：同包纯函数与沙箱环境双源（R3-S5／R3-环境，2026-12-05）

- 以 `origin/main@ed8068b8`（含 PR #227）为基线。`shellSingleQuote` 的 Worker 两份副本合并到 `apps/agent-worker/src/shell-quote.ts`，并新增经 `sh -c` 回显验证的单元测试（空串、单引号、换行与元字符）。`normalizedOptionalText` 的两份副本合并到 `packages/sandbox/src/env-text.ts`。
- 环境双源：包内 `cubeConfigFromEnv`、`tencentAgsConfigFromEnv` 生产零调用，且与 Worker 入口语义不同（包内会裁剪空白，入口拒绝空白；入口的 AGS TTL 缺省 3600，包内无 TTL；必填性与诊断文案不同）。因此不让入口调用包内解析器，改由生产只保留 Worker 入口一套，包内读取迁入仅供冒烟的 `packages/sandbox/src/smoke-env.ts`（子路径 `@hoox/sandbox/smoke-env`），三处冒烟与 Scheduler 的 Cube 清理冒烟改用它。原包内 Tencent 解析器与其测试删除，其覆盖由 `smoke-env.test.ts` 与 Worker 入口测试承担。
- 补充入口等价测试：AGS TTL 缺省 3600 与显式覆盖，`CUBESANDBOX_API_KEY` 空白值失败关闭。
- Scheduler 入口原本也独立声明 `TENCENT_AGS_API_KEY`、`TENCENT_AGS_DOMAIN` 与 `CUBESANDBOX_API_KEY`。现与 Worker 共用 `@hoox/process-runtime` 的 `sandbox-credential-environment.ts`：AGS 凭据字段与 Cube API key 的类型、秘密标记与长度上限来自同一定义；Cube key 的上限仍按进程保留（Worker 4096、Scheduler 8192），必填性、默认值与诊断由各进程装配决定。冒烟仍是第二读取者，因为包不能导入应用入口；它在文件头已注明。
- 验证：见 PR 描述与 CI；本地执行格式、lint、构建、类型检查及相关 Vitest 套件。

## 第三轮批次四：宿主进程边界门禁与小残留（2026-12-05）

- 以 `origin/main@52ff00ab` 为基线，依据第三轮扫描第五节（tool-router 边界门禁、`probeMcpServer`）与 PR #232 复审非阻断清单执行。
- 边界门禁：`scripts/validate-workspace-dependencies.mjs` 的 `hostProcessModules` 规则禁止应用与共享包的非测试源码直接导入 `child_process`。白名单为 `runtime-ts/packages/tool-router`、`runtime-ts/apps/admin-web/build-info.ts`（仅 `vite.config.ts` 构建期调用）与 `runtime-ts/packages/sdk/scripts/generate-types.mjs`（构建期生成类型），每项写明理由。扫描范围由 TS 扩展名扩到 `.js`、`.mjs`、`.cjs`；纳入后的构建脚本未发现未声明依赖。测试文件与 `testing/` 不受约束。覆盖范围不含 `require` 与 `createRequire`。
- `packages/tool-router` 的 `probeMcpServer` 薄包装已删除。核实：仓内生产源码无调用，仅 `mcp-client.test.ts` 使用。两处测试改用其包装的内部真实入口 `probeMcpServerReport`，分别断言工具被接受，以及 Schema 拒绝原因含 `MCP_SCHEMA_REJECTED`。
- PR #232 复审残留：
  - trajectory-web 内嵌脚本的 401 文案由“请先在同源工作台登录 Demo 管理员账号”改为“轨迹服务本身不校验会话，收到 401 说明前置网关拒绝了请求，请检查网关的鉴权配置”。服务端代码确认不做鉴权、不返回 401，文案描述与实现一致；`server.test.ts` 锁定旧文案不再出现。
  - `docs/maintainers/diagnostics.md` 删除“数据运营页显示打开内部轨迹链接”的声明。`admin-web` 源码中无该链接，只有未被引用的 `trajectory-viewer-link` 样式；文档改为说明管理 Web 没有入口，需手动打开默认地址。
  - `tests/browser-session-isolation.test.tsx` 补“用户端登录不改变已存在的后台会话”用例，覆盖反向方向。跨标签页 `storage` 事件同步未补，仍只有推断，不作为契约宣称。
- 台账：报告中 H5 的“待开工”残留在 `origin/main` 上已改为完成，本批不再改动。
## 第三轮批次二：零引用门禁补强（R3-S1，2026-12-05）

- 以 `origin/main@616bc402` 为基线开工；合并前 #233（删除 Agent 发布链）与 #234（删除成员规则与 createTeamTenant）先后合并，rebase 后门禁按白名单失效规则报告 13 项，已移除。
- 门禁改为 TypeScript AST 解析的引用图：导入绑定须真正被使用，经包入口与 barrel 的 `export *` 解析回定义；命名空间导入按成员计，`import("…").Name` 只计具名导出，动态 `import()` 与整体持有命名空间的生产文件保守地视为使用全部导出。规则二仅适用于 `domain` 与 `protocol`：不能由生产根到达、且只被测试文件或不可达代码引用即失败。其他包仍只要求存在引用。持久层暂不纳入规则二，其导出多为测试夹具，需单独评估。
- 删除：protocol 中 24 个无引用的 `*Dto` 类型别名，`CreateAgentDefinitionRequestSchema` 及其两处测试断言（无任何路由使用），`agent-worker` 与 `scheduler` 入口中无引用的 `serviceName`。
- 白名单初始 23 项，每项写明理由；#233、#234 合并后剩余 10 项。标注“需核对”的授权相关项：工作区写入租约（`acquire/renew/release/expireWorkspaceLease`、`prepareWorkspaceRevision`）、平台角色（`SkillPlatformRoleSchema`、`SkillPlatformRole`）。测试接缝：`EXTERNAL_TOOL_LIMITS`。契约：`EvaluationCaseFileCommitHeadersSchema`（测试断言 commit 必须有幂等键，而生产 `importCaseFile` 路由使用可选幂等键的 `CaseFileHeaders`，两者不一致，需后续统一）。公开 SDK：`ErrorEnvelope`。
- 测试：`tests/unused-exports.test.ts` 覆盖仅测试引用失败、同名碰撞仍失败、barrel 与命名空间解析、类型导入、死代码链、白名单放行与失效、缺少理由失败；仓库全量扫描用例放宽为 60 秒（全仓解析 AST，并行全量测试时超过默认 5 秒）。
- 门禁读取 `packages/*` 与 `apps/*` 的 `package.json` 解析裸包名，`types` 指向 `dist` 时优先回退到同名 `src`，结果不依赖本地是否已构建。
- 验证：见 PR 描述；`typecheck`、`unused-exports:check`、`deps:check`、`format:check`、`lint` 与 `tests/unused-exports.test.ts` 通过。
