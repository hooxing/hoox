# 架构治理任务池

状态：进行中。此页是实施顺序和候选清单，不是当前契约；当前事实见[地图](MAP.md)，证据见[熵审计](ENTROPY.md)。估算使用相对值，不承诺工期。每批开工前在对应条目回答以下五项；不能证明价值的条目标记「价值不明」，保留但不实施。

1. 解决谁的什么问题？
2. 有什么缺陷、重复修改或真实调用方作为依据？
3. 改动量、风险和长期维护的代价是什么？
4. 有没有更省的办法？
5. 不做会怎样？

| ID／状态 | 问题及真实调用方 | 备选 → 选定及理由 | 风险／价值与成本 |
| --- | --- | --- | --- |
| R6-门禁与清理 · 完成（第六轮批次三） | `validate-unused-exports.mjs` 将所有非导出顶层声明无条件作根，使死导出类的私有辅助函数反向保活 5 个公开导出；规则二未覆盖 `runtime-ts/packages/` 内非公开定义；脚本残留未用辅助；`apps/api` 残留无引用依赖 `@hoox/tool-router`、`jose`，`packages/chat-ui` 残留 `@hoox/ui-theme`；`TASKS.md` 存在重复的 `H4 · 待开工` 与已完成的 `R5-待决` | 只修私有根／同步将规则二扩至全部共享包非公开定义 → 后者（排除仅经 `/testing`、`/smoke-env` 导出的定义，应用内部导出维持规则一）；`PgResourcePromotionRepository` 及其 5 项公开导出暂入白名单待主人决定（D-6.1）；4 项包内测试接缝写明理由入白名单；暴露的单调用方冒烟辅助 `packages/sandbox/src/env-text.ts` 内联至 `smoke-env.ts` 后删除；删除 3 项无引用依赖并同步 `pnpm-lock.yaml`；清理台账过期行 | 门禁更严且堵住私有根盲区；无生产运行行为变化；S–M／低，详见下方五问与[进展记录](PROGRESS.md#第六轮批次三零引用导出门禁私有根修复与残余死依赖清理2026-12-05) |
| R6-D1 遗留清理 · 完成（第六轮批次二） | D-1 删除后残留的 Run 提交空转查询（`settleWorkspaceArtifactIntents`）、Scheduler 零生产调用的派发（`RunDispatchScheduler`）、Worker 校验器（`FailClosedWorkspaceRevisionVerifier`）、Playground 桩（`playground-mocks`）及 Cube 单 Provider 兼容解析器（`CubeSandboxCleanupResolver`、`CubeThreadSandboxLifecycleResolver`）与对应死测试 | 删除；Cube 解析器的冒烟与测试改用多 Provider 路由器；`artifact.published` 公开契约与 `PgResourcePromotionRepository` 另列待决，不在本批 | 无生产路径变化；Run 提交不再查询空表，也不再获取仅为该查询读取的云盘功能共享锁；S／低。详见[进展记录](PROGRESS.md#第六轮批次二清理-d-1-遗留空转路径与非公开入口死模块2026-12-05) |
| R6-错误边界 · 完成（批次一） | SDK 客户端工具会重放提交未知的结果，CLI 会重试同类响应；Skill Center 关闭错报依赖不可用；管理路由按路径漏接持久层错误 | 保留端口原始功能开关和提交未知信号，在 HTTP 边界统一归类；客户端优先尊重显式不重试，不新增包依赖或迁移 | 覆盖仓储 COMMIT 断连、真实 Skill 安装开关路由与客户端写入重试路径。详见[进展记录](PROGRESS.md#第六轮批次一错误边界与重试语义2026-12-05) |
| R5-持久层瞬态错误 · 完成（批次三及跟进） | PostgreSQL 瞬态错误需统一映射；提交结果未知不得误报可重试；权限消费重试可能放大等待 | 瞬态错误由 `mapPersistenceError` 单源映射；COMMIT 未知独立映射为 `OUTCOME_UNKNOWN`，读回为空仍保留未知语义；公开及管理 API 回 HTTP 500、`TRANSACTION_OUTCOME_UNKNOWN`、`retryable: false`；权限消费最多两次 10 秒截止事务，含 SERIALIZABLE 冲突重试 | 瞬态故障维持 503 可重试，提交未知必须先查询结果、禁止自动重试；OpenAPI 与当前 API 说明同步。详见[进展记录](PROGRESS.md#第五轮批次三及跟进提交结果未知与权限消费重试边界2026-12-05) |
| Agent 恢复 · 后端完成 | 管理者撤销当前 Revision 后，普通发布仍能意外使 Agent 上线；仅单测使用的领域状态机与真实发布规则不一致 | 禁止恢复／保留普通发布恢复／独立恢复 → 独立恢复，持久层统一状态转移和版本栅栏，删除无运行调用方的领域状态机 | 发布兼容边界收紧，追加迁移支持单独审计；后台界面独立交付。见[生命周期约束](agent-definition.md#发布与评测参考) |
| H1 · 完成（第二轮批次一） | 扫描发现 Plan、Artifact、Sandbox 领域工厂与转换、协议 schema、protocol-mapper 导出无运行路径；文档把 Plan／Sandbox 规则描述为领域事实 | 只去导出／删除定义并同步文档 → 删除定义，去掉不再存在的导出、barrel 转发与文档描述；被测试引用的死代码连同对应测试一起删除 | 无运行路径，行为不变；低／中 |
| H3 · 完成（第二轮批次一） | 零引用导出没有门禁，死代码会重新积累 | 引入 knip／自研窄检查 → 仓内自研 `validate-unused-exports.mjs`，接入 `pnpm check`（CI 经 `check:clean-workspace` 执行）；白名单为空，失效项失败 | 误报由白名单处理；低／中 |
| H2 · 完成（第二轮批次二） | 后台 `model-providers`、`memory-providers` 草稿 POST 无 UI 调用，却仍接受带凭据的请求体 | 保留旧接口／删除两条路由与两个客户端方法 → 删除两条 POST 路由与 admin-web 两个客户端方法（主人已批准，对外能力移除）；控制面服务与持久层草稿方法保留，供集成测试与既有内部调用 | 权限面与兼容性；S／中 |
| H5 · 完成（第二轮批次四，收尾见[进展记录](PROGRESS.md)） | 附件事实段有两套解析器（资源恢复宽松、模型投影严格），marker 演进会分叉 | 合并为一套／保留两种策略的单源解析 → 保留 `strict`／`lenient` 两种策略的单源解析，Worker 探测经 `listItemsOnly` 选项接入 | 模型可见字节必须不变；M／中 |
| 第四轮 D-a／D-b · 完成 | 退役 Blob 的迟到写入缺少清扫消费者，模型原始请求诊断缺少到期清理 | 接入 Scheduler 的周期任务，墓碑永久保留，原始请求按固定到期时间清理；生产诊断默认关闭，启用后须持续验证保留任务心跳 | 运行与部署约束见[诊断配置](../reference/configuration.md#诊断)，验证见[进展记录](PROGRESS.md) |
| R3-S5 · 完成（第三轮批次三） | 同包逐字相同的纯函数：`shellSingleQuote` 在 Worker 材料化器与资源探测各一份，`normalizedOptionalText` 在 sandbox 的 Cube 与 E2B 配置各一份 | 保留两份／抽同包模块 → `shellSingleQuote` 抽到 `shell-quote.ts` 并补 `sh` 回显测试；`normalizedOptionalText` 抽到 `env-text.ts`，E2B 与冒烟共用 | 注入面单点、行为不变；低／低 |
| R3-环境 · 完成（第三轮批次三） | 腾讯云 AGS 与 CUBESANDBOX 键在包内解析器和 Worker 入口各有一套，包内解析器生产零调用 | 让入口复用包内解析器 → 不采用，两套语义不同（入口不裁剪、按启用 Provider 条件必填、TTL 缺省 3600、诊断文案不同）；改为生产只留入口一套，包内读取移入仅冒烟使用的 `smoke-env.ts`，生产不导入 | 生产行为不变；低／低，详见下方五问 |
| R3-边界 · 完成（第三轮批次四） | 宿主机命令边界只靠人工审查：`tool-router` 是唯一允许执行宿主命令的包，但 `apps`／`packages` 的 `child_process` 导入没有门禁（当前无违规） | 保持人工检查／在 `deps:check` 加禁用清单 → 后者；非测试源码（含 `.js`、`.mjs`、`.cjs`）禁止直接导入 `child_process`，白名单三项各写理由：`tool-router`、`build-info.ts`、`generate-types.mjs` | 只覆盖静态导入与字面量动态导入，`require` 与 `createRequire` 不在覆盖范围；低／低，详见 [仓库地图](repository-map.md) |
| R3-残留 · 完成（第三轮批次四） | `probeMcpServer` 在 tool-router 生产零调用，仅测试经它断言；PR #232 复审指出 trajectory 401 文案指向已拆分的同源工作台、诊断文档声明一个不存在的“打开内部轨迹”入口、用户端登录方向缺契约测试 | 保留薄包装／删除，测试改用内部真实入口 `probeMcpServerReport` → 删除；401 文案改为准确描述（查看器不做会话校验，401 只能来自前置网关）；诊断文档改为无入口、需手动打开；补“用户端登录不改变后台会话”测试 | 无生产行为变化；低／低，详见[进展记录](PROGRESS.md#第三轮批次四宿主进程边界门禁与小残留2026-12-05) |
| R3-S1 · 完成（第三轮批次二） | 零引用门禁把测试引用计为使用，领域与协议包的导出大量只被测试保活；按标识符计数，同名方法（如 admin-web 的 `deactivate`）会放行无导入的领域函数 | 保留计数／改为 TypeScript 导入解析的引用图并以生产根判定可达 → 后者；领域与协议包新增“只被测试引用即失败”规则；删除无调用的 Dto 别名、死 schema 与两处 `serviceName`，授权与租约规则进白名单并标注需核对 | 门禁更严，误报由白名单与解析覆盖；低－中／中，详见下方五问 |
| S1-契约 · 完成（第三轮批次五） | `EvaluationCaseFileCommitHeadersSchema` 要求 commit 请求头带 `idempotency-key`（仅测试断言），生产 `importCaseFile` 路由的幂等键可选，二者不一致 | 统一为生产必填：commit 模式在 onRequest 以 `requireIdempotencyKey` 守卫，缺失或非法返回 400，预检不要求；主人已许可破坏性变更（无部署） | 对外行为收紧（commit 无幂等键由落库后失败改为 400）；中／低，详见[进展记录](PROGRESS.md#第三轮批次五评测导入幂等键与持久层公开入口门禁2026-12-05) |
| R5-D1 · 完成（第五轮，主人决定） | 旧版交付物发布（`ArtifactDeliveryService`、`PgArtifactDeliveryRepository`、`ArtifactPublicationPort`）与旧版资源库（`ResourceLibraryService`、游标编解码、晋升能力注册表）生产零构造，仅旧单测与集成测试使用；线上已切至 `SimpleArtifactDeliveryService` 与资源文件系统 | 保留并登记白名单／删除 → 主人决定删除旧实现及只为其存在的测试；`safeDownloadName` 与 `normalizeSearchQuery` 迁入独立模块后保留，`PgResourceCatalog`、资源文件系统、历史文件与上传不变。需要时从 Git 历史找回 | 无生产行为变化；M／低，详见[进展记录](PROGRESS.md#第五轮-d-1删除旧版交付物发布与资源库服务2026-12-05) |
| R4-外部工具旧注册表 · 完成（第四轮批次一） | `PgExternalToolRegistry` 与 `getAdminProjection` 生产零调用，仅旧单元测试与集成夹具使用；旧投影返回 `credentialRef`，与管理路径“只投影 configured”的契约相反 | 保留夹具／删除 → 删除类、`ExternalToolAdminProjection` 与其单元测试；集成夹具改走生产 `PgExternalToolAdminRepository` 批次撤销，版本写入复用 `insertExternalToolVersion`；撤销锁断言新增于 `pg-external-tool-admin.test.ts`，其余断言由既有集成用例覆盖 | 无运行影响；S／低，详见[进展记录](PROGRESS.md#第四轮批次一可直接安全实施的四项2026-12-05) |
| R4-Skill 快照包装 · 完成（第四轮批次一） | `readRunSkillSnapshot` 生产零调用；报告称“包括测试”不准确，两个集成测试文件用它断言租户隔离，且该包装丢弃 `explicitSkillDisabled` | 删除包装，测试改用 `readRunSkillSnapshotForExecution(...).skills` → 删除；断言语义不变 | 无行为变化；S／极低 |
| R4-平台角色 · 完成（第四轮批次一） | 持久层 `requireRole` 与 admin-web 角色类型各自写死 `publisher／reviewer／admin`，协议 `SkillPlatformRole` 无生产引用 | 持久层权限判定与 admin-web 角色类型改用 `SkillPlatformRole`；前端需要该类型，schema 保留（类型由其推导）；门禁白名单两项移除 | 无行为变化；S–M／低 |
| R5-门禁对齐 · 完成（第五轮批次四，含 D-3） | 本地 `pnpm check` 遗漏 CI `engineering-checks` 独立运行的 `api:openapi:check`、`check:integration-suites`、`config:check:production`，且缺 Docker 的本机直接因 `docker compose` 失败；`validate-toolchain-versions.mjs` 只扫描 `ci.yml` 且未校验 PostgreSQL 镜像版本；CI（16.10）、Demo（17.6）与本地／Quickstart（17.12）存在 PostgreSQL 版本三方分裂 | 两套清单分开维护／收口到 `pnpm check` 统一入口，CI `engineering-checks` 经 `pnpm check:clean-workspace` 复用并只追加联网的 `security:audit:production`；`config:check` 在非 CI 且缺 Docker／Compose v2 时明确提示跳过（CI 失败关闭）；主人批准 D-3 将 CI、Demo、本地开发与 Quickstart 统一固定为 `postgres:17.12-alpine`（Demo 17.6→17.12 为小版本原地升级，复用现有数据卷，不改已执行迁移）；工具链检查扩至全部 `.github/workflows/*.yml`、全部 Compose 配置与脚本中的 PostgreSQL 镜像一致性 | 无应用行为变化，CI 与 Demo 数据库小版本对齐；S／低，详见下方五问与[进展记录](PROGRESS.md#第五轮批次四本地-pnpm-check-与-ci-门禁对齐工作流与-postgresql-版本统一2026-12-05) |
| R5-Skill 命名空间错误映射 · 完成（第五轮批次二） | `skill-namespace-routes.ts` 把 `DEPENDENCY_UNAVAILABLE` 返回的 503 与 Fastify 校验、JSON 解析、正文过大错误、`LIMIT_EXCEEDED` 统一报为 `500 INTERNAL_ERROR`（`retryable: false`），5 条路由未声明 503 响应 Schema；第 93 行角色仍为 `Type.String()` | 逐条补映射与 Schema／抽统一错误表 → 503 映射为 `dependency_unavailable`，请求类错误映射为 400，`LIMIT_EXCEEDED` 映射为 400，5 条路由补 503 Schema，角色改用 `SkillPlatformRoleSchema`；持久层错误映射不在本条范围内 | 客户端可见状态码变化（500 → 400／503）；S／极低 |
| R5-四进程启动与日志基线 · 完成（第五轮批次二） | `admin-control-api` 入口裸调启动、无 `try/catch`、无 `onShutdownFailure`、不校验就绪；其余三进程各自复制启动模板；`EnvironmentConfigurationError` 的脱敏 CODE:KEY 只有 scheduler 输出；API 开发入口缺 `RUNTIME_ENV` 守卫；后台 Fastify 日志缺 `set-cookie` 脱敏与北京时间戳；评测路由错误不写脱敏 warn；Scheduler Sandbox 轮询吞错 | 四份复制改为 `@hoox/process-runtime` 的 `runServiceProcessMain`、`describeServiceStartupFailure`、`describeRedactedStartupError`，日志常量与北京时间戳迁入 `process-runtime/logging.ts`；各入口仅保留自身的配置选择与容忍的就绪检查 | 启动失败与日志输出的文案保持原有前缀；S–M／低 |
| R5-PR #247 复审跟进 · 完成（第五轮跟进） | 复审指出：不支持的 Content-Type 与不一致的 Content-Length 在命名空间路由被报为 500；`LIMIT_EXCEEDED` 映射在命名空间路由不可达，三个入口对其映射为 409（API）与 400（Skill 管理 API、命名空间）；`FASTIFY_LOG_REDACT_PATHS` 在 Fastify 5.12 默认序列化器下不生效；空失败清单可被当作可容忍未就绪；API 与 Worker 入口缺入口级测试 | 不支持媒体类型返回 415，Content-Length 不一致返回 400；命名空间路由删除不可达的 LIMIT 映射；日志常量注释改为兜底说明；就绪判定把空失败清单视为阻断；补入口与 API 开发守卫测试 | API 与 Skill 管理 API 的 LIMIT 映射仍不一致，本条不改其公开行为，待主人决定 | S／低 |
| R5-控制面查询收口 · 完成（第五轮） | `AdminControlConsole` 在 `useEffect` 内手工执行 `fetchQuery({ staleTime: 0 })` 并复制进 6 份 `useState`，`identity` 绕过 React Query；用户搜索会清空 `items` 并重拉 `overview`，操作后 `invalidateQueries` 与 `refresh()` 造成二次拉取 | 改用标准 `useQuery`（含 `identity` 视图）并删除 6 份本地状态与手动序号守卫；`users` 搜索以 `keepPreviousData` 保留当前列表且不启用 `overview`；各操作仅按受影响键组 `invalidateQueries`，手动刷新只重拉当前视图激活查询 | 外观与文案零变化，已以前后截图核验；S–M／低，详见下方五问与[进展记录](PROGRESS.md#第五轮后台控制面-react-query-状态与请求收口2026-12-05) |
| S1-规则二范围 · 完成（第三轮批次五） | 零引用门禁规则二只覆盖 `domain` 与 `protocol`；持久层公开入口的导出仅被测试引用时不会失败 | 扩入全部持久层导出／仅扩入公开入口导出链 → 后者；命中 13 项，本批零删除，全部进白名单并写明理由（测试接缝、契约、需核对的数据保留与凭据项） | 门禁更严，白名单新增 13 项须逐项核对；中／中，详见[进展记录](PROGRESS.md#第三轮批次五评测导入幂等键与持久层公开入口门禁2026-12-05) |
| R5-规则二 · 完成（第五轮批次一） | 零引用门禁规则二只覆盖领域、协议与持久层公开入口；其余共享包公开入口中仅被测试保活的导出不会失败，死生产子系统因此积累 | 保留范围／扩至全部 `@hoox/*` 公开入口 → 后者，排除 `/testing` 与 `/smoke-env`；命中 51 项，可删项已删，其余按性质进白名单 | 门禁更严、白名单需维护；无生产行为变化；低／中 |
| R5-死项 · 完成（第五轮批次一） | `installProcessSignalHandlers`、`usingSandbox`、`externalTargetConnection` 生产零调用；`e2bConfigFromEnv` 仍从根入口导出；`scripts/remove-vendor-dist.mjs`、`CUBESANDBOX_WEB_URL`、`DATABASE_DOCKER_URL`、`S3_DOCKER_ENDPOINT` 仓内无读取方 | 删除并同步测试／保留 → 删除；`e2bConfigFromEnv` 迁入 `@hoox/sandbox/smoke-env`；两个 Docker 端点键从环境契约、`.env.example` 与测试移除 | 无生产行为变化；低／低 |
| E01 · 完成 | `WorkspaceMaterializer`、`WorkspacePublisher` 各维护 Session 读取分类、当前 manifest 限额、可信 Scope 比对；Worker `workspace-runtime` 实际调用两入口 | 保持分开／基类／包内共享 → 用既有 `application-support` 统一三项规则，不上提业务流程；删除两边私有副本 | 用例覆盖 known/unknown、非法 Session、范围和历史策略；高／低 |
| E02 · 完成 | 依赖声明可形成未被具体禁边覆盖的环，影响 pnpm build/deploy 拓扑；`pnpm check` 与 CI 已调用 `deps:check` | 相信构建各自报错／引入依赖分析器／复用清单检查 → 最后一种，输出实际闭合路径；作用域限主 Workspace 运行依赖，测试边不按运行环处理 | 作用域和可选/对等字段须一致；高／低 |
| E03 · 完成 | Worker、Scheduler 进程入口用同一份部署输入却各自选择 Provider；空部署支持（`b92c1be0`）曾在两处同步修改，给部署维护者增加双份变更与验证 | 仅建一致性检查仍保留双份实现；直接删除任一处会失去进程校验；生成 schema 范围过大 → 复用现有 `@hoox/sandbox` 包归并选择规则，凭据留在各进程。不做则未来同一配置可能被两进程不同解读 | 两个调用点加纯解析器和测试，无新依赖；风险是默认值、诊断或列表顺序漂移；中／低 |
| E03b · 完成 | API 与 Worker 生产入口以同一组 `DEV_AUTH_*` 拒绝复制的开发身份配置 | `process-runtime` 持有共同键及拒绝规则；仅 API 追加 Demo 键，保留各入口的调用时机 | 不改配置 Schema、空值拒绝或诊断，详见下方五问 |
| E03c · 完成 | #179 复审用等价副本替换共享 Provider 选择，已有行为测试仍通过；Scheduler 默认项不在列表的进程级覆盖缺失 | 不跟进／加静态规则／用调用点契约 → 捕获两个入口绕过选择器或丢弃选择结果，补 Scheduler 真实诊断 | 无运行改动；中／低，详见下方五问 |
| E04 · 完成 | Scheduler 的 Cleanup 与 Thread Sandbox 生命周期轮询重复维护单飞、定时和排空规则，生产装配同时执行两者 | 仅加契约测试／上提通用轮询／Scheduler 内共享 → 选最后一项并测两个入口；持久意图、诊断与远端栅栏仍各自拥有 | 风险是时序、重入与关停；中／低，详见下方五问 |
| E05 · 价值不明 | Cube、E2B 和少数 Node 调用方各有三行 Promise 等待；协调预算、取消规则并不共用 | 改用 `node:timers/promises`／保留 → 无漂移证据，不为去掉几行改动时序敏感路径 | 暂不改，详见下方五问 |
| E06 · 完成 | API 授权、空间选择、上传、SSE 与后台认证、幂等需要保留原始头及重复值 | 共用 `process-runtime` 无框架读取器；H4 进一步统一幂等格式和必需校验，并统一拒绝重复 Authorization | 调用方仍映射本地错误类型；重复 Authorization 明确返回 400，见 H4 与进展记录 |
| E07 · 完成 | `pg-run-dispatch`、`pg-thread-input` 都将相同 Run 投影恢复为领域对象 | 真实 PostgreSQL 往返基线通过后，两者改用现有 `mapRun`；输入回执时间仍有本地校验 | 保留 SQL、空值、状态和重放；见下方五问 |
| E08 · 关闭（价值不明） | `trajectory`、`domain` 等类型回边不进入运行时；其它组见[循环清单](MAP.md#依赖图与循环) | 保留类型归属；#176 交叉处也没有证明类型回边妨碍真实修改 | 不为消除统计环搬接口，详见下方五问 |
| E09 · 完成 | 私有 Workspace 包 `@hoox/protocol` 的根入口曾导出评测夹具，消费者只有本包契约测试和 3 个管理端测试文件 | 主人批准迁移到 `@hoox/protocol/testing`，不留根导出别名 | 契约测试禁止根入口重新导出夹具；详见下方五问 |
| E10 · 完成 | M4 与夜间 Blob 原各自启动同一套固定摘要的 SeaweedFS S3 夹具；套件覆盖已由 #172 清单管理 | 保留内联／合并 Job／仅共用启动脚本 → 归并容器、专用 Bucket 和就绪探针；套件、数据库角色与 Demo 流程不动 | 两个 GitHub Linux Runner 实际调用；风险在启动顺序和失败退出；中／低，详见下方五问 |
| E11 · 完成（#176 后端叠栈复核） | 扫描后台、API、身份投影、Worker 功能策略和邀请的重复实现及依赖方向 | 团队及邀请仓储共享功能停用异常的等价映射；其余不同语义保留，仅登记已证实候选 | 不改角色、SQL、事务栅栏或公开策略，详见下方五问 |
| E12 · 价值不明（前端分片） | 两 Web 开发代理（`apps/web`、`apps/admin-web` 的 `vite.config.ts`）各存一份内部 API 放行门控与安装来源标记；生产由 nginx 独立门控，代理只服务本地开发与 preview | 保留两份并沿用现有代理行为测试／跨应用共享文件或新建包 → 保留，不建包；依据与代价见下方五问 | 不改应用源码、测试或依赖；低／低 |
| E13 · 完成 | 既有外部工具单版本适配器与生产 MCP 批量发布分别写入版本和凭据；HTTP 方法接入时恢复了重复 SQL | 只测一致性／删除单版本入口／复用既有写入 → 复用包内写入、删除内联 SQL，两个事务与授权边界不变 | HTTP 方法、MCP 空方法、凭据回滚和回执重放需等价；中／低，详见下方五问 |
| E14 · 完成 | 0052 前的活动绑定仍可让旧 Revision 预检返回 `block`；管理端发布不读它 | 只改告警／固定返回兼容空结果／移除接口及数据 → 固定兼容响应，删除预检判定与证据查询 | 不改路由、Schema、权限、迁移或数据；中／低，详见下方五问 |
| E15 · 不实施（兼容边界） | `pnpm dev:up` 和进程入口对同一开发 `.env` 使用不同语法 | 保留启动器旧规则；Node 解析会截断未加引号值中的 `#`，兼容层又需识别旧语法 | 不要求修改已有 `.env`；补首键 BOM 与字面 `#` 回归测试 |
| E16 · 完成 | Persistence、Artifact 与 Worker 状态仓储重复读取 PG 错误码和格式化时间 | Worker 使用现有严格及转换型 SQLSTATE 帮助函数和 UTC 转换；差异化冲突、重试和错误分支不合并 | 已移除叠栈临时例外；保留失败语义 |
| E17 · 完成（媒体类型保留差异） | Resource 三处 ID 校验相同，上传和外部结果的媒体类型规则分叉 | 合并 ID；先验证媒体类型长度与失败语义，对外行为不一致则保留 | 不改变已有上传和资源结果契约 |
| E21 · 完成 | API、Worker、Scheduler 与 Admin Control API 声明同一组 S3 字段 | 共用字段由 `@hoox/process-runtime` 管理；进程保留专用字段和装配，契约扫描运行时源码 | 保持必填性、秘密标记、诊断及可选默认，详见下方五问 |
| E22 · 完成 | API 游标、Identity、Persistence、Resource 和 Tool Router 重复实现等长字节比较 | 各自保留／复用 Identity 的 API Key 专用函数／复用已有共同依赖 → `@hoox/domain` 持有通用字节比较 | 只替换等价比较，保留 JWT 补零的例外调用点；本地口令比较于 H5 收尾批次改用共享函数 |
| F01 · 完成（前端分片） | 管理端 `formatTimestamp` 与 `formatAgentTimestamp` 语义相同但各有一份实现 | 保留两份／统一到 `format-time.ts` → 统一，删除两份旧定义并迁移 7 个调用方；[PR #178](https://github.com/hooxing/hoox/pull/178) | 外观零变化，行为基线与防回归契约测试覆盖；低/低 |
| F02 · 完成（前端分片） | 管理端 5 个文件各自抄写的 `AdminApiError` 判定与“操作未完成”文案 | 保留各页／统一到 `admin-error-message.ts` → 统一，`external-tool-forms` 保留 400 专用文案；[PR #178](https://github.com/hooxing/hoox/pull/178) | 用户文案不变；低/低 |
| F03 · 不实施（主人 2026-12-05 决定维持现状；前端分片） | 管理端日期格式化语义不一致：缺失值有的显示“尚无活动”，非法值有的显示“—”，有的原样返回 | 统一语义／保留各页 → 先决定统一语义；可见文字变化需设计确认 | 需设计稿；中/低 |
| F04 · 价值不明（前端分片） | 管理端 5 个 API 类各自做成功信封解析与“无法识别的数据”错误映射（`AdminControlApi`、`EvaluationRedesignApi`、`RunExplorerApi`、`IntegrationApi`、`api.ts`） | 各自保留／抽取共享解包函数 → 先补错误映射基线测试，再抽取，保留各类的错误子类与幂等逻辑；`AdminControlApi`/`EvaluationRedesignApi` 的幂等与重试路径不改 | 权限与幂等边界须等价；中/中 |
| F05 · 维持现状（主人 2026-12-05 决定；前端分片） | 安装与登录页 `admin-access.tsx` 的 `request` 与 API 类错误映射不同，文案面向首次登录 | 统一／保留 → 暂保留，待确认安装页文案是否允许统一 | 安全提示文案；低/低 |
| F06 · 不实施（主人 2026-12-05 决定维持现状；前端分片） | 后台 `formatBytes` 固定一位小数并显示 KiB／MiB；用户端 `formatArtifactSize` 显示 KB／MB，位数随大小变化 | 维持原样／统一可见契约 → 两者不等价；是否统一由设计确认，暂不建共享包 | 跨应用且改变文案，详见下方五问 |
| F07 · 完成（扫描结论，前端分片） | 用户端 `formatDate` 与管理端时间格式语义不同（只显示月日、非法值抛错）；`accountErrorMessage` 只有用户端一处定义，无同语义副本；两应用 knip 扫描得 27 个未用函数／常量导出（4 个定义后无引用）、28 个未用类型导出、3 个未用依赖，另有 2 个 knip 误报文件 | 逐项核对后不合并，无价值明确项，本批不改代码 → 候选分别记入 F09–F12 | 低/低，详见下方五问 |
| F08 · 完成（前端分片） | 团队、邀请、功能开关前端存在同语义重复：邀请失败码映射两处、团队邀请“生效中”筛选两处、个性化长度上限在团队页硬编码、功能开关失败关闭默认值三处、管理端五项开关名称两处、管理端 409 冲突判定两份；团队展示函数由账号菜单与邀请页依赖工作台组件模块 | 逐条核对真实调用方后，只做外观零变化的收口：新增 `team-display.tsx` 承载团队纯展示规则，`account-access`、邀请页改从它导入；抽取上述各处共享函数或常量，删除旧副本；死类型 `UserAppSettingsApiContract` 删除。未改 API 契约、认证与权限判定、可见文字及样式；候选登记为 F16–F20 | 行为基线与防回归契约测试已补；低/低，详见下方五问；[PR #220](https://github.com/hooxing/hoox/pull/220) |
| F16 · 价值不明（需设计稿，前端分片） | `TeamInvitePanel`（自 L190 起，生效中链接列表自 L489、邮箱列表自 L580）与 `TeamManagementDialog`（自 L1011 起，对应行结构约 L1490–1560）各渲染一份近似的“生效中邀请链接／邮箱邀请”行结构 | 保留两份／抽取行组件 → 保留；抽取会改变 DOM 结构与按钮顺序，需设计稿或视觉回归确认 | 中/中 |
| F17 · 价值不明（前端分片） | 剪贴板写入：用户端 `team-workspace.tsx` 的 `copyToClipboard` 返回布尔并驱动“已复制”，管理端 `user-app-settings.tsx` 与四个页面直接调用且静默失败，语义不同 | 保留各处／跨应用共享 → 保留；共享需要新的归属位置，本批不建包 | 低/低 |
| F18 · 价值不明（前端分片） | Skill 版本短号规则在用户端 `skill-center.tsx` 的 `displaySkillVersion` 与管理端 `skill-version-format.ts` 的 `formatSkillVersionLabel` 中逐行相同，仅空值降级不同（前者无空值分支） | 保留两份／抽到共享位置 → 保留；`@hoox/protocol` 不承载展示规则，建包不在本批范围 | 低/低 |
| F19 · 价值不明（前端分片） | 团队、邀请、功能开关相关导出中，`TeamInvitePanel`、`TeamInviteDialog`、`TeamSettingsTab`、`TeamCloudDriveSource`、`historyFileKey`、`HistoryFileListOptions`、`HistoryFileTask`、`SkillCenterDialogProps`、`AutomationCenterDialogProps`、`CustomOidcUpdateInput`、`DEFAULT_TEAM_POLICY`、`DEFAULT_ADMIN_USER_APP_FEATURES`、`USER_APP_FEATURE_CONFLICT_ERROR_CODE`、`SkillMetadataPrefill`、`SkillVersionLabelEntry`、`SkillSubmissionViewPageDto` 仅本文件或同模块内部使用；`CloudDrivePanel`、`CUSTOM_OIDC_CALLBACK_PATH`、`prefillFromSkillMarkdown`、`formatSkillVersionLabel` 仅测试引用 | 去掉导出／保留 → 保留，沿用 F10 判断：去 `export` 不影响运行或维护 | 低/低 |
| F20 · 价值不明（前端分片） | 团队错误码字符串（`FEATURE_DISABLED`、`TEAM_MEMBER_LIMIT_REACHED` 等）分散在 `team-display.tsx`、`team-invite-page.tsx`、`main.tsx`、`team-workspace.tsx` 的 `ApiError.code` 比较中 | 集中常量／保留字面量 → 保留；只改可读性，无漂移证据 | 低/低 |
| F09 · 不实施（主人 2026-12-05 决定维持现状；需设计稿，前端分片） | 同一 `RunStatus` 的可见文字在两应用不一致：管理端 `runStatusLabels` 为「运行中／等待回答／成功／失败」，用户端 `statusLabel` 为「执行中／等待输入／已完成／执行失败」 | 统一文案／保留各端 → 保留，待设计确认 | 可见文字变化需产品确认；低/低 |
| F10 · 完成（前端分片） | 管理端 `AgentPublishGateModal`（别名）、`formatBpsAsPercent`、`gateStateInfo` 与用户端 `canCreateThread` 在定义后无引用；其余约 23 个 knip 导出仍被本文件内部使用 | 删除或去掉导出／保留 → 删除 4 个死符号及其别名；23 个内部辅助保留原样（去导出无收益）；`AgentPublishModal` 本体仍被发布页引用，只删别名 | 外观与行为零变化，无测试或样式引用；低/低，详见下方五问 |
| F11 · 价值不明（前端分片） | `apps/web/package.json` 直接声明 `remark-parse`、`unified`、`@types/mdast`，web 源码不引用（由 `chat-ui` 持有） | 删除声明并更新锁文件／保留 → 保留；不影响包体与运行，只减少声明 | 锁文件变动大于收益；低/低 |
| F12 · 价值不明（前端分片） | 用户端 `formatDate` 对非法时间戳会抛 `RangeError`（管理端同类显示“—”）；`lastFileAt` 在服务端 DTO 受 IsoTimestampSchema 约束，客户端不做解析，未观察到故障 | 加兜底／不改 → 不改；若需防御，作为独立缺陷另开评估 | 仅在数据异常时崩溃，无已发生证据；低/低 |
| F13 · 完成 | 发布门槛已下线；服务端只剩旧阻断错误的类型和映射，没有发出路径 | 主人批准删除旧错误码，同步移除协议分支、客户端识别与文案、对应夹具 | 仍用 `409 CONFLICT` 报告真实发布冲突；评测只作参考，见[现状](agent-definition.md#发布与评测参考) |
| F14 · 完成（拆分会话键） | 独立核查 A：用户工作台与后台共用浏览器会话键 `hoox.auth-session.v2`，后台登录可写入缺 `profile` 的记录导致用户端掉线，用户端登出会删除后台会话 | 主人决定拆开：后台改用 `hoox.admin-session.v1`，只保存 `accessToken` 与 `expiresAt`；用户端保持原键与完整载荷。契约见 [Demo 当前拓扑](../operations/demo-cd.md#当前拓扑)，测试见 `tests/browser-session-isolation.test.tsx` | 破坏性变更：已登录的后台用户需重新登录一次，不迁移旧键；不改 API、令牌格式或服务端权限判定 |
| F15 · 完成 | 独立核查 F：管理端 Skill 元数据预填与申请详情的来源地址判定分叉 | 在既有 `skill-metadata.ts` 收口 HTTP(S)、凭据与长度规则，保持链接目标；与团队前端 PR #191 仅交叉 `app.tsx` 的迁移 | 不改样式、接口或配置；中／低，详见下方五问 |
| H4 · 完成（后台请求头与幂等键） | `admin-control-api`、Skill Admin 与 API 对 Authorization／Idempotency-Key 头的读取和格式校验分叉 | `process-runtime` 单一持有头读取、幂等键格式与必需校验；三 API 多值／缺失／畸形输入映射一致，skill service 复校验保留 | 可见变化：apps/api 受保护路由 Authorization 重复头及逗号单值 401→400；登录／登出等可选认证路由在这些无效头下改为 400；admin-control-api 受保护路由 401→400；Skill Admin 逗号单值 404→400（重复头原为 400）。详见[进展记录](PROGRESS.md#后台请求头与幂等键收口h42026-12-05) |
| H · 完成（附件下载名） | Artifact 服务与 API 各有一份规则，API 副本供交付物、历史文件及资源下载路由使用；Windows 保留名、emoji 边界与控制字符的结果不同 | 共用 `@hoox/artifact` 导出并删除 API 副本；沿用服务的保留名与截断规则，清理 Cc／Cf 而不拒绝下载 | 仅改变附件下载名；不改头编码与授权，见[下载与预览](workspace-and-files.md#下载与预览) |
| D05 · 完成 | 幂等、Revision／Snapshot、Tool Permit、历史恢复及诊断曾分别编码规范 JSON | 归并至 `@hoox/domain`；允许摘要破坏性切换，旧库保留业务数据并按证据分类迁移（#198） | [当前契约](persistence-and-database.md#规范-json-与摘要)及[验证记录](PROGRESS.md#d05统一规范-json-摘要2026-12-04) |

## 待主人确认

| ID／状态 | 问题及真实调用方 | 备选 → 当前选择 | 风险／价值与成本 |
| --- | --- | --- | --- |
| D01 · 待主人确认（需设计稿，前端分片） | 工作台和后台的组件统一若改变视觉、交互或空态，影响两侧真实用户 | 先保持现状／按新设计稿统一 → 保持现状，结构治理单独进行 | 产品与无障碍验收；中／高 |
| D02 · 不实施（主人决定先不拆，出现真实隔离／扩容需求再议） | 如拆 `persistence` 或 Worker 部署进程，需要迁移 Repository 消费方和协调边界 | 进程拆分／使用现有职责子入口 → 先使用子入口并遵守依赖方向；没有可验证收益不拆 | 发布、栅栏、回滚、安全边界；待估／高 |
| D03 · 分批实施 | 清理经盘点的旧入口、冗余兼容与空转契约；各批范围与验证见下方记录及[验证记录](PROGRESS.md) | 项目尚无部署、Demo 数据不重要，允许移除经确认的兼容层；保留现行能力、已执行迁移及历史数据 | 持久旧格式须单独追踪现行写入方；Demo 保留同拓扑回滚、迁移保护与首次安装 |
| C7 · 完成 | Web 回退可绕过回执且改变 steer／附件语义；旧连续性表不再有运行时消费者 | `/inputs` 是工作台唯一入口；公开 `/runs` 保留 FIFO follow-up；唯一执行路径固定为 V2，移除退役策略、anchor 与 profile 表，保留回填对账明细 | 每阶段 PR 与验证见[进展记录](PROGRESS.md)；迁移仅追加，未改已执行迁移 |
| D04 · 待主人确认 | 合并身份/权限门禁或改变诊断数据采集会影响 Tenant 数据的可见性 | 等价整理／改变授权或留存 → 只做验证过的等价整理 | 安全和隐私边界，产品确认与故障测试；待估／高 |
| D06 · 完成（第二轮批次五） | Agent 协作的领域函数（`domain/src/agents.ts`、`agent-turn.ts`）零运行路径，真实状态转换在 `persistence/src/pg-agent-control.ts` SQL 中，与 AGENTS「领域规则放在共享包」原则冲突 | 删除未接线的领域版本并改文档／让持久层调用领域转换 → 主人决定删除领域版本，以持久层 SQL 为唯一来源；文件与测试已删除，文档改为指向持久层 | 决定规则的真实来源；S／低 |
| D07 · 完成（第三轮批次一） | `domain` 中生产零引用的授权与 Agent 发布规则（团队角色变更、Agent 停用与撤销、API Key 有效性与元数据）与持久层 SQL 重复 | 删除领域版本，以持久层 SQL 为唯一来源 → 只删除已核对等价保护与集成测试的 5 个函数；Owner 撤销、租约与版本提交、Agent 发布、成员创建与团队命名等规则因等价不完整或夹具依赖暂留；成员创建与团队命名已由 D08 处理，其余缺口见[验证记录](PROGRESS.md) | 权限相关；S／低 |
| D08 · 完成（第三轮批次二）；个人租户 DB 约束不实施 | D07 暂留的领域成员规则：`identity.ts` 的 `createMembership`、`createTeamTenant`、`revokeMembership`、`revokeMembershipForTeamDissolution` 生产零引用；团队名称规则由 API 层与 DB CHECK 执行，领域版本无覆盖测试 | 删除四个生产零引用的领域函数及只为其存在的测试，以持久层 SQL 为唯一来源；团队名称补 API 与 DB 边界测试；团队 Owner 可互相移除或降级、只保护最后一名 Owner，维持持久层现状；工作区租约与 revision 领域函数因 `postgres-core` 夹具依赖暂不动。个人租户成员 DB 约束不实施：目前没有可达的错误写入路径，数据库强制需改表结构（方案 C：冗余租户与用户类型列并用复合外键，涉及 7 处生产插入与测试夹具），代价高于收益；出现新的个人租户成员写入路径时再做方案 C，触发器与 RLS 方案的阻塞见[验证记录](PROGRESS.md) | 删除路径无生产调用方，行为不变；S／低 |
| D09 · 完成（第四轮批次一，扫描报告 D-c） | `domain/src/content.ts` 的工作区写租约与版本提交函数（`acquire/renew/release/expireWorkspaceLease`、`prepareWorkspaceRevision`）与持久层 SQL 重复；生产零调用，但被测试替身与 `postgres-core` 夹具引用 | 删除领域版本，以持久层 SQL 为唯一来源 → 主人批准删除；替身与夹具改经 `rehydrateWorkspace`／新增的 `rehydrateWorkspaceRevision` 构造；补齐锁冲突、续期、释放、过期接管与版本提交前置条件的集成测试；白名单移除 5 项。恢复路径不直接核对租约到期记为低严重性、生产不可达的观察项（复审意见，不改代码；生产四元组由同一事务原子写入，若单表偏斜则恢复按复合栅栏整体回收，直接给 DELETE 加到期条件会留下孤儿租约）。验证记录见[PROGRESS](PROGRESS.md) | 授权相关；S－M／低（无生产行为变化） |
| D-2 · 完成（第五轮，主人决定） | 外部工具“未知结果重试对账”（`validateExternalToolRetry`、`ExternalToolUnknownCallReader`、`ExternalToolReconciliationPort` 与 `reconciliation` 端口）及旧会话恢复包装（`recoverSafePiSession`、`compareRecordedContextBudget`）生产零接线，仅测试使用 | 正式接入生产／删除 → 删除，主人决定不做对账重试；生产结果未知处理仍为 `EXTERNAL_TOOL_RESULT_UNKNOWN` 并转入恢复 | 无生产行为变化；S／低 |
| R6-待决 · 待主人确认（第六轮批次二发现） | 公开 Webhook 事件 `artifact.published` 仍在协议 schema、迁移约束、管理端和 [Webhook 参考](../reference/webhooks.md) 中可订阅，但 PR #250 删除旧写入方、本批删除唯一的 settle 入队后已无生产入队路径 | 从公开契约移除并更新文档与迁移约束／保留事件类型并文档说明不会发出 → 待主人决定；本批未改公开契约 | 外部订阅方可能依赖该事件；需要单独的契约变更说明；中／低 |
| D-4 · 完成（第五轮，主人决定） | `verifyWebhookSignature` 与 `verifyHttpToolSignature` 是接收方验签，生产只有发送端，却留在服务端公开入口 | 留在服务端入口／迁入对外 SDK → 迁入 `@hoox/sdk/verify` 子路径（根入口面向浏览器，不引入 `node:crypto`）；发送端抽出 `signHttpToolRequest` 由传输层共用；契约测试用服务端签名函数签名后由 SDK 验证 | 对外 SDK 新增接收方验签；S–M／低 |
| D-6.1 · 完成（第六轮，主人决定删除） | `PgResourcePromotionRepository`（`packages/persistence/src/pg-resource-library.ts`）及其 5 项公开导出（`ResourcePromotionCommitPort`、`ResourcePromotionCommitResult`、`AuthorizedAgentResourceContext`、`PromotionCapabilityVerifier`、`normalizeWorkspaceRelativePath`）生产零构造，仅集成测试使用 | 主人决定删除 → 删除仓储、5 项导出及只测它的集成用例，保留 `PgResourceCatalog` 及其测试；门禁白名单对应条目移除；`persistence/README.md` 同步 | 无生产运行行为变化；未来若重启能力可从 Git 历史找回。详见[进展记录](PROGRESS.md#第六轮完成集中架构治理结束2026-12-05) |
| D-6.2 · 完成（第六轮，主人决定） | D-1 删除后零生产业务读写的四张孤表：`artifact_deliverable_commands`、`workspace_artifact_publication_intents`、`resource_promotion_authorizations`、`resource_promotion_idempotency`，Runtime 角色仍持有读写权限 | 主人决定追加迁移删表 → 追加迁移 `0083_drop_orphan_resource_and_delivery_tables` 删除四表（依赖核对：仅授权表与幂等表之间有外键，无视图、函数或触发器引用）；`role-bootstrap.ts` 改为表存在时才授权（同 0079）；已执行迁移不改动 | 不可逆的结构删除，down 仅重建空结构；Runtime 权限随之收敛；S／低。详见[进展记录](PROGRESS.md#第六轮完成集中架构治理结束2026-12-05) |
| D-6.3 · 主人决定维持现状，已关闭（第六轮，历史 PR #249 项） | `LIMIT_EXCEEDED` 用户端 Skill 安装超限返回 `409`，后台提交 Skill 超限返回 `400` | 主人决定维持现状并关闭 → 不统一状态码；后台接口只由仓内管理端消费且已有测试覆盖，统一几乎没有产品或排障收益。以后不再重提 | 无变更；关闭 |
| D-6.3 · 主人决定维持现状，已关闭（第六轮，历史 PR #249 N-S3） | 请求正文过大：用户端返回 `413`，管理后台各路由返回 `400` | 主人决定维持现状并关闭 → 不统一为 `413`。以后不再重提 | 无变更；关闭 |
| D-6.3 · 主人决定维持现状，已关闭（第六轮，历史 P2） | 评测重设计路由使用独立错误信封 `EvaluationRedesignErrorEnvelope`，其余路由使用标准 `ErrorEnvelope` | 主人决定维持现状并关闭 → 不切换到标准信封。以后不再重提 | 无变更；关闭 |

## 开工前价值审查

### E10 开工前价值审查

1. 受益者与问题：负责 PostgreSQL／S3 门禁的维护者需要在 PR 的 M4 黑盒和夜间 Blob 生命周期中维护同一个固定镜像、测试 Bucket 和启动探针；改一边会让两种测试运行在不同 S3 环境。
2. 依据：`338e7559` 将 M4 改成固定摘要的 SeaweedFS；#172 的 `ed672df9` 将完整启动块复制给夜间 Blob。两个真实工作流的启动块逐字一致，后面分别运行 Skill Center／对象存储兼容性和 Blob 生命周期套件。未发现镜像或探针已经漂移。
3. 代价：迁移两个步骤，保留两个独立 Runner 与各自的测试环境；不引入依赖。风险集中在镜像固定、Bucket 创建、超时重试和最终就绪失败是否正确传递。两条工作流用真实 Docker/S3 验证。
4. 更省的办法：保留两份并检测相等仍要求每次改两处；合并 Job 会改变定时与 PR 门禁的关系。用单一 shell 脚本即可，不建 composite action、不抽数据库角色准备、不更改测试清单或浏览器、Demo 工作流。
5. 不做的后果：每次更新镜像、Bucket 启动或探针都要同时改两个工作流，漏改会让同一 S3 能力的兼容性和夜间回归用例给出不同结论。

结论：只归并 CI 的 SeaweedFS 启动夹具，不改变执行范围或就绪判定。

### E04 开工前价值审查

1. 受益者与问题：Scheduler 维护者必须分别维护 Cleanup 与 Thread Sandbox 生命周期的定时、单飞和关停顺序；部署者依赖滚动关停时排空在途远端写回后再关闭 PostgreSQL。
2. 证据：`process-entry.ts` 的生产装配同时启动、排空两个真实消费器；`c6eaa04e` 为 Cleanup 引入“及时停止新领取、等待在途”的边界，`e0a670cb` 引入 Thread Sandbox 生命周期时复制了同一轮询主体。未发现已发生的双副本漂移，收益是只维护一条已知高风险关停规则，而非修复线上故障。
3. 代价：在 Scheduler 内保留一个标准轮询实现，两个现有构造入口只绑定类型和各自诊断；保留消费器各自的持久栅栏且无新依赖。风险是首轮时机、空档轮询和关停顺序，先通过原实现锁定行为。
4. 更省的办法：只加共用测试最省改动但仍维护两套状态机；直接删任一轮询会少消费一种持久意图；抽到通用进程包会扩大范围，本批不做。最小净删减是在 Scheduler 内共用轮询，保留进程装配接点。
5. 不做的后果：现有功能不丢失，但以后每次变更关停／单飞规则都须检查两个实现；单边遗漏可能让在途写回与关池竞态，或让同一轮询重复领取。

结论：实施 E04 的 Scheduler Sandbox 两入口；不迁移 Thread Title、Webhook 或保留期等其他轮询。

### E03c 开工前价值审查

1. 受益者与问题：维护者需要知道 Worker 和 Scheduler 的选择结果确实来自共享解析器，否则仍可能重新承担双份维护。
2. 证据：#179 复审已在等价副本替换后重现旧测试放行；共享测试虽验证默认项与名单不匹配，Scheduler 的真实入口没有验证该失败。
3. 代价：两个现有入口测试替换一次选择返回值、验证其被使用，并补一行 Scheduler 诊断用例；不改运行代码和检查工具。
4. 更省的办法：仅断言 import 或调用存在更便宜，但无效调用仍会放行；另建 AST 或 lint 规则成本更高，且依赖具体写法。选择测试实际输入和结果交接。
5. 不做的后果：等价副本仍会通过，待一方行为漂移才可能发现；Scheduler 装配也可能掩盖共享解析器的诊断。

### F04 价值审查（开工前记录）

1. 问题与受益方：维护者在五处 API 类中维护相同的三行信封守卫和同一条 502 文案；终端用户无可见收益，文案本身已经一致。
2. 依据：未发现因信封解析不一致导致的缺陷或重复修改记录；`AdminControlApi` 与 `EvaluationRedesignApi` 的差异在幂等键回收、错误子类与重试语义上，不属于可抽取的重复。
3. 代价：需要为五个类补错误映射基线并改动全部请求路径；幂等与权限边界须等价，风险中等。
4. 更省的办法：不抽取，只保留 `UNRECOGNIZED_RESPONSE_MESSAGE` 常量与一条契约测试即可防止文案漂移。
5. 不做的后果：仍有五份约三行的守卫代码，短期无可观测影响。

结论：价值不明，留在任务池，本批不实施。

### F07 价值审查（扫描结论）

1. 受益者与问题：用户端和管理端维护者想知道时间、错误文案及未用导出中哪些是真实重复或死代码，避免把“看起来相似”的实现误合并。
2. 依据：`cloud-drive.tsx` 的 `formatDate` 只输出月日（`Intl` 短格式），管理端 `formatTimestamp` 输出完整日期时间并把非法值显示为“—”，语义不同，不是重复；`accountErrorMessage` 只在 `account-access.tsx` 定义，五处调用都在同文件内，管理端的失败回退走 `admin-error-message.ts` 的 `AdminApiError`，没有同语义副本。knip（`knip@5` 临时运行，未加入依赖）报告的导出中，23 个仍被本文件内部引用，仅去掉 `export`；4 个（`AgentPublishGateModal`、`formatBpsAsPercent`、`gateStateInfo`、`canCreateThread`）全仓库无引用；`user-app-gate.d.mts` 被 `vite.config.ts` 引用，`browser-tests/harness.tsx` 被 `file-preview.html` 引用，二者为 knip 误报。
3. 代价：删除 4 个定义后无引用的符号即可完成；但 `AgentPublishGateModal` 属于评测发布界面，可能是在建功能，删除会丢失 owner 的工作；去掉内部辅助的 `export` 无运行或维护收益。
4. 更省的办法：不改代码，把扫描方法与误报清单留在本记录，需要时再按 knip 复现；不把 knip 加入依赖（它只能给出候选，误报需人工判断，属于 F07 的非目标）。
5. 不做的后果：仍有 4 个死符号和一批多余导出留在源码中，读者可能误以为有调用；未来若需要，恢复代价低。两应用当前的运行行为不受影响。

结论：扫描后没有价值明确项。本批不改 `apps/web`、`apps/admin-web` 的源码、依赖或锁文件；可见文字差异（F09）与其余候选分别待决定或留存，不在 F07 内实施。

### F10 价值审查（死符号删除）

1. 受益者与问题：前端维护者在搜索评测发布流程时，会被已下线门槛的残留导出误导，以为仍有调用方或在建界面。
2. 依据：`git grep` 确认四个符号在 `runtime-ts/apps` 全部源码与测试中均无引用。`formatBpsAsPercent` 与 `gateStateInfo` 的最后调用方随 `65a21f2f`（“下线发布门槛”）移除，二者只服务于门槛最低通过率和门槛状态展示；`AgentPublishGateModal` 只是 `AgentPublishModal` 的别名，发布页实际使用的是本体（`agent-definitions.tsx`），别名无人引用。`canCreateThread` 与门槛无关：它是用户端“新建会话”表单的标题非空判断，`c5c8b083` 把按钮改为仅在 `actionLoading` 时禁用后，它失去唯一调用方。
3. 代价：删除 4 个符号共 44 行，无样式类、夹具或测试需同时删除（门槛状态的颜色只是 antd 语义字符串）。`canCreateThread` 的删除不改变行为：当前新建按钮本来就不依赖标题非空。
4. 更省的办法：去掉 23 个内部辅助的 `export` 只会减少 knip 报告，不影响运行或维护，本批不做。`AgentPublishGateModal` 保留为别名也可以，但它名字仍指向门槛，继续保留没有收益。
5. 不做的后果：源码继续暗示“门槛仍存在”，读者可能恢复已下线的展示；运行行为本身不受影响。

结论：本批删除 4 个死符号，保留 `EvaluationGateDecision` 类型；旧阻断错误的客户端识别随后由 F13 删除。

### E13 开工前价值审查

1. 受益者与问题：维护者修改不可变外部工具版本列或凭据封装时，生产 MCP 批量发布与既有单版本适配器必须写入同一持久格式。
2. 依据：`174a44de` 让两个写入入口共用函数；`03f0e779` 合并 HTTP 方法字段时单版本入口恢复内联 SQL，批量入口保留旧列清单。单版本适配器仍由 `@hoox/persistence/admin` 导出，也是 PostgreSQL 快照和凭据测试的调用方。未发现线上故障；生产批量发布仅支持 MCP，方法为空。
3. 代价：改两处生产源码、不新增依赖；风险在 SQL 列绑定、密文关联和事务边界。以单测和真实 PostgreSQL 验证，不改表、角色、密钥、公开入口或事务边界。
4. 更省的办法：只加一致性测试仍保留两份 SQL，删除单版本入口会破坏已有导出和 HTTP 快照测试。复用现有写入函数，补 HTTP 方法映射，不新设抽象。
5. 不做的后果：版本或凭据格式变化仍须手动同步；历史已出现合并恢复双实现，单版本的黑盒用例无法直接覆盖生产写入。

结论：仅归并不可变版本与凭据写入，不扩大 HTTP 发布能力，不合并发布、撤销或权限流程。

### E14 旧评测门槛预检价值审查

1. 为仍调用旧 Revision 预检的管理 API 客户端消除与实际发布行为相反的信号。2026-12-01 已决定评测只作发布参考；下线后 `block` 不再阻断发布，但客户端若据此显示阻断，可能误导操作者。
2. 旧实现的 `PgAgentDefinitionRepository.precheckEvaluationGates` 只从 `agent_evaluation_gates` 的活动绑定取规则；当 `mode: block` 的规则未达标、缺少合格批次、批次未完成或套件版本过期时返回 `block`。旧查询按目标 Revision 和当前套件版本选取最近合格的完成批次，并核对作业和结果。
   - 数据边界：迁移 [0052](../../runtime-ts/packages/persistence/migrations/0052_retire_evaluation_gate_bindings.up.sql) 已删除全部活动绑定，添加 `CHECK (false)` 并撤回控制面写权限；回退也不重建绑定。正常完成迁移的库不能触发该分支，迁移前仍有活动绑定的库可以（集成测试回退并写入重现）；历史审计不参与判定。
   - 调用方：仓库内除 HTTP 路由、后台客户端封装和测试外无预检调用方；外部调用方未核实。管理端发布确认用 `listSuites` / `listBatches` 查目标 Revision 最近结果，展示通过数、通过率或未完成状态，不阻挡发布，且有测试断言不调用预检。
3. 保留 `GET /revisions/:revisionId/evaluation-gates`、鉴权及 Revision 归属校验，继续返回 `{definitionId, revisionId, generation, decision, rules}`，成功时固定 `decision: allow` 和 `rules: []`，不表示允许发布。删除仅为预检执行的旧绑定和批次判定查询；用带旧绑定的端到端回归覆盖，无绑定及 0052 数据保留仍由迁移测试覆盖。Schema 仍接受旧枚举和规则形状；不改 Agent 级查询、替换或发布响应，不改绑定表、审计、批次和结果。
4. 只将 `block` 映射为 `allow_with_warnings` 改动更少，但会保留无生产用途的阈值与证据查询；直接移除路由、协议字段或表需要单独确认外部兼容和数据影响。在 E14 执行时固定返回兼容空结果；评测参考继续使用独立批次接口。
5. 不做不影响已迁移环境的实际发布，但保留了迁移前会误导旧调用方的返回值、无生产用途的查询，以及仅为旧判定维持的测试。

### D03 第 4 批：移除旧评测发布门槛（B1）

- E14 保留的门槛读、写和预检兼容路由已移除；正式发布保留鉴权、并发冲突与成功重放。历史响应在重放时只投影现行 Agent 字段。
- 管理端评测关联按套件的历史批次取目标 Agent，不再依赖旧绑定表。既有迁移、门槛表与发布审计不变。

### D03 第 7 批：用户端旧响应与回显（D1／D2／D3）

| 候选 | 谁受益 | 现行调用与证据 | 删除代价与边界 | 更省的办法 | 不做的后果 |
| --- | --- | --- | --- | --- | --- |
| D1 · 用户端绑定响应 | 工作台与后台维护者 | `PublicUserAppSchema` 只写嵌套 `enabled: true`；`AdminUserAppSchema` 写 `agentDefinitionId`，展示对象不包含版本。后台真实版本来自 Agent 目录 | 删平铺、旧字段和伪造默认值；保留显式停用、无展示数据与依赖故障的区别 | 用现行 API 信封作契约，不改正式绑定、鉴权或版本来源 | 响应走偏仍可能让客户端假定已启用或绑定了默认 Agent |
| D2 · 品牌重复投影 | 功能开关与品牌维护者 | 工作台及邀请页已从 `/public/user-app/features` 读取有效开关；生产 Web 品牌读者只消费 `artifacts`。API 与 0056 视图仍回显另四项 | 删除公开兼容值、收紧品牌枚举，追加可回退的视图迁移；不改变保存策略、数据、ACL 或 0056 | 先用现行独立响应验证读者，再收口公开响应和持久视图 | 仍需维护三处投影与停用对照，品牌还会依赖功能读取 |
| D3 · 事件信封 | Web 实时输出维护者 | 分页和 SSE 均写完整事件元数据与公开 `type`；未识别的 Agent 子类型有意保留 `agent_event` | 删旧默认值与 `payload.type` 提升，保留宽松 payload、展示兜底、分页及 SSE 重连 | 使用现行 API 发出的事件比对 Web 解码；不重写 Provider 归一或 SDK | Web 会把服务端故意不公开的类型重新提升，或者伪造事件身份 |
| D3 · 旧端点回退（仅移除 SSE 404 回退） | 工作台恢复维护者 | Context/Continuity 和统一输入有真实 V2 装配差异；事件分页和流由同一个 `experience` 条件注册，未发现只注册分页的服务端 | 保留 V2 分支；只删 SSE 404 自动切分页（不能把资源或权限 404 当未部署） | 保留显式历史分页与普通断线重连 | 误把确定性的 404 变成额外请求；删 V2 路径则影响受支持部署 |
| D4／D6 · 关闭 | SDK 与登录维护者 | SSE 结束帧不带 ID；旧首页登录错误回跳仍由 Dev/Demo 静态入口识别，无删除必要证据 | 单字段与低成本书签回跳不值得改变协议或入口 | 保留现状 | 暂无明确维护负担 |

### D03 第 3 批：旧导入字段和 Skill 错误码（A7／A8）

1. Agent 配置维护者不应误以为旧可用范围仍然生效；Runtime 维护者不应为不存在的 Skill 失败路径保留专用提示。
2. 现行 YAML 导出 Schema 不含 `definition.availability`，读取端曾在校验前删除它。`SKILL_INCOMPATIBLE` 没有 Runtime 写入路径，只留在类型、提示和历史数据库约束中。
3. 旧文件必须删除该字段后再导入；未知工具码沿用通用失败。用共享解析器、CLI 导入前校验和工具错误投影回归验证，不改已执行迁移、已存历史、`replyLanguage` 持久读取或公开 HTTP 契约。
4. 保留接受旧字段并发警告需要给本地和后台增加输出路径，仍会接受失效的约束；保留错误映射也没有现行发出方。不引入版本分支。
5. 不做会继续静默忽略操作者可能依赖的可用范围，并保持一个未使用的模型提示分支。

### D03 第 5 批：移除旧 Agent 归属评测路由（B2）

- 下线 `/agent-definitions/:definitionId/evaluations` 路由族。历史套件、批次、评分仍由独立接口读取；来源授权与附件审计不依赖旧 Agent 标签。
- 取消统一由独立套件路径按套件和批次校验归属。保留迁移验证所需的历史夹具，不改已执行迁移或评分双写。

### D03 第 8 批：Agent Revision 持久格式（C1，保留）

1. 受益者：Agent 配置和快照维护者可少维护一种历史形状；现行 YAML 和新 Revision 已不再接受 `replyLanguage`。
2. 依据：已执行的 `0004_agent_definitions` 在空库写入含该字段的默认 Revision；`postgres-core` 校验其原始摘要并验证对外投影不暴露字段。Revision、Run 快照和评测导入仍读取这类正文，先校验原始摘要，再剥离旧字段。
3. 代价：只删解码分支会改变默认 Agent 或历史配置投影；若用新增迁移消除旧格式，须改写正文、摘要和快照引用并验证恢复。`0073_unify_canonical_json` 统一的是摘要算法，保留了正文，不会消除该 seed。
4. 更省的办法：保留集中在 `decodeStoredAgentRevisionContent` 的一次字段剥离，不改已执行迁移，不改数据或现行公开契约。
5. 不做：读取端仍保留一个明确且已有集成回归的投影边界。没有证据表明将它换成重写存量身份的迁移会降低总维护成本，关闭本批删除候选。

### D03 第 8 批：Run 压缩设置选源（C3，保留）

1. 受益者：Worker 与运行设置维护者可少维护一次配置关联，但不能以同一 Run 选到不同配置代为代价。
2. 依据：`pg-admin-control.ts` 仍写 `run_runtime_config_snapshots.runtime_settings_revision`；`runtime-configured-providers.ts` 先固化运行配置，再固化压缩设置。`pg-run-compaction-settings.test.ts` 覆盖已固定 Revision 优先于活动／部署配置。
3. 代价：删除固定 Revision 优先级会在两次快照之间保存新设置或发生恢复时改变配置代；排空历史 Run 也不能消除当前写入的竞态。
4. 更省的办法：保持选源顺序与并发写入胜者不变；本批不重构两次快照。
5. 不做：保留现有查询和优先级，换取同一 Run 内的代际一致。该分支有现行 writer，关闭本批删除候选。

### E12 价值审查

1. 问题与受益者：维护 `admin-web` 与用户端本地开发、preview 代理的人。问题是 `/api/internal` 放行门控与 `x-forwarded-for` 安装来源标记在两份 `vite.config.ts` 中各一份。
2. 依据：`878c578f` 在同一提交中向两份配置加入逐字相同的 `bypassInternalApi`，这是仅有的一次双份门控修改；`6002284c` 同时加入 `preserveInstallationSource`。两份当前一致，未观察到漂移。生产不经过 Vite：`Dockerfile.demo` 启动静态服务，`deploy/demo/nginx.conf.template` 另有独立的 `/api/internal` 404 规则。`tests/development-proxy.test.ts` 已对两应用的同一组输入断言内部路径不转发、其余路径转发、远程来源被标记和回环不标记。
3. 代价：要把两个约 25 行函数移到两应用之外。`runtime-ts/apps/README.md` 要求共享逻辑下沉到 `runtime-ts/packages`，因此要么新建包（新增 `package.json`、workspace 依赖、锁文件、tsconfig 与依赖检查接入），要么在 apps 之间增加文件耦合，二者都与该边界冲突。
4. 更省的办法：保留两份，依靠 `tests/development-proxy.test.ts` 的 `describe.each` 捕获行为漂移；若还要防文本分歧，再加一条断言两文件门控函数体一致的契约测试，成本远低于建包。
5. 不做的后果：修改门控时仍需同时改两个文件；只有当两处行为出现差异且测试未覆盖时才会静默漂移。影响限于本地开发与 preview，生产门控不受影响。

结论：价值不明。跨应用共享会与应用边界冲突，建包的代价超过仅有的一次双份修改所带来的收益；本批只记录结论，不改代码。

### D03 第 8 批：Run 发起者投影（C4，收窄）

1. 受益者：Worker 个性化维护者只需读取领取事务确定的发起者，无需再判断能否用记忆主体替代。团队 Run 的两者可以不同。
2. 依据：`PgRunWorkerState.claim` 从 `run_skill_snapshots.user_id` 或历史 owner／Thread 创建者投影必有的字符串；Worker 测试 fake 也始终提供发起者。可选性仅在内部类型与消费处分叉，不对应可加载的持久形状。`0055_user_app_settings` 给旧快照和无标记的新快照都使用 `false`，无法仅凭该列区分两者。
3. 代价：将发起者设为内部领取契约的必填字段，删去 Worker 的记忆主体回退、缺身份分支和类型断言。保留数据库中对无 Skill 快照的投影以及用户端改绑、等待和恢复的来源判定，不改变授权或持久数据。
4. 更省的办法：把必有的事实表现在已有内部契约中。不回填不明确的用户端来源，也不把来源推断搬到迁移或 Worker。
5. 不做：Worker 继续允许一个没有生产者的缺失状态，且新适配器漏提供发起者时会静默使用不同主体。对持久来源推断没有等价删除证据，关闭该子项。

### E05 价值审查

1. 问题与受益者：Sandbox 维护者遇到相同的 Promise 等待写法，但目前没有共享的业务定时所有权。
2. 依据：Cube 与 E2B 的真实创建对账各用三行 `delay`；测试适配器也有一份。其余近似写法包含 Worker 与持久化会话路径，部分位于 #176 叠栈。
3. 代价：应逐个证明对账预算、取消后的等待和 fake timer 不变；通用重试还会错误归并失败语义。
4. 更省的办法：暂保留；以后若确有纯等待迁移需求，使用 Node 内建定时器，不引入新的工具层。
5. 不做的后果：留下几个小型无状态等待函数，没观察到漂移或缺陷。

结论：价值不明，不实施。

### E03b 价值审查

1. 问题与受益者：部署维护者粘贴开发配置时，API 和 Worker 都必须拒绝开发身份，不应各维护一份禁用键。
2. 依据：两个生产进程各写五个相同 `DEV_AUTH_*` 键，均以 `!== undefined` 判断，包括 `false`、空字符串和进程不消费的身份字段；API 另外拒绝三个 Demo 键。
3. 代价：两个入口调用同一 guard，不改各自解析顺序、环境 Schema 或 Demo 范围；测试锁定拒绝键全集、诊断和空值语义。
4. 更省的办法：共享键和拒绝规则，不扩大全局严格解析器的生产拒绝范围，也不统一两进程的开发配置。
5. 不做的后果：每次增减共用键均要同步两处，出现不一致时有进程会接受不应出现的配置。

结论：实施等价迁移。

### E06 价值审查

1. 问题与受益者：认证、上传与 SSE 的维护者需要同一份原始头读取语义，框架折叠不能吞掉重复认证材料。
2. 依据：API `request-auth`、上传和 SSE 调 `api/http.ts`；Skill Admin 的认证与幂等使用一份逐行相同的读取器。API 对授权头多值的处理与 Skill Admin 不同，不能合并。
3. 代价：共享包只需要结构化请求参数，不引入 Fastify；Skill Admin 新增一条 Workspace 依赖。真实路由测试与纯读取基线覆盖多值、大小写、缺失、空值及框架回退。
4. 更省的办法：保持各调用方对返回值的解释，只归并读取器；ResourceFS 代理仅接受原始 Authorization，身份代理还遍历所有头，均不迁移。
5. 不做的后果：修改底层读取规则时仍需维护和验证两份，可能造成安全检查漂移；目前未发现行为偏差。

结论：实施等价迁移。

### E07 价值审查

1. 问题与受益者：Run 与 Thread 输入改动时，维护者要手动同步相同持久行的领域恢复规则，幂等重放不能得到另一种表示。
2. 依据：`pg-run-dispatch` 的创建和重放、`pg-thread-input` 的新队列项和重放查询返回同样六列；核心 Repository 和 Worker 的 Run/Workspace 聚合已经调用 `mapRun`。
3. 代价：只迁两处恢复函数，不改 SQL、事务或 schema。真实 PG 基线覆盖新建、重放、状态、空目标字段、UTC 毫秒和 Worker 租约；ID 与状态列按数据库现有文本类型恢复，不额外转换非文本脏行。
4. 更省的办法：复用已有窄行映射，不添加 ORM 或新映射层；保留不属于 Run 的输入回执映射和错误分支。
5. 不做的后果：同一行的领域规则仍可能分叉；新字段需额外同步和验证。

结论：实施，删除 Run 恢复副本与时间转换临时例外。

### E08 价值审查

1. 问题与受益者：只有类型所有权倒置或影响运行依赖时，搬迁才会帮助维护者。
2. 依据：`trajectory/outline`、`domain/errors` 的回边仅为类型；合并后 API、Admin Control 进程装配仍仅从入口反向引用配置类型，Worker 执行状态通过 `run-contracts` 的类型消费；Identity 的 `mail-delivery` 也只反向引用 `index` 所有的配置类型，不需要应用反向依赖或新增契约副本。扫描 554 个生产源码，10 个未解析引用不纳入结论；已解析范围内无运行时强连通组。
3. 代价：为消除类型环会移动配置接口及再导出，牵涉入口、装配、测试；未见消费者因此少改一处。
4. 更省的办法：保留类型原属位置，并继续执行 `deps:check` 对真实运行依赖的禁止边和环检查。
5. 不做的后果：类型图仍显示这些关系，不影响运行或发布拓扑。

结论：价值不明，关闭；仅在出现实际所有权倒置或运行时回边时重开。

### D03 第 8 批：附件事实段定位（C5，收窄）

1. 受益者：Resource 与 Worker 维护者无需在两个包中同步维护历史／现行标题和取最后一个标题的规则。
2. 依据：`cf64c252` 变更附件标题并兼容旧正文，Worker 探测仍单独维护相同的两种标题。API 历史、标题生成与评测导入使用 Resource 定位器；评测集成夹具证明旧标题仍用于剥离仅文本导入的附注，并触发错误版本拒绝。
3. 代价：将定位器变为两处共用契约；只统一偏移量计算。旧标记不再写入但必须读出，否则旧提示附注会混入用户正文，来源引用与验证也会变化。两种标题、持久正文／摘要和 Worker 对可信 Resource 版本的严格匹配仍不变。
4. 更省的办法：Worker 已依赖 Resource，直接调用其定位器，不增加依赖，不合并历史投影和 Sandbox 探测的不同校验规则，不迁移提示正文。
5. 不做：一次标题变更仍需同步两个实现；不具备等价删除旧标题的证据，关闭旧标题删除，执行去重。

后续 H5 在保留严格／宽松两种语义的前提下，已把段标题、段定位与 `文件地址` 行解析收口到 `@hoox/protocol/attachment-facts`，见下。

### H5 价值审查：附件事实段解析单源化

1. 受益者：附件与提示词维护者。模型可见投影、资源引用恢复、历史剥离与 Worker 探测不再各自维护段标题和事实行规则。
2. 依据：`resource` 的宽松解析忽略坏行，用于恢复资源引用；`pi-adapter` 的严格正则在任一行非法时整体保留原文，用于模型可见投影。两者都解析 `文件地址`，而 `pi-session.ts` 与 `runtime-compaction.ts` 依赖严格投影。
3. 代价：新增 `@hoox/protocol/attachment-facts` 子路径，`@hoox/resource` 增加指向 Protocol 的运行依赖（无环，`deps:check` 通过）；写入端改用同一标题常量。新增黄金字节测试与静态守卫，禁止标题字面量或正则出现在 Protocol 定义之外。
4. 更省的办法：只把标题提为常量仍保留两套行解析。合并为一种策略会改变模型可见字节或资源恢复语义，因此用 `strict`／`lenient` 参数保留差异。Worker 探测只接受 `- ` 列表项，并以缺失路径拒绝（fail-closed），这一门槛与两种策略都不同，因此只复用段定位，保留其本地行解析。
5. 不做的后果：C5 的旧标题变更仍需在多处同步，两种解析器可能继续分叉。

结论：实施。旧标题只读不写，两种标题仍取最后一个段；严格投影的字节由 `file-reference-prompt.test.ts` 的黄金文本固定。Worker 探测的列表项解析是剩余的第三份行解析，若要收口需先决定其 fail-closed 语义是否可以由严格策略表达。

收尾（2026-12-05）：该语义可由宽松策略的 `listItemsOnly` 选项表达（精确 `- ` 前缀、不去除首尾空白、坏行跳过），Worker 不再自行 `JSON.parse`。守卫扩展到 `.js`／`.mjs`／`.cjs` 与 `scripts/`，并禁止 `文件地址` 行解析的结构性写法在 protocol 之外出现。

### E09 价值审查

1. 问题与受益者：生产协议消费者不需要评测夹具，根入口加载了与运行契约无关的测试数据。
2. 依据：`@hoox/protocol` 是私有 Workspace 包；现有根导出供协议契约测试及管理前端 3 个测试文件使用，未发现生产代码以该导出名读取夹具。
3. 代价：仍在根入口再导出就不能切断加载；去掉根导出改动既有包契约，且迁移必须覆盖前端测试。未量化运行成本。
4. 更省的办法：只加测试子入口但保留根导出会新增表面而无降熵收益；沿用 Sandbox 的 `/testing` 子入口约定，不留别名。
5. 不做的后果：仍携带一份测试数据，没有第二份领域事实，也没有已知业务故障。

结论：主人于 2026-12-03 批准迁移。协议本包测试和管理端三个测试已改用 `@hoox/protocol/testing`，生产根入口不再导出夹具。

### F06 价值审查

1. 问题与受益者：两端维护者有相似的字节大小显示，用户能看到单位和精度差异。
2. 依据：`formatBytes` 的 KiB／MiB 固定一位小数；`formatArtifactSize` 的 KB／MB 数位按阈值切换，确有附件及云盘调用，因此不能互换。
3. 代价：真正统一会更改用户可见文案，需设计确认和两端页面验收；带选项的共享器不会删除既有两套语义。
4. 更省的办法：保留各端显示，不引入共享依赖。
5. 不做的后果：两端格式继续不同，现有展示和测试不变。

结论：需决定可见格式后再评估，当前不碰前端源码。

### E15 价值审查

1. 问题与受益者：本地开发者应能让启动器和进程入口读取同一份 `.env`。
2. 依据：`dev:up` 会把端口行内注释当成端口的一部分，进程入口用 Node 解析则不会；两端还对 `export` 和多行引号求值不同。
3. 代价：替换开发启动器的私有解析；测试覆盖受支持的语法、端口校验与预检环境，保留配置名和覆盖顺序。
4. 更省的办法：不引入包或依赖，直接复用进程入口使用的 Node 内置解析；限制文档写法仍留双实现。
5. 不做的后果：同一文件可能启动时拒绝，进程单独运行却能读取；预检和服务也可能读到不同的值。

结论：撤回解析器归并。Node 解析会把未加引号值中的 `#` 当作注释，并把 UTF-8 BOM 作为首个键的一部分；去掉 BOM 无法解决值截断，兼容预处理仍需识别旧语法。保留启动器既有语义，显式去除文件首部 BOM，解析器仅由启动器使用，不要求开发者修改已有文件。

### E11 价值审查

1. 问题与受益者：后端维护者需要辨清团队和功能开关的事实源；重复的错误映射可能把「功能停用」错报为持久层错误。
2. 依据：`pg-team-collaboration` 与 `pg-team-link-invitations` 各有一份「让功能停用异常通过，其它交给 `mapPersistenceError`」的实现；邀请收件校验复用 Identity 的邮箱规范化，成员锁和角色政策也已共享。
3. 代价：仅这两个仓储复用包内映射，保留动作文案和抛出位置。发信 Outbox 对停用显式延后并返回 `false`，不是同一映射；其它仓储另有错误分支，不批量机械替换。
4. 更省的办法：保留后台写入配置、API 装配后展示、Worker 事务栅栏三种视图。后台 SMTP 投影只读配置位；发送端解析密钥并创建传输，两端复用 origin 校验而不共享凭据权限。
5. 不做的后果：两个团队仓储会继续维护相同失败语义；保留 SQL 视图的差异则不会新增事实源，Worker 仍按持久代数和执行 Scope 判定。

结论：实施团队／邀请错误映射的小范围收口。后续候选仅限 `pg-personalization-settings`、`pg-skill-center` 和 `pg-resource-filesystem` 内多次出现的同一异常透传；须先证明各 catch 的其它返回、条件与异常优先级等价。品牌旧导航投影仍是公开 HTTP 契约；本批不删除 wire 字段，也不修改已执行迁移或团队前端。

### D03 第 8 批：Thread 历史 anchor 表权限（C6，收窄）

1. 受益者：数据库与 Thread 连续性维护者不再为已下线回填器保持 Runtime 读写能力；历史事实继续可供 DBA 对账。
2. 依据：`35446e06` 删除唯一 anchor 回填实现与 CLI。两个表名在迁移之外仅用于 Runtime ACL 清单和 bootstrap；`legacy_v2_anchor` 在运行代码中只剩 append 类型。历史 `legacy_history_gap` 仍由读取路径投影，缺口以 Runtime 提示表达，损坏的 checkpoint 或依赖不可用仍失败关闭。
3. 代价：追加 `0076` 撤回 Runtime 对两个历史表的既存授权，bootstrap 不再授权；历史表、外键、RLS、写入约束和 Context 事实均保留。继续保留其他连续性表的 ACL，以及历史 gap 读取和当前运行契约。
4. 更省的办法：仅删 bootstrap 授权不能覆盖只校验 ACL 的现行升级路径；只追加 SQL 又会被全量 bootstrap 重新授权。配套收窄两个路径，不做历史数据迁移或 DROP。
5. 不做：已下线回填器仍留有两张表的生产 Runtime 写入能力。没有安全删除历史 anchor/gap 数据的证据，关闭该子项，只收窄权限和内部 append 类型。

### E16 价值审查

1. 问题与受益者：仓储维护者不应重复实现驱动错误码读取和相同的时间格式化。
2. 依据：Persistence 与 Artifact 的唯一冲突重试都比较 `23505`；多个仓储对 `Date` 或字符串采用相同的 ISO 转换。
3. 代价：迁移仓储与测试，保持错误映射、敏感信息脱敏、时间输出及异常；#176 后核对 Worker：严格和字符串转换两种语义都已存在于 `errors.ts`，只替换调用，不统一分支行为。
4. 更省的办法：复用 `errors.ts` 与 `row-mappers.ts`，不为不同的时间转换或整数错误强加共享参数。
5. 不做的后果：新仓储继续复制，重试条件和时间输出可能发生漂移。

结论：`errors.ts` 收口仓储 PG 错误码判定，保留严格比较、主动转字符串和错误脱敏的原有边界；`row-mappers.ts` 收口等价的时间转换，调用方继续拥有自己的空值、品牌校验和错误语义。时间转换契约同时识别三元表达式和分支返回；`pg-thread-creation.ts` 只保留其无效值报错，转换复用 `pgTimestamp`。#176 交叉处全部收口：Run dispatch 与 Thread input 见 E07；Worker 保留时间品牌校验、缺字段的诊断、唯一冲突与其它约束的分支处理，并复用相同读码语义。时间转换与唯一冲突码守卫均无临时例外。

### E17 价值审查

1. 问题与受益者：Resource 维护者需要单一的 ID 校验实现，并了解哪些媒体类型差异是外部行为。
2. 依据：Capability、History Library 和 Service 使用同一 ID 正则；Upload 对规范化的媒体类型另有 255 字符上限。
3. 代价：覆盖三条 ID 路径，验证上传和外部结果的媒体类型边界及错误语义，再判断是否可以收口。
4. 更省的办法：在 Resource 包内合并 ID；若统一媒体类型会改变对外契约，只锁定现有行为，不新增抽象或依赖。
5. 不做的后果：ID 修改仍需同步三处，媒体类型差异可能在未来被误当成无行为变化的重构。

结论：三处 ID 校验统一到 Resource 包内的私有实现，保留调用方错误码。媒体类型维持[上传与目录读取](workspace-and-files.md#用户附件与-resourcefs)的不同约束：加限会拒绝既有合法读取，去限会扩大上传入口。

### F14 开工前价值审查

1. 问题与受益者：同源使用工作台和管理端的管理员依赖已保存会话；两端读取条件不一致可能造成状态失效。
2. 依据：两端读写 `hoox.auth-session.v2`；工作台要求 `profile`，后台本地读取只需要未过期的 Hoox access token。实际安装登录响应包含 `profile`，后台完整保存响应对象；最小载荷不一致不等于正常后台登录丢弃 `profile`。
3. 代价：独立键会改变同源登录恢复契约；同 storage 的双向测试不改运行行为。
4. 更省的办法：若共享属于部署契约，只补可执行证据并记录已知失败方式，不改键、不扩大授权。
5. 不做的后果：后续维护可能误把有意共享当作重复，或者遗漏某端写入不完整载荷时的状态后果。

结论（已由主人决定并实施）：拆开会话键。原共享键使后台写入的缺 `profile` 记录覆盖工作台会话，且用户端登出删除后台会话；独立键后两端各自的读取、过期与登出只作用于自己的记录。后台准入失败时仍清理后台自己的记录。

### F15 开工前价值审查

1. 问题与受益者：后台 Skill 发布者在元数据预填与申请详情看到同类来源地址按两套规则处理。
2. 依据：预填拒绝含凭据和超过 2048 字符的 URL，详情只限制 HTTP(S)；服务端新包校验已拒绝这两类输入。
3. 代价：受约束的旧值仍显示但不可点击；需验证正常地址的导航目标不变，并把与 #191 的应用装配交叉收敛到一个导入和旧函数的删除。
4. 更省的办法：复用已有 `skill-metadata.ts`，让两端按用途输出输入值或 `href`，不新建包或公共入口。
5. 不做的后果：详情可能继续为预填和服务端不接受的旧值生成外链；修改安全阈值要同时维护两份实现。

结论：两入口复用同一判定。含凭据及超长来源在详情保留文字但不生成链接；预填、正常链接目标及服务端接口不变。与 #191 的交叉限于 `app.tsx` 的导入与旧判定删除。

### E21 对象存储环境字段价值审查

1. 问题与受益者：部署维护者修改 S3 字段时需要同步四个进程入口；单个入口的差异只在该进程启动时才会暴露。
2. 依据：`157a4540` 在四处同步引入 `S3_CONDITIONAL_WRITE`；核对主干后，四处共有字段的解析和必填范围一致。只有 API 读取 `S3_PUBLIC_ENDPOINT`；`S3_DOCKER_ENDPOINT` 属于开发装配，不是进程 schema 字段。
3. 代价：迁移三个未与 #176 交叉的入口到 `objectStorageEnvironmentFields`，不新增包或运行依赖；要验证缺失、类型、长度、秘密标记、错误诊断与省略条件写入的行为。
4. 更省的办法：只测四处一致会保留多份 schema；共享字段表且将 API 独有字段留给 API，避免按进程名称分支或上提装配。
5. 不做的后果：目前无已知漂移，后续修改仍需同步每个副本并分别验证。

结论：后台入口使用同一共享字段定义；`SKILL_PUBLISHER_S3_*` 仍由后台独立声明，两个存储的条件写入继续共享同一可选输入。契约扫描应用与共享包运行源码，不再豁免后台入口。

### E22 等长字节比较价值审查

1. 问题与受益者：安全复核者必须逐处复查鉴权及签名验证使用的长度保护，以及调用方的编码和错误处理。
2. 依据：API Key、安装令牌、管理访问令牌、Webhook、两个 Cursor、ResourceFS、外部工具和 PostgreSQL API Key 的生产路径采用同一长度短路模式。
3. 代价：复用现有共同依赖 `@hoox/domain`，保持 `apiKeyHashesMatch` 导出和调用方现有的解码、失败分支；不同长度仍直接拒绝，不声称隐藏长度。
4. 更省的办法：只复用 API Key 专用函数无法覆盖 Resource 和 Tool Router，且会将新依赖方向引向 Identity；保留固定长度口令比较与 JWT 补零比较，不强行统一不同失败语义。
5. 不做的后果：目前无已知行为差异，未来新副本可漏掉长度检查，Node 会在长度不匹配时抛错。

结论：后台开发令牌保留 `Bearer ` 前缀、UTF-8 编码和拒绝顺序，仅把等长比较换为 `bytesEqualConstantTime`。真实装配测试锁定缺失、异长、等长不同内容及非 ASCII 输入；源码守卫只允许 JWT 补零的既有原语调用点；本地口令比较已在 H5 收尾批次迁入共享函数。

### D03 第 2 批：本地开发旧入口参数价值审查

主人确认当前无部署，接受破坏性修改；本批只删本地开发与真实冒烟的旧名称，不涉及持久数据、公开 API 或部署契约。

1. 问题与受益者：开发启动器维护者和排查本地代理、真实 Sandbox 冒烟的开发者需要同时理解新旧两个名称及其优先级。
2. 依据：`WEB_API_TARGET` 只有 Web 配置与其测试读取；6 个 `CUBE_*` 回退只被 `cubeConfigFromEnv` 读取，消费者是三处真实冒烟，部署装配使用自己的 `CUBESANDBOX_*` 契约；`--include-skill`／`-IncludeSkill` 早于统一后台，默认拓扑已启动管理服务，开关只剩转发与互斥校验。均无仓库内 writer。
3. 代价：私有 `.env`、shell 配置和 PowerShell 调用需要改名或去掉旧参数；旧参数现在报“未知启动参数”，旧环境变量静默不生效（Cube 冒烟缺少新键时报缺配置）。保留显式值优先、URL／端口校验、Proxy 节点推导、Vite 代理隔离和 Windows `.cmd`／PowerShell 入口。
4. 更省的办法：只改文档会继续保留两套名称；仅删旧名称不改结构，是最小改动。
5. 不做的后果：排查代理或冒烟配置时仍需确认两个键，启动器帮助和测试继续描述一个不代表独立服务的开关。

### D03 第 6 批：Demo 旧拓扑回滚（B4／D7）

1. 问题与受益者：Demo 发布与回滚维护者不再需要为仓库不再生成的旧 Compose 拓扑维护 `compose config --services` 探测支路和历史服务夹具。
2. 依据：当前 `deploy/demo/docker-compose.yml` 始终包含 `admin-control` 与 `admin-web`，且不再声明独立 `trajectory` 服务；`deploy/demo/remote-deploy.sh` 回滚分支仍调用 `compose config --services` 探测两类旧拓扑，由 `legacy-*` 夹具测试覆盖。主人已确认当前无部署且 Demo 数据不重要；`/trajectory` 与 `/trajectory/` Nginx 书签重定向仅数行配置且有既有契约保护，优先保留。
3. 代价：不再支持自动回滚到缺少统一后台或仍声明独立 `trajectory` 服务的历史 release。保留当前八服务同拓扑自动回滚、`--remove-orphans`、Nginx 内部路由隔离与旧 worker 排空、迁移状态保护（`HOOX_MIGRATIONS_APPLIED=0` 才允许回滚、`forward-repair-required` 阻断自动回滚并要求前向修复）、首次安装路径，以及 `/trajectory` 到 `/admin/runs` 的 308 重定向与 `trajectory` 保留桶名检查。
4. 更省的办法：只改文档会继续维持多余的 `compose config --services` 支路和 `legacy-*` 夹具；保留廉价书签重定向避免删去后额外引入 404/隔离的 Nginx 部署集成维护成本。
5. 不做的后果：回滚矩阵持续把当前不能生成的旧拓扑当作一等测试和分支维度。

### F08 价值审查（团队、邀请与功能开关基线）

1. 受益者与问题：维护团队页、邀请确认页与用户端功能开关的开发者。同一邀请失败码映射要在预览与接受两处改动；团队上限、生效中筛选和失败关闭默认值各有两份，改一处容易漏另一处；账号菜单与邀请页直接依赖 1800 行的工作台组件模块取三个展示函数。
2. 依据：`git grep` 核实调用方。邀请失败码映射在 `team-invite-page.tsx` 的 `loadPreview` 与 `handleAccept` 各一条五分支链；个性化上限 2000 字符／8 KiB 在 `personalization.tsx` 与 `team-workspace.tsx` 各写一次；失败关闭的 `teams:false` 开关对象在 `main.tsx` 中出现两次；管理端五项开关名称在 `user-app-features-panel.tsx` 与 `user-app-settings.tsx` 中各写一次；`account-access.tsx` 与 `team-invite-page.tsx` 从 `team-workspace.tsx` 导入 `teamErrorMessage` 等函数。
3. 代价与风险：改动集中在 14 个既有文件和 3 个新文件；主要风险是映射顺序、400 的分支归属及清理令牌时机。以既有测试加新增基线覆盖；不改 SQL、接口、认证或可见文字。
4. 更省的办法：只补测试不改代码，留下两份映射；把映射提到共享包会扩大边界并改变 `@hoox/protocol` 的职责，不做。抽取为同文件函数和一份常量即可，展示函数移到同目录的纯模块而不建新目录。
5. 不做的后果：功能与现状一致，但下一次修改邀请失败码或开关默认值时，预览与接受、主应用与降级路径仍可能分叉；账号菜单继续依赖工作台组件。

结论：实施上述收口；F16–F20 只登记，不在本批改动。

### 第三轮批次三：同包纯函数与沙箱环境解析（R3-S5／R3-环境）

1. 问题与受益者：维护 shell 引号与 Provider 环境契约的开发者。shell 引号有两份实现，注入面相关的修改会漏改一处；腾讯云与 Cube 键在包内解析器与 Worker 入口各有一套。
2. 依据：`git grep` 核实。`shellSingleQuote` 在 `sandbox-resource-filesystem-materializer.ts` 私有、在 `run-worker-resource-probe.ts` 导出，实现逐字相同。`cubeConfigFromEnv`、`tencentAgsConfigFromEnv` 生产零调用，仅被冒烟脚本与测试使用。Worker 入口对同名键的语义与包内解析器不同：入口不裁剪值（空白值失败）、腾讯 TTL 缺省 3600、必填性只在启用时检查、诊断文案为入口自有文案。
3. 代价与风险：新增 `shell-quote.ts` 与 `env-text.ts` 两个小模块及引号测试；冒烟脚本改为读取 `@hoox/sandbox/smoke-env`，包内 `package.json` 增加一个子路径导出。风险是冒烟读取语义（裁剪、端口、Proxy 推导）漂移；由迁移后的测试覆盖。
4. 更省的办法：让入口直接调用包内解析器，需要先把裁剪、条件必填、TTL 与诊断文案改成入口语义，改动面大于收益，且会改变诊断文案；把冒烟改为直接调用入口不可行，因为包不能导入应用入口。
5. 不做的后果：引号实现仍有两份；同一组键的默认值与裁剪规则仍可能在冒烟与生产间分叉。

结论：生产环境只保留入口的解析规则；Worker 与 Scheduler 共用同一组 AGS 凭据与 Cube API key 字段定义（`@hoox/process-runtime`），Cube key 的长度上限按进程保留。包内读取仅服务真实冒烟，与生产语义的差异写明在 `smoke-env.ts` 文件头，见[进展记录](PROGRESS.md)。

### 第三轮批次二：零引用门禁补强（R3-S1）

1. 问题与受益者：维护领域与协议契约的开发者。门禁此前把测试引用计为使用，测试保活的死规则与死契约不会被拦下；同名标识符也会让无导入的导出被误判为使用。
2. 依据：以 `git grep` 与门禁输出核实。`admin-web` 的 `ControlApi.deactivate` 与 domain 的 `deactivateAgentDefinition` 同名；改用导入解析后，生产中无导入的 domain 函数不再被放行。协议层残留的 `*Dto` 别名、`CreateAgentDefinitionRequestSchema` 与两处 `serviceName` 经确认无生产引用。
3. 代价与风险：门禁读取 TypeScript AST，新增 `typescript` 依赖（已在根目录）；白名单初始 23 项，每项写明理由；#233、#234 合并后剩余 10 项，其中授权与租约相关项标注“需核对”。风险是误报；通过 `tests/unused-exports.test.ts` 的 19 个用例覆盖。
4. 更省的办法：只扩大测试引用的排除而不解析导入，不能修复同名漏报；把领域或协议整体加入白名单则失去门禁意义。持久层暂不纳入规则二，其导出多为测试夹具，需单独评估。
5. 不做的后果：domain 与 protocol 的死规则和死契约会随测试一起保活，下次开发者仍会误以为它们在生产中使用。

结论：删除无生产引用的协议别名、死 schema 与两处 `serviceName`；授权（租约、平台角色）、测试接缝与公开 SDK 类型进白名单（成员与 Agent 发布链随 #233、#234 删除），见[进展记录](PROGRESS.md#第三轮批次二零引用门禁补强r3-s1)。

### 第五轮批次四：本地 pnpm check 与 CI 门禁对齐、工作流与 PostgreSQL 版本统一（R5-门禁对齐／D-3）

1. 问题与受益者：本地提交前执行 `pnpm check` 的开发者与维护 CI／Demo 基础设施的维护者。本地通过 `pnpm check` 后仍可能因 OpenAPI 产物、集成测试套件清单或生产环境样例漂移而在 CI `engineering-checks` 失败；本机未安装 Docker 时 `config:check` 直接失败；`nightly-integration.yml` 与 `custom-oidc-e2e.yml` 等非 `ci.yml` 工作流的版本声明缺乏自动化约束；CI（`postgres:16.10-alpine`）、Demo（`postgres:17.6-alpine`）与本地开发／Quickstart（`postgres:17.12-alpine`）存在 PostgreSQL 版本三方分裂。
2. 依据：核对 `package.json`、`.github/workflows/*.yml`、`deploy/demo/docker-compose.yml`、`docker-compose.dev.yml`、`docker-compose.quickstart.yml`、`scripts/cleanup-quickstart-ci.mjs` 与 `scripts/validate-toolchain-versions.mjs`。CI `engineering-checks` 单独列出 `api:openapi:check`、`check:integration-suites` 与 `config:check:production`，与本地 `pnpm check` 形成两套清单；`validate-toolchain-versions.mjs` 只读取 `ci.yml` 且未校验 PostgreSQL 镜像版本。主人已批准 D-3 统一至 `postgres:17.12-alpine`。
3. 代价与风险：调整 `package.json`、`scripts/validate-env-example.mjs`、`scripts/validate-toolchain-versions.mjs`、`.github/workflows/ci.yml`、`.github/workflows/nightly-integration.yml`、`deploy/demo/docker-compose.yml` 及对应契约测试与文档；不改运行源码、依赖或已执行迁移。风险在于 `check:integration-suites` 依赖已构建的 workspace 产物（须置于单次 `build` 之后）、非 CI 跳过 Docker 展开不可泄漏到 CI（CI 下必须失败关闭），以及 CI PostgreSQL 从 16.10 升级到 17.12 需经完整 PostgreSQL 集成套件与 M4 黑盒验证；Demo 从 17.6 升至 17.12 属同主版本小版本升级，兼容现有数据卷。
4. 更省的办法：只靠文档提醒本地额外跑三条命令仍保留两套清单；把联网的 `security:audit:production` 拉入本地 `pnpm check` 会引入网络波动，因此保留在 CI 单独步骤；PostgreSQL 版本不纳入 `toolchain:check` 会在后续升级时重新漂移。
5. 不做的后果：本地与 CI 工程门禁继续脱节，缺 Docker 的开发机无法走完 `pnpm check`，非主 CI 工作流版本与 PostgreSQL 跨环境镜像分裂可能引入 CI 与部署环境行为差异。

结论：三项离线契约检查并入 `pnpm check`，CI `engineering-checks` 经 `pnpm check:clean-workspace` 复用同一入口并只保留 `security:audit:production` 独立步骤；`config:check` 对缺失 Docker／Compose v2 在本地明确提示跳过、在 CI 失败关闭；CI、Demo、本地开发与 Quickstart 的 PostgreSQL 镜像统一固定为 `postgres:17.12-alpine`；`validate-toolchain-versions.mjs` 扫描全部 `.github/workflows/*.yml`、全部 Compose 配置与脚本，同时校验 Node.js、pnpm 与 PostgreSQL 镜像版本一致性。

### 第五轮批次一：零引用门禁规则二扩展与无争议死项（R5-规则二／R5-死项／R5-待决）

1. 问题与受益者：维护共享包公开入口的开发者。规则二此前只覆盖领域、协议与持久层入口，其余共享包里只被测试保活的死生产代码无法被门禁发现；死子系统还会让新开发者误以为它们在线上使用。
2. 依据：`scripts/validate-unused-exports.mjs` 扩展后，全部 `@hoox/*` 公开入口（排除 `/testing`、`/smoke-env`）沿导出链解析的定义共命中 51 项（不含已白名单的 `verifyWebhookSignature`）。`git grep` 核实：`installProcessSignalHandlers` 仅被单测使用，服务进程的启动前信号处理由 `service-process.ts` 的 `installStartupSafeSignalHandlers` 承担；`usingSandbox`、`externalTargetConnection` 生产零调用；`e2bConfigFromEnv` 仅冒烟脚本使用；`CUBESANDBOX_WEB_URL`、`DATABASE_DOCKER_URL`、`S3_DOCKER_ENDPOINT` 在 Compose、`deploy/`、`runtime-ts/`、`scripts/` 与测试中均无读取方。
3. 代价与风险：白名单新增 46 项待决项与 5 项测试接缝或契约常量，每项写明理由，待决项在主人裁定前仍有维护成本。删除部分只涉及死函数及其专属测试；`externalTargetConnection` 的 DNS 固定测试改为直接断言传输收到的目标。无生产行为变化。
4. 更省的办法：只扩到 `@hoox/sandbox` 会留下其余 21 个包的盲区；直接删除旧交付物与资源库子系统约 5,000 行含测试，超出本批已确认范围，列为 D-1 待决。
5. 不做的后果：其余共享包的死代码与门禁盲区继续积累，死子系统与线上路径的边界继续模糊。

结论：规则二覆盖全部公开入口；无争议死项删除或迁移；旧交付物与资源库子系统、旧会话恢复包装、外部工具重试授权与对外验签函数进白名单，理由标注“待主人决定（第五轮 D-1/D-2/D-4）”，见[进展记录](PROGRESS.md)。第五轮其余项（D-3 数据库版本统一、`skill-namespace-routes` 错误映射、进程启动基线、持久层超时映射、`pnpm check` 对齐、管理端查询收口）不在本批。

### 第五轮：后台控制面 React Query 状态与请求收口（R5-控制面查询收口）

1. 问题与受益者：维护管理后台控制面（`AdminControlConsole`）的开发者与使用用户管理搜索的管理员。页面同时维护 React Query 缓存与 6 份本地 `useState`，用户搜索会清空本地 `items` 并触发多余 `overview` 请求，写操作后会先 `invalidateQueries` 再执行 `refresh()` 造成二次拉取。
2. 依据：`runtime-ts/apps/admin-web/src/control-console.tsx`（原 L1410–L1505）在 `useCallback` + `useEffect` 内手工调用 `queryClient.fetchQuery({ staleTime: 0 })` 后回填 6 个 `useState`，`refresh` 依赖 `userQuery` 并在每次触发前执行 `setItems([])`，`view === "identity"` 直接调用 `api.getIdentityConfiguration()` 绕过缓存，`performOperation` 连续触发失效与全量 `refresh()`。
3. 代价与风险：仅修改 `control-console.tsx` 及对应单测／浏览器用例，不改 API 契约、样式或文案。主要风险是 `RuntimeSettingsWorkspace` 标题模型 `<select>` 在 `overview` 命中缓存而 `model-providers` 仍在加载时的初始选中值，以及控制 API 不可用时的本地 Pi 模型目录回退，已通过受控初始化键与单测覆盖。
4. 更省的办法：只从 `refresh` 依赖拆出 `userQuery` 仍会保留双份状态、`staleTime: 0` 与操作二次拉取；直接改用标准 `useQuery` 是最小且彻底的收口。
5. 不做的后果：用户搜索持续触发冗余 `overview` 请求，跨标签切换无法复用 `QueryClient` 的 `staleTime` 缓存，写操作后继续产生双倍读取请求。

结论：全面改为标准 `useQuery`（含 `identity`），按视图声明 `enabled`，写操作仅按受影响查询键失效，外观与文案零变化，见[进展记录](PROGRESS.md#第五轮后台控制面-react-query-状态与请求收口2026-12-05)。

### 第六轮批次三：零引用导出门禁私有根修复与残余死依赖清理（R6-门禁与清理）

1. 问题与受益者：依赖 `unused-exports:check` 与包依赖清单维护仓库边界的开发者。此前 `validate-unused-exports.mjs` 把每个非测试文件的非导出顶层声明无条件加入生产根，导致死导出类（`PgResourcePromotionRepository`）的私有辅助函数反向保活了 5 个已暴露在公开入口的死契约；规则二也未覆盖 `runtime-ts/packages/` 内的非公开定义；同时 `apps/api` 与 `packages/chat-ui` 残余 3 项零引用的依赖声明，`TASKS.md` 存在重复与过期状态行。
2. 依据：静态扫描与 `validate-unused-exports.mjs` 图分析证实，移除非导出顶层声明作根并将规则二扩至 `runtime-ts/packages/`（排除仅经 `/testing`、`/smoke-env` 导出的定义）后，精准暴露 `PgResourcePromotionRepository` 及其 5 项公开导出（D-6.1）、4 项明确包内测试接缝（`PgRunExecutionSetup`、`InitializeRunExecutionInput`、`bootstrapRuntimeAccess`、`bindTestingPiModelContextCapability`）以及仅剩 `smoke-env.ts` 单一调用方的 `packages/sandbox/src/env-text.ts`（`normalizedOptionalText`）；`git grep` 确认 `apps/api` 无 `@hoox/tool-router` 与 `jose` 引用，`packages/chat-ui` 无 `@hoox/ui-theme` 引用。
3. 代价与风险：收紧 `validate-unused-exports.mjs` 判定逻辑并补齐反例与规则二测试；删除单调用方 `env-text.ts`（内联至 `smoke-env.ts`）；移除 3 项未用依赖并同步 `pnpm-lock.yaml`；更新 `repository-map.md`、`TASKS.md` 与 `PROGRESS.md`。风险在于私有辅助可达性变动可能误伤依赖顶层变量初始化副作用的模块，已通过全仓 1,009 文件检查与完整 `pnpm check` 验证无误报。
4. 更省的办法：只手动把 D-6.1 导出加到文档清单而不修门禁，私有根漏洞会继续放行未来新增的死导出类及其依赖链；只修私有根不扩至共享包非公开定义，则 `PgResourcePromotionRepository` 这类包内死类仍被规则二漏过。
5. 不做的后果：死类私有辅助持续反向保活公开死契约，`apps/api` 在依赖图上继续携带不存在的 `@hoox/tool-router` 虚假边，台账继续保留过期状态误导维护者。

结论：修复私有根盲区并将规则二扩至全部 `runtime-ts/packages/`（排除 `/testing`、`/smoke-env`），删除未用脚本辅助与 `env-text.ts`，清理 3 项未用依赖及台账过期行，详见[进展记录](PROGRESS.md#第六轮批次三零引用导出门禁私有根修复与残余死依赖清理2026-12-05)。
