# CLI 工作流参考

## 对象与权限

- **Definition 和 Revision**。Definition 持有目前对外使用的 Revision。Revision 保存不可变配置。写入前用 `agent revisions` 读取 `definition.generation`，过期时重新读取并核对目标。模型可继承平台默认路由，也可固定供应商、供应商版本与模型 ID。
- **工具与 Skill**。内置工具、已发布外部工具和客户端工具是不同来源。外部工具绑定已发布版本 ID，Skill 按 `skillId + version` 固定。hoox 里运行的领域 Skill 负责业务方法，开发客户端里的 `hoox-admin` Skill 负责后台操作。
- **Tenant 与 Run**。工作区是租户边界。Run 创建时固定 Agent Revision，Attempt 表示一次实际执行。通过 Playground 或评测生成的 Run 和真实用户流量可分别观测。历史筛查只处理终态的 `normal` 和 `api` Run。

使用个人空间工作流授权创建的 Agent 在发布后可由该空间的公开 API Key 显式选择。验收使用隔离空间已获授权的集成 Key，先创建带 `agentDefinitionId` 的 Thread，再创建 Run。对话数据使用合成内容，保留正常来源 `api`。工作台当前绑定的 Agent 由开发者在后台决定。

## 常用操作

运行 `hoox guide` 按任务阅读流程与文档链接，`hoox --help` 查子命令，子命令的 `--help` 给出权限、要点和示例。写请求用 `--input <file.json>`，文件字段以 [管理 API OpenAPI](https://github.com/hooxing/hoox/blob/main/docs/reference/openapi/admin-v1.json) 为准。查询参数用 `--query 字段=值`。也可用 [Agent YAML 格式](https://github.com/hooxing/hoox/blob/main/docs/reference/agent-configuration.md)。

| 动作 | 命令 |
| --- | --- |
| 看权限和目录 | `hoox auth status`、`hoox agent list`、`hoox catalog models`、`hoox catalog tools`、`hoox catalog workspaces` |
| 配置模型 | `hoox model create --input provider.json --json` 创建不含密钥的草稿。将 `credentialSetupUrl` 交给开发者。开发者在后台完成后，用 `hoox catalog models` 取得有效 Revision 和 `versionToken`，再用 `hoox model probe <providerKey> <revision> --input probe.json` 探测。输入字段为 `expectedVersionToken`。 |
| 发布 MCP 工具 | `hoox tool create --input mcp-draft.json` 接受 `draftId`、`settings` 与 `expectedGeneration: 0`。服务需要认证时，把 `credentialSetupUrl` 交给开发者在后台填写凭据。用 `hoox tool probe <draftId> --input probe.json` 和 `hoox tool publish <draftId> --input publish.json`，请求使用目录中的当前 `generation` 作为 `expectedGeneration`。 |
| 发布 Skill | `hoox skill create --input meta.json --dir <Skill 目录>`。输入需要 `canonicalKey`、`displayName`、`publisher` 和 `description`，文件从目录读取，隐藏文件跳过。用 `hoox skill publish <submissionId> --input publish.json`，传当前 `expectedVersionToken`。首次发布需设 `recommended: true`。 |
| 发布 HTTP 工具 | 沿用平台 MCP 工具授权 `external-tools:write`。用 `hoox tool create --http --help` 查看 `settings.httpSpec` 示例，给 `tool create`、`tool update`、`tool publish` 加 `--http`。更新和发布使用草稿回执或 `hoox catalog tools --json` 中 `httpDrafts` 的当前 `generation`。服务需要认证时，把 `credentialSetupUrl` 交给开发者在后台填写凭据，再查目录读取新的 `generation`。不要把密钥写进固定参数。 |
| 试跑 | `hoox playground start --input playground.json`，用 `hoox playground status <tenantId> <runId> --wait` 等回执。`mocks` 里填了的工具返回模拟值，未填的 HTTP 和 MCP 工具真的调用（含写操作）。 |
| 评测 | `hoox eval suites` 列出有后台权限的后台评测集和本工作区的 CLI 评测集。用 `hoox eval create --input suite.json` 新建，用 `hoox eval add-cases <suiteId> --input cases.jsonl` 批量添加合成用例，修改和停用用 `hoox eval save-cases`。`hoox eval start <suiteId> --input launch.json --json` 固定 `expectedContentVersion`、目标 Revision 与并发。单批次读取 `data.batchId`，多批次按 `data.batchIds` 逐个执行 `hoox eval status <suiteId> <batchId> --wait`，再用 `hoox eval results <suiteId> --query batchIds=<批次ID列表>` 比较矩阵。 |
| 发布、回滚与停用 | `hoox agent revisions <definitionId>` 读取当前状态和 `generation`。用 `hoox agent publish <definitionId> <revisionId> --input publish.json` 发布，或给 `rollback` 传当时保存的历史 Revision。用 `hoox agent disable <definitionId> --input disable.json` 停用。写入时以最新的 `generation` 填 `expectedGeneration`。 |
| 绑定用户端 | 勾选「修改用户端设置并申请入口切换」（`user-app:write`）后，用 `hoox user-app status --json` 查 `generation`，再用 `hoox user-app bind <definitionId> --input binding.json --json` 以 `expectedGeneration` 发起预览。把 `confirmationUrl` 交给开发者确认。 |
| Run 诊断 | `hoox runs list --input filter.json` 明确指定空间、Agent 和时间窗。`hoox runs get <tenantId> <runId>` 看 Attempt 和失败阶段。`hoox runs trace <tenantId> <runId> -o trace.json` 导出输入、回复、全部 Attempt 与完整轨迹，按文件里的 `complete` 和 `gaps` 判断是否有缺口。评测用例用 `hoox eval trace <suiteId> <batchId> <caseId> -o case.json`。 |
| 筛查 | `hoox screening preview --input screening.json` 看样本和估算，`hoox screening start --input screening.json` 启动。用 `hoox screening status <tenantId> <batchId> --wait` 和 `hoox screening results <tenantId> <batchId>` 读结果，`hoox screening trends <tenantId>` 按 Revision 看覆盖率和趋势。 |

Agent 上线后可继续追加草稿、试跑和评测。发布或回滚返回 `pending_confirmation` 时，把 `confirmationUrl` 交给发起 CLI 登录的管理员。等后台确认后，再读取当前 Revision 核对切换结果。

使用模型评分前，运行 `hoox eval reviewer-models --json`，把选中的完整引用复制到套件的 `reviewer.model`，再填写 `reviewer.rubric`。已有套件用 `eval update` 修改 `changes.reviewer`。`completed` 表示评审与判定已结算，可能含 `unknown`。启动前用 `hoox eval preview` 核对评审配置。`--wait` 返回退出码 `6` 和 `waitTimedOut: true` 时，用原 ID 继续查询。

断言字段和完整示例见 `hoox guide eval` 与 `eval add-cases --help`。`hoox eval save-cases` 的操作是 `add`（`value`）、`update`（`caseId`、`changes`）和 `retire`（`caseId`）。`eval cases` 按题返回正文，缺少 `content` 的导入用例已脱敏。回写时在 `changes` 里只填实际要改的字段。

按运行 ID 筛查时给 `runIds`，时间范围仍必填且要覆盖它们，去掉 `selection` 和 `limit`。结果回执的 `hint` 列出复用了此前判定的运行。命令因缺少授权被拒时按错误里的选项名称请开发者重新 `hoox login` 勾选。

读用户端真实运行用 `hoox user-runs list`，默认不带 `tenantId`。每位终端用户有自己的空间，后续命令和 `user-screening`（每批一个空间）使用回执里的 `tenantId` 与 `runId`。`hoox agent save` 回执的 `definitionGeneration` 可直接用于发布。

个人空间工作流凭据可预览和发起本空间的筛查。每次最多 50 条，请指定 `limit` 或 `runIds` 并避免 `selection: "all"`。仅接受终态的 `normal` 和 `api` Run，试跑和评测记录不可筛查。匹配为 `0` 时可放宽时间范围或调整 Agent 筛选；指定 `runIds` 含当前凭据有权读取的试跑或评测运行时，`preview` 在 `data.excludedRuns` 列出被排除的运行，`start` 返回 `UNSUPPORTED_RUN_ORIGIN` 字段错误；无权读取的运行按不存在处理。

用 `eval start --help` 查发起参数。对波动用例设置 `repeats`，用 `caseIds` 只补跑新用例；回执中的 `sampleGroupId` 可传给 `eval results --query sampleGroupId=<id>` 查看逐题通过率。用 `eval batches` 找到较早批次。

发布或回滚时在 JSON 中写明 `reason`。用 `agent decline` 记录草稿不发布的决定和原因，回执的 `outcome` 为 `not_published`，版本历史的 `publicationDecision` 保存该决定。

要使用终端用户的真实对话，先确认 CLI 另有这项委托权限。使用 `hoox user-runs list` 缩小 Agent、版本和时间范围，从回执取得租户与 Run，再用 `hoox user-runs trace` 导出必要证据。按单一租户使用 `hoox user-screening preview`、`start`、`status` 和 `results`，每批最多 50 条。

## 脚本评分

**评测会真的调用工具，请接测试系统。** 先核对 Agent Revision 的绑定，让业务测试服务保存其收到的调用编号。只用开发者已配置的测试库客户端查询记录。

1. 用 `hoox eval create --input suite.json --json` 建集，取 `data.suiteId`。将贷款题写成 JSONL 一行 `{"name":"贷款 24 期","inputText":"给 C-2048 申请 80000 元贷款，分 24 期。","assertions":[{"kind":"local_grader"}]}`，运行 `hoox eval add-cases SUITE --input cases.jsonl --json`。
2. 按[贷款脚本示例](https://github.com/hooxing/hoox/blob/main/docs/reference/cli.md#用本地脚本评分)在项目里实现 `evals/check-loan.mjs`。从标准输入读题名、题目、最终回复和工具调用。用 `create_loan` 的 `idempotencyKey` 查测试贷款表，比较实际传参和记录的客户、金额、期数。期数是 12 时输出 `{"passed":false,"score":0,"reason":"贷款期数是 12，题目要求 24"}`。查询报错时把诊断写到标准错误并非零退出。
3. 从 `hoox agent list --json` 取 AGENT。运行 `hoox eval run SUITE --agent AGENT --json -- node ./evals/check-loan.mjs`，评草稿时在分隔符前加 `--revision REV`。保存批次号和 `data.items`。有题未得到有效脚本判定时，命令以退出码 `7` 结束（`ok` 为 `false`，标准错误末尾说明几道题未评上，已有旧判定的保留原判定）；题目未通过不影响退出码。脚本报错后修好，用 `hoox eval run SUITE --batch BATCH --json -- node ./evals/check-loan.mjs` 重评原批次。
4. 用 `hoox eval results SUITE --query batchIds=BATCH` 看矩阵，或用 `hoox eval case SUITE BATCH CASE --json` 读单题。后台评测集结果可展开「脚本评分」查看通过、未通过、可选分数和理由。

## 失败时的处理

- CLI 提示可能是平台问题时，按 `hoox guide issues` 判断、查重并提交 issue。
- `401` 或 `403` 先确认凭据和实际 scope。正文权限须覆盖对应空间。模型与全局密钥由后台单独管理。
- `409` 时读取对象与当前版本，按差异重新决定目标。网络断开且提交结果未知时，先按回执或对象查状态。需要显式幂等键时，用 `hoox agent create --input agent.json --idempotency-key <key>` 新建，或用 `hoox agent save <definitionId> --input revision.json --idempotency-key <key>` 追加草稿。两者接收请求 JSON，`validate` 和 `push` 接收 Agent 配置 YAML。JSON 的 `versionNotes` 写这版改了什么，最长 2000 字。`hoox push` 自动生成键。确认未提交且允许重放时，保留相同请求和原键。
- 接到字段路径时，回到输入文件和目录修正。外部依赖失败时查看 Attempt 及最小必要证据。调用工具失败与业务回复错误可能需要分别修复。
- 数量有限的合成用例适合比较两个 Revision 的反应。用受控普通流量验证发布后的实际筛查，记录来源、样本数量、时间窗和覆盖率。证据不足的筛查项先人工或按权限复核。
