# 架构熵审计

时点证据：2026-12-03，`main@4fd405a7`。先区分真实重复、边界缺口与应保留的独立实现，再按[任务池](TASKS.md)选择闭环。候选不是删除许可：同形代码可能代表不同故障、权限或版本语义。

| 检查维度 | 候选／边界偏差及直接证据 | 裁定或保留理由 |
| --- | --- | --- |
| UI 组件与设计系统 | `ui-theme` 提供品牌与 CSS，`chat-ui` 提供对话和 Markdown；`web`、`admin-web` 各维护页面组件与样式；后台四处自行拼通用操作失败回退 | 前端分片验证像素与交互等价；Ant Design 与工作台视觉边界不是必须统一的重复 |
| 业务逻辑与领域模型 | `workspace` 的 `materializer`、`publisher` 两份当前会话读取、可信 Scope 比对及当前 manifest 限额投影。Worker 的 `workspace-runtime` 在启动/交接分别调用它们 | 同一规则合并到已有包内边界；挂载、发布、历史策略和授权检查仍分别保留 |
| API 接口与数据契约 | `api` 的 `http.ts` 和 `skill-admin-api` 的 `app.ts` 自行读取 raw headers，在重复认证/幂等头时不能被框架拼接代替；`protocol` 根入口导出 `evaluationRedesignFixtures`，全库已知消费者是本包契约和后台 UI 测试 | 可评估单一 raw-header 适配，但先锁定重复头/优先级行为。根导出即契约，先核发布范围；不手改生成 SDK |
| 状态管理与数据流 | `run-worker`/telemetry 有类型环；用户端 `api`↔`user-app-client` 有类型环；工作台 SSE 后轮询，对话与后台 Query 缓存独立 | 只消除表示同一状态的无主镜像或倒置的类型依赖；SSE+轮询对账和服务端 Run 不合并 |
| 数据访问与缓存 | `pg-run-dispatch` 与 `pg-thread-input` 均有 `restoreRun`，依赖同形 SQL 列别名；多个仓储自行做时间戳/SQLSTATE 转换 | 先锁定 Run 往返和空值；列形状不同的投影不直接合并，迁移/原有数据不改 |
| 配置与环境变量 | Worker、Scheduler 的 `parseEnabledSandboxProviders`／`parseSandboxProviderKey` 同形；API、Worker 重复检查生产进程不得继承开发身份变量；环境样例由 `scripts/{env-contract,production-env-contract}.mjs` 校验，各进程另有 schema | Provider 列表可同源，服务特有组合必填与秘密检查不能删；开发/生产契约各保留其职责 |
| 错误处理与重试 | Sandbox Cube/E2B 各自手写 Promise delay 和超时归一；SDK 重试传输，Worker 重试外部副作用前要先区分未知，Scheduler 有重试/对账周期 | 通用等待原语可去重；不合并重试预算、取消后必须等待的完成屏障或不同未知结果语义 |
| 日志与可观测性 | `agent-worker` 有 OTel、逻辑轨迹 Blob、可选原始模型报文和开发镜像；`trajectory` 有独立投影 | 已知用途分别为外部观测、审计详情和本地诊断；不要把采样日志或开发镜像接到业务恢复，不放宽脱敏 |
| 权限与认证 | 身份桥接、后台身份、RLS 按权限/主体分层；团队邀请和用户端功能开关正在并行修改 | 不是重复门禁；只考虑有真实测试证明的等价整理，团队与开关等 #176 合并后 |
| 命名、目录与模块边界 | `deps:check` 原先检查已知方向和声明，无全局清单环约束；源码有 10 组含类型的环，详见[地图](MAP.md#依赖图与循环)；Workspace 前置校验有各自私有副本 | 复用现有 Gate 检查新的内部运行依赖环；有实际所有权代价再整理类型环 |
| 工具函数与公共基础设施 | Scheduler 的 Sandbox 清理和 Thread Sandbox 生命周期有同形 `start` 定时/单飞、`close` 排空；`thread-title` 有相似 `close`；多个 `isRecord` 虽同形但分别守模型、SDK、配置等边界 | 先验证 timer、错误回调、runOnce、stop/drain 再考虑共用；不要建泛用 utils 来迁移一行类型守卫 |
| 测试、构建与开发工具链 | Vitest 单测与服务集成使用不同 config，Playwright 有浏览器入口；Web 和 Admin Web 的 Vite 开发代理具有同形内部路径过滤和安装来源处理 | 测试配置等 #172 合并后；代理归前端分片，先用契约测试证明限制/代理匹配顺序不变 |

取证口径：从 Workspace manifests、实际装配入口、共享包导出、既有架构文档及调用点逆推，不从命名推断无消费者。外部设计稿（团队邀请、用户端 P3、导航及空态）用来确认规划边界，不视为已上线行为。按路径及语义避让 #172、#176；不能证明外部消费者不存在的导出、部署脚本或已有数据不删除。
