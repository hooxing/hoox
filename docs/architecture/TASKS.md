# 架构治理任务池

状态：进行中。此页是实施顺序和候选清单，不是当前契约；当前事实见[地图](MAP.md)，证据见[熵审计](ENTROPY.md)。估算使用相对值，不承诺工期。每批开工前在对应条目回答以下五项；不能证明价值的条目标记「价值不明」，保留但不实施。

1. 解决谁的什么问题？
2. 有什么缺陷、重复修改或真实调用方作为依据？
3. 改动量、风险和长期维护的代价是什么？
4. 有没有更省的办法？
5. 不做会怎样？

| ID／状态 | 问题及真实调用方 | 备选 → 选定及理由 | 风险／价值与成本 |
| --- | --- | --- | --- |
| E01 · 完成 | `WorkspaceMaterializer`、`WorkspacePublisher` 各维护 Session 读取分类、当前 manifest 限额、可信 Scope 比对；Worker `workspace-runtime` 实际调用两入口 | 保持分开／基类／包内共享 → 用既有 `application-support` 统一三项规则，不上提业务流程；删除两边私有副本 | 用例覆盖 known/unknown、非法 Session、范围和历史策略；高／低 |
| E02 · 完成 | 依赖声明可形成未被具体禁边覆盖的环，影响 pnpm build/deploy 拓扑；`pnpm check` 与 CI 已调用 `deps:check` | 相信构建各自报错／引入依赖分析器／复用清单检查 → 最后一种，输出实际闭合路径；作用域限主 Workspace 运行依赖，测试边不按运行环处理 | 作用域和可选/对等字段须一致；高／低 |
| E03 · 完成 | Worker、Scheduler 进程入口用同一份部署输入却各自选择 Provider；空部署支持（`b92c1be0`）曾在两处同步修改，给部署维护者增加双份变更与验证 | 仅建一致性检查仍保留双份实现；直接删除任一处会失去进程校验；生成 schema 范围过大 → 复用现有 `@hoox/sandbox` 包归并选择规则，凭据留在各进程。不做则未来同一配置可能被两进程不同解读 | 两个调用点加纯解析器和测试，无新依赖；风险是默认值、诊断或列表顺序漂移；中／低 |
| E03b · 完成 | API 与 Worker 生产入口以同一组 `DEV_AUTH_*` 拒绝复制的开发身份配置 | `process-runtime` 持有共同键及拒绝规则；仅 API 追加 Demo 键，保留各入口的调用时机 | 不改配置 Schema、空值拒绝或诊断，详见下方五问 |
| E03c · 完成 | #179 复审用等价副本替换共享 Provider 选择，已有行为测试仍通过；Scheduler 默认项不在列表的进程级覆盖缺失 | 不跟进／加静态规则／用调用点契约 → 捕获两个入口绕过选择器或丢弃选择结果，补 Scheduler 真实诊断 | 无运行改动；中／低，详见下方五问 |
| E04 · 完成 | Scheduler 的 Cleanup 与 Thread Sandbox 生命周期轮询重复维护单飞、定时和排空规则，生产装配同时执行两者 | 仅加契约测试／上提通用轮询／Scheduler 内共享 → 选最后一项并测两个入口；持久意图、诊断与远端栅栏仍各自拥有 | 风险是时序、重入与关停；中／低，详见下方五问 |
| E05 · 价值不明 | Cube、E2B 和少数 Node 调用方各有三行 Promise 等待；协调预算、取消规则并不共用 | 改用 `node:timers/promises`／保留 → 无漂移证据，不为去掉几行改动时序敏感路径 | 暂不改，详见下方五问 |
| E06 · 完成 | API 授权、空间选择、上传、SSE 与 Skill Admin 认证、幂等重复实现原始头读取 | 共用 `process-runtime` 的无框架读取器，各调用方仍拥有处理缺失、空值和多值的规则 | 不合并认证与幂等，详见下方五问 |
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
| E22 · 完成 | API 游标、Identity、Persistence、Resource 和 Tool Router 重复实现等长字节比较 | 各自保留／复用 Identity 的 API Key 专用函数／复用已有共同依赖 → `@hoox/domain` 持有通用字节比较 | 只替换等价比较，保留 JWT 补零和本地口令的例外调用点 |
| F01 · 完成（前端分片） | 管理端 `formatTimestamp` 与 `formatAgentTimestamp` 语义相同但各有一份实现 | 保留两份／统一到 `format-time.ts` → 统一，删除两份旧定义并迁移 7 个调用方；[PR #178](https://github.com/hooxing/hoox/pull/178) | 外观零变化，行为基线与防回归契约测试覆盖；低/低 |
| F02 · 完成（前端分片） | 管理端 5 个文件各自抄写的 `AdminApiError` 判定与“操作未完成”文案 | 保留各页／统一到 `admin-error-message.ts` → 统一，`external-tool-forms` 保留 400 专用文案；[PR #178](https://github.com/hooxing/hoox/pull/178) | 用户文案不变；低/低 |
| F03 · 待决定（前端分片） | 管理端日期格式化语义不一致：缺失值有的显示“尚无活动”，非法值有的显示“—”，有的原样返回 | 统一语义／保留各页 → 先决定统一语义；可见文字变化需设计确认 | 需设计稿；中/低 |
| F04 · 价值不明（前端分片） | 管理端 5 个 API 类各自做成功信封解析与“无法识别的数据”错误映射（`AdminControlApi`、`EvaluationRedesignApi`、`RunExplorerApi`、`IntegrationApi`、`api.ts`） | 各自保留／抽取共享解包函数 → 先补错误映射基线测试，再抽取，保留各类的错误子类与幂等逻辑；`AdminControlApi`/`EvaluationRedesignApi` 的幂等与重试路径不改 | 权限与幂等边界须等价；中/中 |
| F05 · 待评估（前端分片） | 安装与登录页 `admin-access.tsx` 的 `request` 与 API 类错误映射不同，文案面向首次登录 | 统一／保留 → 暂保留，待确认安装页文案是否允许统一 | 安全提示文案；低/低 |
| F06 · 待主人确认（前端分片） | 后台 `formatBytes` 固定一位小数并显示 KiB／MiB；用户端 `formatArtifactSize` 显示 KB／MB，位数随大小变化 | 维持原样／统一可见契约 → 两者不等价；是否统一由设计确认，暂不建共享包 | 跨应用且改变文案，详见下方五问 |
| F07 · 完成（扫描结论，前端分片） | 用户端 `formatDate` 与管理端时间格式语义不同（只显示月日、非法值抛错）；`accountErrorMessage` 只有用户端一处定义，无同语义副本；两应用 knip 扫描得 27 个未用函数／常量导出（4 个定义后无引用）、28 个未用类型导出、3 个未用依赖，另有 2 个 knip 误报文件 | 逐项核对后不合并，无价值明确项，本批不改代码 → 候选分别记入 F09–F12 | 低/低，详见下方五问 |
| F08 · 等 #176 合并（前端分片） | 团队、邀请、功能开关相关前端文件 | 本轮不碰 → 等 #176 合并后重建基线 | 高/中 |
| F09 · 待决定（需设计稿，前端分片） | 同一 `RunStatus` 的可见文字在两应用不一致：管理端 `runStatusLabels` 为「运行中／等待回答／成功／失败」，用户端 `statusLabel` 为「执行中／等待输入／已完成／执行失败」 | 统一文案／保留各端 → 保留，待设计确认 | 可见文字变化需产品确认；低/低 |
| F10 · 完成（前端分片） | 管理端 `AgentPublishGateModal`（别名）、`formatBpsAsPercent`、`gateStateInfo` 与用户端 `canCreateThread` 在定义后无引用；其余约 23 个 knip 导出仍被本文件内部使用 | 删除或去掉导出／保留 → 删除 4 个死符号及其别名；23 个内部辅助保留原样（去导出无收益）；`AgentPublishModal` 本体仍被发布页引用，只删别名 | 外观与行为零变化，无测试或样式引用；低/低，详见下方五问 |
| F11 · 价值不明（前端分片） | `apps/web/package.json` 直接声明 `remark-parse`、`unified`、`@types/mdast`，web 源码不引用（由 `chat-ui` 持有） | 删除声明并更新锁文件／保留 → 保留；不影响包体与运行，只减少声明 | 锁文件变动大于收益；低/低 |
| F12 · 价值不明（前端分片） | 用户端 `formatDate` 对非法时间戳会抛 `RangeError`（管理端同类显示“—”）；`lastFileAt` 在服务端 DTO 受 IsoTimestampSchema 约束，客户端不做解析，未观察到故障 | 加兜底／不改 → 不改；若需防御，作为独立缺陷另开评估 | 仅在数据异常时崩溃，无已发生证据；低/低 |
| F13 · 完成 | 发布门槛已下线；服务端只剩旧阻断错误的类型和映射，没有发出路径 | 主人批准删除旧错误码，同步移除协议分支、客户端识别与文案、对应夹具 | 仍用 `409 CONFLICT` 报告真实发布冲突；评测只作参考，见[现状](agent-definition.md#发布与评测参考) |
| F14 · 保留共享（载荷待决定） | 独立核查 A：用户工作台与后台共用浏览器会话键，最小可读载荷不一致 | 按 [Demo 同源登录契约](../operations/demo-cd.md#当前拓扑) 保留共享键；记录双向读写及拒绝场景，不禁用共享 | 不改认证运行逻辑；是否收紧载荷与清理语义待主人决定 |
| F15 · 完成 | 独立核查 F：管理端 Skill 元数据预填与申请详情的来源地址判定分叉 | 在既有 `skill-metadata.ts` 收口 HTTP(S)、凭据与长度规则，保持链接目标；与团队前端 PR #191 仅交叉 `app.tsx` 的迁移 | 不改样式、接口或配置；中／低，详见下方五问 |
| H · 完成（附件下载名） | Artifact 服务与 API 各有一份规则，API 副本供交付物、历史文件及资源下载路由使用；Windows 保留名、emoji 边界与控制字符的结果不同 | 共用 `@hoox/artifact` 导出并删除 API 副本；沿用服务的保留名与截断规则，清理 Cc／Cf 而不拒绝下载 | 仅改变附件下载名；不改头编码与授权，见[下载与预览](workspace-and-files.md#下载与预览) |

## 待主人确认

| ID／状态 | 问题及真实调用方 | 备选 → 当前选择 | 风险／价值与成本 |
| --- | --- | --- | --- |
| D01 · 待主人确认（需设计稿，前端分片） | 工作台和后台的组件统一若改变视觉、交互或空态，影响两侧真实用户 | 先保持现状／按新设计稿统一 → 保持现状，结构治理单独进行 | 产品与无障碍验收；中／高 |
| D02 · 待主人确认 | 如拆 `persistence` 或 Worker 部署进程，需要迁移 Repository 消费方和协调边界 | 进程拆分／使用现有职责子入口 → 先使用子入口并遵守依赖方向；没有可验证收益不拆 | 发布、栅栏、回滚、安全边界；待估／高 |
| D03 · 分批实施 | 第 1 批收口内部包导出，验证仓内生产和测试均从正式入口导入；第 2 批删除本地开发旧环境变量与启动参数；第 3 批移除旧导入可用范围与未使用 Skill 错误码；第 6 批移除 Demo 旧拓扑回滚兼容 | 项目尚无部署、Demo 数据不重要，允许移除经盘点的兼容层；第 4 批起暂缓。不修改已执行迁移、不改变现行公开 HTTP 契约，Demo 保留同拓扑回滚、迁移保护与首次安装 | 持久旧格式须单独追踪现行写入方；第 1、2 批不涉及存量数据，第 6 批不涉及迁移或存量数据 |
| D04 · 待主人确认 | 合并身份/权限门禁或改变诊断数据采集会影响 Tenant 数据的可见性 | 等价整理／改变授权或留存 → 只做验证过的等价整理 | 安全和隐私边界，产品确认与故障测试；待估／高 |
| D05 · 待主人确认 | 规范 JSON 黄金测试锁定现状；键序、非法值与数组规则不等价，摘要已被保存或用于恢复比对 | 保留现状；如要统一，先批准分契约版本化与迁移方案，不原地切换 | 旧幂等回执、Revision/Snapshot、Tool Permit 和历史恢复可能失配；高／高，见下方五问 |

## 开工前价值审查

### D05 规范 JSON 摘要兼容性价值审查

1. **谁的问题**：维护幂等重放、外部工具版本、Agent Revision 和 Run/Thread 恢复的维护者。审计 I 节标题记为 9 份，但逐项数有 11 个实现；下表以列出的真实入口为界。黄金测试是现状证据，不把这些编码定义成统一契约。
2. **实际差异与消费者**：在本批黄金向量的 `Z`、`a`、`Å` 三个键上，码元顺序为 `Z, a, Å`，ICU `en` 为 `a, Å, Z`，`sv` 为 `a, Z, Å`。直接拼接字符串的实现按排序结果输出 `"10"`、`"2"`；重建对象再 `JSON.stringify` 的实现先输出整数索引 `"2"`、`"10"`。对带 `undefined` 和非有限数值的探针，行为如下；上游校验可能已拒绝探针，不能据此断言数据库已有非法 JSON 或已发生故障。

   | 实现和入口 | 现有编码／摘要行为 | 持久化或比较位置 |
   | --- | --- | --- |
   | `domain/external-tool`：规范化、校验工具 Schema | 码元序，先规范化 Schema 的 `required` 和枚举；原语不滤 `undefined`，但受控 Schema 先去除缺省字段、拒绝非法枚举 | [0005](../../runtime-ts/packages/persistence/migrations/0005_external_tools.up.sql) 的 `external_tool_versions.input_schema_digest`；读取版本时按 Schema 重算。发布仓储写入的是领域生成的摘要，不是下一行的命令摘要 |
   | `persistence/pg-external-tool-admin`：管理命令及发布租约 | 码元序、直接拼接；省略对象 `undefined`、数组显式 `undefined` 留空、非有限数字编码为 `null` | [0012](../../runtime-ts/packages/persistence/migrations/0012_external_tool_admin.up.sql) 的 `external_tool_admin_commands.request_digest`、`external_tool_admin_publish_claims.request_digest`；幂等重放、租约竞争与接管都比较 |
   | `persistence/pg-agent-definition`：命令重放及 Revision 读写 | 默认 ICU locale、直接拼接；对象 `undefined` 输出字面 `undefined`、数组显式 `undefined` 留空、非有限数字编码为 `null` | [0004](../../runtime-ts/packages/persistence/migrations/0004_agent_definitions.up.sql) 的 `agent_definition_commands.request_digest`、`agent_revisions.content_digest`（含固定种子）；[0007](../../runtime-ts/packages/persistence/migrations/0007_run_agent_snapshots.up.sql) 的 `run_agent_snapshots.revision_digest` 复制 Revision 身份，插入策略还比较正文和摘要 |
   | `context-policy/model-aware-budget`：`policyHash` | 默认 ICU locale；对象或数组中的显式 `undefined` 抛错，数值分支未检查有限性，最终 `JSON.stringify` 把非有限数字写为 `null` | 无同名独立列；Pi 将其纳入 `promptPolicyHash`，[0001](../../runtime-ts/packages/persistence/migrations/0001_baseline.up.sql) 的 `runtime_rollout_streams.prompt_policy_hash` 是派生值，恢复时比较 |
   | `pi-adapter/ptc-tools`：SDK 工具描述和参数 Schema | 工具名及 Schema 键用 ICU `en`，`required` 数组另用码元序，其余数组保序；由 `JSON.stringify` 处理 `undefined` 和非有限值 | 不单独存 SDK 摘要；SDK 是模型可见工具定义，序列化后的完整工具定义参与预算 `toolSchemaDigest`，间接影响上行的 Rollout 兼容身份，也会改变模型请求字节 |
   | `run-contracts/mutation-protocol`：mutation、Outbox、Workspace、投影及通用协议摘要 | 码元序重建对象；跳过对象 `undefined`，拒绝数组显式 `undefined`、拒绝非有限数值 | 见 [0001](../../runtime-ts/packages/persistence/migrations/0001_baseline.up.sql)：`mutation_receipts.command_digest` 和 `receipt` JSONB 内的 Workspace `changeDigest`，`cleanup_outbox.identity_digest/payload_digest`、`runtime_alert_outbox.payload_digest`、`sandbox_lifecycle_unknown.payload_digest`、`run_execution_inputs.initial_projection_digest`、`runtime_rollout_checkpoints.projection_digest`。通用 `digestCanonical` 另覆盖保留的证据和幂等事实，如 `runtime_rollout_entries.body_digest`、`thread_context_compaction_replacement_items.message_digest`、`thread_context_compaction_checkpoints.policy_digest` |
   | `run-contracts/thread-history`：历史生成和验证 | 默认 ICU locale 重建对象；跳过对象 `undefined`，拒绝数组显式 `undefined`、拒绝非有限数值 | [0001](../../runtime-ts/packages/persistence/migrations/0001_baseline.up.sql) 的 `runtime_subagent_conversations.history_digest` 及 `history` JSONB 内 `digest`、`thread_context_history_audits.history_digest`、`thread_context_compaction_checkpoints.source_history_digest/replacement_history_digest`；读取替换历史时重算后比对 |
   | `tool-router/tools`：Sandbox 准备及许可消费参数 | 码元序重建对象；`JSON.stringify` 省略对象 `undefined`，把数组 `undefined` 和非有限数字写为 `null` | [0001](../../runtime-ts/packages/persistence/migrations/0001_baseline.up.sql) 的 `external_effect_permits.args_digest`、发布意图中的 `workspace_artifact_publication_intents.tool_args_digest`；签发、消费和 Workspace 发布栅栏使用 |
   | `tool-router/external-tools`：真实参数与 Playground Mock | 码元序、直接拼接，拒绝显式 `undefined`、非有限数字和非普通对象（允许 null 原型） | 真实参数的 SHA-256 写入 [0001](../../runtime-ts/packages/persistence/migrations/0001_baseline.up.sql) 的 `external_effect_permits.args_digest`，也用于已对账重试；Mock 输出文本而非摘要 |
   | `tool-router/client-tools`：Playground 客户端 Mock | 与外部工具编码相同，但无对象原型检查 | Mock 规范文本不单独存摘要；改变输出会改变模型可见文本（按字节截断），不是 Playground 输入的请求摘要 |
   | `agent-worker/project-model-wire-trace`：诊断文件 | 码元序重建对象并省略对象 `undefined`，数组 `undefined` 和非有限数字变成 `null`；两空格缩进、调用处补末行换行 | Run 事件、启动/阶段耗时及内部轨迹落本地文件；同名文件按字节去重/拒绝覆盖，不是 PostgreSQL 摘要列。模型原始报文走另一条写入路径 |

3. **迁移代价**：统一是数据契约变化。原地切换会让旧命令和外部调用的同键重放误报冲突，正在签发或消费的许可可能失配；旧 Revision/Run 快照或迁移种子可能不再通过校验，旧 Thread 压缩检查点、子 Agent 历史和 Rollout 恢复可能被拒绝；已有诊断文件的重试可能冲突。只存摘要而没有原始载荷的行不能可靠回填，JSONB 也无法还原显式 `undefined` 等非 JSON 值或旧节点的 locale。
4. **更省的办法**：保留旧输出并用黄金向量警示漂移。本条不授权统一。若主人批准，再按契约选择不依赖 ICU 的排序并明确数组、数字和缺省规则；新写入标注算法版本，旧读与幂等重放按版本验证，保留不可重建的旧记录（或经过批准后到期退役）。先盘点存量及历史 locale，再制定升级/回滚、双版本灰度、待处理许可和恢复窗口；需要迁移时只能追加，不改已执行迁移或历史证据。
5. **不做会怎样**：暂未发现线上失败；默认 ICU locale 仍可能跨部署漂移，显式 `en` 也不是跨 ICU 版本的字节规范。保留差异和现有测试，不为减少代码数量承诺有损迁移。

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
4. 只将 `block` 映射为 `allow_with_warnings` 改动更少，但会保留无生产用途的阈值与证据查询；直接移除路由、协议字段或表需要单独确认外部兼容和数据影响。固定返回兼容空结果与 [既有 API 说明](../reference/admin-evaluations.md#agent-发布与旧门槛接口)一致；评测参考继续使用独立批次接口。
5. 不做不影响已迁移环境的实际发布，但保留了迁移前会误导旧调用方的返回值、无生产用途的查询，以及仅为旧判定维持的测试。

### D03 第 3 批：旧导入字段和 Skill 错误码（A7／A8）

1. Agent 配置维护者不应误以为旧可用范围仍然生效；Runtime 维护者不应为不存在的 Skill 失败路径保留专用提示。
2. 现行 YAML 导出 Schema 不含 `definition.availability`，读取端曾在校验前删除它。`SKILL_INCOMPATIBLE` 没有 Runtime 写入路径，只留在类型、提示和历史数据库约束中。
3. 旧文件必须删除该字段后再导入；未知工具码沿用通用失败。用共享解析器、CLI 导入前校验和工具错误投影回归验证，不改已执行迁移、已存历史、`replyLanguage` 持久读取或公开 HTTP 契约。
4. 保留接受旧字段并发警告需要给本地和后台增加输出路径，仍会接受失效的约束；保留错误映射也没有现行发出方。不引入版本分支。
5. 不做会继续静默忽略操作者可能依赖的可用范围，并保持一个未使用的模型提示分支。

### E12 价值审查

1. 问题与受益者：维护 `admin-web` 与用户端本地开发、preview 代理的人。问题是 `/api/internal` 放行门控与 `x-forwarded-for` 安装来源标记在两份 `vite.config.ts` 中各一份。
2. 依据：`878c578f` 在同一提交中向两份配置加入逐字相同的 `bypassInternalApi`，这是仅有的一次双份门控修改；`6002284c` 同时加入 `preserveInstallationSource`。两份当前一致，未观察到漂移。生产不经过 Vite：`Dockerfile.demo` 启动静态服务，`deploy/demo/nginx.conf.template` 另有独立的 `/api/internal` 404 规则。`tests/development-proxy.test.ts` 已对两应用的同一组输入断言内部路径不转发、其余路径转发、远程来源被标记和回环不标记。
3. 代价：要把两个约 25 行函数移到两应用之外。`runtime-ts/apps/README.md` 要求共享逻辑下沉到 `runtime-ts/packages`，因此要么新建包（新增 `package.json`、workspace 依赖、锁文件、tsconfig 与依赖检查接入），要么在 apps 之间增加文件耦合，二者都与该边界冲突。
4. 更省的办法：保留两份，依靠 `tests/development-proxy.test.ts` 的 `describe.each` 捕获行为漂移；若还要防文本分歧，再加一条断言两文件门控函数体一致的契约测试，成本远低于建包。
5. 不做的后果：修改门控时仍需同时改两个文件；只有当两处行为出现差异且测试未覆盖时才会静默漂移。影响限于本地开发与 preview，生产门控不受影响。

结论：价值不明。跨应用共享会与应用边界冲突，建包的代价超过仅有的一次双份修改所带来的收益；本批只记录结论，不改代码。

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

结论：保留共享键和现有授权。缺 `profile` 的写入会覆盖工作台能读取的持久会话；实际后台登录保留 `profile`。后台对工作台令牌仍做服务端准入检查；准入失败清理共享记录的行为与载荷约束留待决定。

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

结论：后台开发令牌保留 `Bearer ` 前缀、UTF-8 编码和拒绝顺序，仅把等长比较换为 `bytesEqualConstantTime`。真实装配测试锁定缺失、异长、等长不同内容及非 ASCII 输入；源码守卫只允许 JWT 补零与本地口令的既有原语调用点。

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
