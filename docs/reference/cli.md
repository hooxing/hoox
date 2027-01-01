# hoox 命令行

[English](cli.en.md)

本文面向用配置文件管理 Agent 的平台管理员与 CI 调用方，定义 `hoox` 的命令、凭据、输出和失败语义。[Agent 配置文件](agent-configuration.md)拥有 YAML 字段与后台导入导出接口的契约。

## 安装

需要 Node.js 20 或更高版本。安装后可用 `hoox` 命令。

```sh
npm install -g @hooxing/hoox-cli
hoox --version
hoox --help
```

从使用 CLI 的项目目录运行下面的命令，为 Claude Code 与 Codex 安装 `hoox-admin` Skill。

```sh
npx skills@1.12.2 add hooxing/hoox --skill hoox-admin --agent claude-code --agent codex
```

### 界面语言

帮助、`guide`、报错、提示和帮助里的示例有中文和英文。`HOOX_LANG` 优先，其次依次取 `LC_ALL`、`LC_MESSAGES`、`LANG`；以 `zh` 开头时用中文，其他值（含 `C`、`POSIX`）用英文。这些变量都没有设置时（常见于 Windows）按运行时的系统区域选择。

语言只影响给人读的文字，包括错误的 `message`、`nextOperation`、`hint`、轨迹缺口说明和隐藏邮箱后的称呼。`--json` 的结构、字段名、错误码、字段 `path` 和退出码与语言无关。后台接口返回的字段说明和正文保持原文。

### 从源码构建

在仓库根目录通过工作区包 `@hoox/cli` 构建并验证 CLI。

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @hoox/cli... build
node runtime-ts/packages/cli/dist/hoox.js --help
```

运行 `npm pack ./runtime-ts/packages/cli/dist` 可生成 tarball，其中包含可执行文件、源映射、使用说明和许可证。用 `npm install -g` 安装命令输出的 `.tgz` 文件。

## 后台凭据与连接

CLI 访问后台控制面。地址使用后台 API 的 origin，例如 `https://control.example.invalid`，省略路径、查询、片段与用户信息。远程地址必须使用 HTTPS，本机 `localhost`、`127.0.0.1` 和 `[::1]` 可用 HTTP，开发默认管理 API 端口为 `3003`。CLI 不自动加载 `.env`。

用 `hoox login <后台地址>` 登录并保存当前部署。用 `hoox use <后台地址>` 在已登录的部署间切换。普通命令优先使用 `HOOX_URL`，否则使用已保存的地址。`hoox login` 省略地址时沿用同一顺序，显式指定地址时以参数为准。

Demo 可用 `hoox login https://admin.hooxing.cv`。Demo 代理仅将 CLI 操作目录中配置的路由及 `hoox_at_` 凭据交给后台凭据校验。

凭据依次从 `--token-file <file>`、`HOOX_TOKEN` 和当前后台地址的登录凭据读取。文件可以带结尾换行，最大 8192 字节。CLI 避免在命令参数、输出与错误中显示明文凭据。

平台管理员在浏览器打开终端给出的链接并核对授权码。选择权限后，CLI 取得使用时自动续期的令牌，按后台 API 地址保存在 `~/.hoox-cli`。关闭窗口后可以从终端继续等待。浏览器授权请求在 10 分钟后到期。使用 `--no-browser` 时，CLI 只显示链接。令牌自签发或最近一次通过身份和作用域校验起有效 30 天，同一令牌可供多个终端并行使用。用 `hoox auth status` 查看当前到期时间和续期规则。旧令牌按原时间到期，过期后重新运行 `hoox login`。后台「后台凭据」页面可查看上次使用时间和到期时间，也可撤销令牌。后台网页与控制 API 的地址不同时，部署方须按[自托管说明](../operations/production-readiness.md#cli-登录与代理)配置授权页。

`HOOX_CREDENTIAL_DIR` 可指定保存登录凭据和当前后台地址的目录。Unix 系统要求目录和文件的权限分别不超过 `0700` 和 `0600`。

无浏览器时，可在后台创建同样自动续期的令牌，通过标准输入运行 `hoox login --token-stdin`。后台只显示一次手动创建的令牌。达到有效令牌上限时，在后台撤销不用的令牌后重试。可用受保护文件或 CI Secret 传递。在交互式 Bash 中，可以隐藏粘贴内容。

```bash
read -rs HOOX_PASTED_TOKEN
printf '%s' "$HOOX_PASTED_TOKEN" | hoox login https://control.example.invalid --token-stdin
unset HOOX_PASTED_TOKEN
```

`hoox logout [<后台地址>]` 撤销当前后台地址上 `login` 保存的凭据，再删除本机副本。省略地址时与 `login` 一样取 `HOOX_URL` 或已保存的地址，其他地址的登录不受影响。凭据只能撤销它自己，撤销记入该凭据所属管理员名下的审计。

- 服务端确认已撤销，或确认凭据此前已失效，退出码为 `0`；本机没有该地址的凭据时同样为 `0`。
- 无法确认时（网络不通、入口拒绝、服务端错误）本机凭据仍会删除，命令以 `REVOKE_UNCONFIRMED`、退出码 `4` 结束。服务端授权可能仍然有效，需到后台「后台凭据」页面撤销。
- `--token-file` 和 `HOOX_TOKEN` 传入的令牌不会被撤销。用 `hoox login --token-stdin` 保存的令牌可能是在后台手动创建、别处也在用的；`logout` 会连它一起撤销，共用它的其他终端或 CI 随即失效。

写入权限包含读取。授权时选择个人空间工作流，可在该空间创建 Agent、发布和回滚、试运行、评测，以及读取受审计的运行原文、轨迹与筛查结果。通过工作流创建的 Agent 在发布后仅可从该空间的 API 使用。将它绑定到用户端入口需要在后台确认。创建手动令牌时也可选择该权限。CLI 读取原文时会提示这可能是终端用户的真实对话。

个人空间工作流凭据可用 `hoox screening preview` 和 `hoox screening start` 预览和发起本空间的筛查，并查询状态、结果与趋势。每次最多 50 条，须填写不超过 50 的 `limit` 或提供不超过 50 个 `runIds`。`selection` 可省略或设为 `suspect`、`recent`、`random`。筛查只接受已进入终态的普通运行和公开 API 运行（`normal`、`api`），试跑和评测记录不可筛查。指定 `runIds` 含当前凭据有权读取的试跑或评测运行时，`preview` 在 `data.excludedRuns` 列出因 `unsupported_origin` 被排除的运行并附带 `hint`，`start` 返回 `400` 及 `UNSUPPORTED_RUN_ORIGIN` 字段错误；当前凭据无权读取的运行按不存在处理。

试跑和评测产出的文件可在后台对应 Agent 的「运行记录」页签打开该 Run，在「产物」中下载。要从命令行下载，运行 `hoox login` 并勾选「下载本人个人空间里试跑和评测交付的文件」。既有凭据续期时保留原权限。授权只覆盖本人个人空间的试跑和评测交付，不含真实用户对话中的文件。

用 `hoox runs artifacts <tenantId> <runId>` 查看已发布文件的 ID、文件名和字节数。用 `hoox runs download <tenantId> <runId> <artifactId> -o <file>` 下载指定文件。两个操作均记录审计。CLI 校验完整文件的大小和 SHA-256 摘要后原子落盘，拒绝覆盖已有文件。

浏览器授权页单独列出平台 MCP 工具和 Skill 的发布权限。已有凭据沿用签发时的权限，增选权限需要重新登录。运行 `hoox auth status --json` 可查看当前凭据的 `delegatedScopes`。

### 发布 MCP 工具与 Skill

```sh
hoox tool create --input mcp-draft.json --json
hoox catalog tools --json
hoox tool probe draft_example --input generation.json --json
hoox tool publish draft_example --input generation.json --json
hoox skill create --input skill-submission.json --json
hoox skill publish submission_example --input publish-skill.json --json
```

MCP 草稿只接收 `draftId`、`settings` 和 `expectedGeneration: 0`。未配置凭据的草稿返回 `credentialSetupUrl`。服务需要认证时，把链接交给开发者在后台填写凭据。公开 Server 可直接探测。读取目录取得当前 `generation`，以 `expectedGeneration` 传给探测、更新和发布。已有凭据的草稿须在后台清除旧凭据、更新地址并重新填写。新发布的 MCP 版本会把接口返回的内容交给 Agent，请不要让接口返回密钥。`hoox catalog tools --json` 的 `batches` 同时包含已发布的 MCP 和 HTTP 工具版本，供 Agent YAML 引用；`drafts` 列出 MCP 草稿，`httpDrafts` 列出 HTTP 草稿的名称、标识、`generation` 和 `credentialConfigured`。

HTTP 工具的输入示例见 `hoox tool create --http --help`。发布时目标地址必须能解析且符合出站策略。地址校验失败时，`hoox tool publish --http` 会指出 `/settings/endpoint`，后台在草稿的「方法和地址」栏显示错误。

HTTP 草稿复用登录页上的平台 MCP 工具授权 `external-tools:write`。用 `hoox tool create --http --input http-draft.json` 新建，`hoox tool update <draftId> --http --input http-settings.json` 更新，`hoox tool publish <draftId> --http --input generation.json` 发布。用 `hoox tool create --http --help` 查看 `settings.httpSpec` 示例。将示例中的 `.invalid` 地址换成出站策略允许的 HTTPS 服务地址。更新和发布的 `expectedGeneration` 取上次回执或 `hoox catalog tools --json` 中该草稿的当前 `generation`。不要把密钥写进固定参数，请在后台填写密钥。未配置凭据的草稿回执包含 `credentialSetupUrl`。服务需要认证时，把链接交给开发者在后台填写凭据，然后用 `hoox catalog tools --json` 读取 `httpDrafts` 中新的 `generation`。试用入口为后台「工具与 Skill → HTTP」。

Skill 提交请求包括 `canonicalKey`、`displayName`、`publisher`、`description` 和 `files`。文件按管理 API 契约提供相对路径、媒体类型和 Base64 字节。发布时传入创建回执中的 `submissionId` 与当前 `expectedVersionToken`。新提交的 `versionToken` 为 `0`。首次发布新 Skill 需要设置 `recommended: true`。`hoox skill list --json` 可查询发布状态。

外部服务密钥由开发者在后台填写。公开 API Key 和 Webhook 密钥仅在后台创建。CLI 输出管理回执、配置状态和受控探测诊断。

模型配置和用户端绑定遵循相同的确认边界。

```sh
hoox model create --input model-provider.json --json
hoox model probe <providerKey> <revision> --input probe.json --json
hoox user-app status --json
hoox user-app bind <definitionId> --input binding.json --json
```

`model create` 只接受不含密钥的供应商配置，返回 `pending_credential` 和后台填写链接。模型探测仅返回受控诊断，目录显示的地址省略查询参数。用户端绑定预览返回 `pending_confirmation`、目标 Agent 和后台确认链接，链接固定当前 `generation` 与发布版本。确认后启用用户端并切换入口。

`user-app status` 查询绑定状态和切换所需的 `generation`，需要在登录时勾选「修改用户端设置并申请入口切换」（`user-app:write`）。

绑定用户端后，原 CLI 空间仍可追加草稿、试跑和评测。对已启用用户端的 Agent 执行 `agent publish` 或 `agent rollback` 时，返回 `pending_confirmation` 和 `confirmationUrl`。在 15 分钟内，由发起该 CLI 登录的管理员打开链接并确认。预览后若发布版本、用户端绑定或 CLI 管理归属发生变化，重新发起请求。管理员可在 Agent 页面把后台创建的 Agent 交给自己的 CLI 空间管理，也可收回管理权限。

`hoox agent disable <definitionId> --input disable.json --json` 可停用由本人个人空间管理、且未绑定已启用用户端的已发布 Agent。`disable.json` 的 `expectedGeneration` 取自 `hoox agent revisions <definitionId>` 返回的 `definition.generation`。成功回执的 `data.status` 为 `disabled`。停用后，使用 `hoox agent publish` 重新上线。

### 用户端真实对话与筛查

重新运行 `hoox login`，在后台单独勾选查看和筛查终端用户真实对话。CLI 只返回该凭据可管理的 Agent 通过用户端产生的 Run。每次读取记录审计。

```sh
hoox user-runs list --input filter.json --json
hoox user-runs get <tenantId> <runId> --json
hoox user-runs content <tenantId> <runId> --json
hoox user-runs trajectory <tenantId> <runId> --query attemptId=<attemptId> --json
hoox user-screening preview --input scope.json --json
hoox user-screening start --input scope.json --json
hoox user-screening status <tenantId> <batchId> --wait --json
hoox user-screening results <tenantId> <batchId> --json
```

筛查结果里 `snapshot.reused` 为 `true` 的条目没有重新判定，`hint` 列出这些运行和原判定完成时间；需要重新判定时用 `runIds` 加 `"refresh": true`。按运行 ID 筛查时在输入里给 `runIds`，`createdFrom`、`createdTo` 仍必填且要覆盖这些运行的创建时间，去掉 `selection` 和 `limit`（`limit` 小于 ID 数会返回找不到）。

`user-runs list` 默认不带 `tenantId`（如 `{"limit":20}`），返回所管理 Agent 的全部用户端运行。每位终端用户有自己的个人空间，填开发者自己的空间通常查不到结果，这种情况回执的 `hint` 会说明。后续的 `get`、`content`、`trace` 使用回执里每条运行的 `tenantId` 和 `runId`。`user-screening` 每批只限一个空间，`tenantId` 同样取自该列表。

### 邮箱默认隐藏

`runs` 与 `user-runs` 的 `list`、`get`、`content`、`trace`，`playground status`，`eval trace`，`screening results`、`user-screening results` 和 `catalog workspaces` 默认不输出终端用户邮箱；`agent list`、`agent create`、`agent revisions`、`agent revision`、`agent save` 默认不输出用作版本创建者姓名的邮箱。文字输出、`--json` 和导出文件一致。需要时加 `--show-email`。有内容被隐藏时，回执和导出文件的 `hint` 会说明。

运行记录移除 `userEmail`，`userDisplayName` 保留姓名。没有姓名或姓名含邮箱时显示 `用户 N`，同名的不同用户追加序号。版本记录的 `createdByDisplayName` 含邮箱时同样替换为 `用户 N`。`catalog workspaces` 的 `displayName` 为邮箱或空字符串时，个人空间依次用所有者姓名（`张三的个人空间`）、接入方用户标识（`接入用户 <apiUserId>`）、`个人空间 N` 称呼，团队空间用 `团队空间 N`。`ownerName`、`apiUserId` 含邮箱时一并移除。`--show-email` 保留邮箱原值，空的 `displayName` 仍按此规则补齐。编号只在本次输出内有效，翻页或重新执行后可能变化。

隐藏在 CLI 侧完成，后台接口和网页显示不变。对话正文、轨迹事件和反馈评论保持原文，其中由用户写下的邮箱不改动。`auth status` 不受影响。

列表可按 Agent、版本和时间筛选。用列表回执里的租户和 Run 标识读取单次运行。因模型调用失败而停下的执行在 `attempts[].modelFailure` 给出原因类别 `category`，并按实际情况附 `httpStatus`、`providerCode` 和脱敏后的 `providerMessage`；没有记录时省略该字段。每个筛查批次限定一个租户和最多 50 条 Run，并沿用后台的共用外发与脱敏设置。命令行不能读写筛查配置和密钥，也不能发起跨空间筛查。授权页和命令回执均会提示所读内容来自终端用户。

令牌在服务端存为不可逆摘要，每次请求复核创建者当前后台权限。既有配置令牌仍可使用 Agent 配置路由。用 `hoox --help` 查看命令，或用 `hoox eval start --help` 等子命令帮助查看参数和示例。请求字段与响应由 [管理 API OpenAPI](openapi/admin-v1.json) 定义，`--input` 接收 JSON 文件，`--query 字段=值` 传递查询参数，`--json` 输出一行结构化结果。输入或查询参数含未声明的字段时，错误的 `errors` 给出字段路径，并提示相近的字段名或可用字段；固定取值的字段列出可用值。

命令因本次登录少勾授权项返回 `403` 时，错误信息给出授权页上的选项名称并提示重新 `hoox login`。判定只依据凭据自身的授权和操作所需权限；无法确定时沿用通用的权限提示。

`hoox eval suites` 列出当前后台权限可见的后台评测集和凭据所属工作区的 CLI 评测集。后台创建的评测集沿用账号当前的读写权限，缺少操作权限时返回 `FORBIDDEN`。CLI 创建的评测集按工作区隔离，其他工作区的凭据按 ID 访问时返回 `NOT_FOUND`。

`eval save-cases` 的 `operations` 按 `op` 区分。`add` 传 `value`，`update` 传 `caseId` 和 `changes`，`retire` 传 `caseId`。读取后回写时，在 `changes` 里只填实际要改的字段，省略的字段保留原值。

`eval update` 只改评测集的名称、说明和评审设置；改用例用 `eval save-cases`。

评测可为 HTTP 或 MCP 工具指定固定返回。在 `save-cases` 的 `value` 或 `changes` 中填写，例如：

```json
{"toolResponses":[{"toolName":"http__submit_loan","status":500,"body":"{\"error\":\"系统繁忙\"}"}]}
```

题目的指定返回和断言中的 HTTP、MCP 工具都用 `hoox catalog tools --json` 返回的 `data.batches[].tools[].modelToolName`。每题可指定多个工具，每个工具只写一条；每次调用都返回相同状态码和正文，不实际发送请求。HTTP 正文是合法 JSON 就按 JSON 处理，否则按文字处理。MCP 的正文直接写文本，2xx 表示成功。未指定的工具照常调用；更新时省略该字段会保留设置，传 `[]` 清空。照常用 `eval start` 发起；所有目标版本都必须启用这些工具。脚本评分材料用 `configured: true` 标记这类调用。

`eval preview` 和 `eval start` 的输入必填 `expectedContentVersion`、`targets`（每项含 `definitionId`、`revisionId`）和 `maxConcurrency`，可选 `repeats`、`caseIds`。缺少必填字段时 CLI 不发请求，一次列出全部缺项。所选用例含凭据无权读取的来源运行时返回 `FORBIDDEN`，可用 `caseIds` 选择有权运行的用例。

`eval preview` 的 `estimate` 按历史批次推算：每个目标版本都要在当前用例集版本上有一次跑完全部用例的批次，且 `repeats` 为 1、不带 `caseIds`，否则为 `null`。

状态命令的 `--wait` 最多等待十分钟，继续查询可使用原 Run 或批次 ID。`--wait` 被 `SIGINT`（Ctrl+C）或 `SIGTERM` 中断时，标准错误给出续查命令，进程仍按该信号退出（shell 中为 `130`、`143`）；中断只停止轮询，后台任务继续执行。

### 网关错误与重试

部署重启期间后台可能短暂返回 502、503 或 504。只读请求（含 `--wait` 的每次轮询和 trace 导出）以及带幂等键的写操作按 1、2、4、8、16、30 秒退避，最多重试 6 次，每次在标准错误提示。带幂等键的写操作复用同一键和同一请求正文。`--wait` 的重试不超过十分钟的总等待时间。后台错误信封声明 `retryable: false` 时不重试。

重试用尽后错误的 `retryable` 为 `true`，带幂等键的命令附 `idempotencyKey`，用 `--idempotency-key` 传回原键重新执行。没有幂等键的写操作（如 `eval create`、`eval add-cases`、`screening cancel`）只请求一次，`retryable` 为 `false`，先核对后台当前状态。

### 入口返回的 401

后台自己返回的 401 带 JSON 错误信封，表示凭据问题。部署入口直接拒绝时没有信封，CLI 用同一凭据读一次 `agent-access` 判定：读取成功报 `ENDPOINT_NOT_EXPOSED`（退出码 `4`，接口未向命令行开放，重新登录无效）；读取同样返回 401 报 `UNAUTHORIZED`（退出码 `3`）；无法判定报 `ENTRY_REJECTED`（退出码 `4`）。

`hoox guide` 按任务给出使用流程和原始 Markdown 文档链接，不需要登录。

`hoox runs trace <tenantId> <runId> -o <file>`、`hoox user-runs trace` 和 `hoox eval trace <suiteId> <batchId> <caseId> -o <file>` 组合现有读取接口，写出运行信息、输入、最终回复、全部 Attempt 和翻页取齐的轨迹。文件以 `0600` 创建，不覆盖已有文件。`complete` 为 `false` 时，`gaps` 列出后台省略、超过保留期、尚未结束或无权读取的部分。权限、空间隔离和正文审计与单独读取一致。

`hoox skill create --input <file> --dir <目录>` 从目录读取 Skill 文件，输入省略 `files`。隐藏文件不读取并在回执的 `skippedFiles` 列出，含符号链接时拒绝。

`hoox eval add-cases <suiteId> --input <file>` 接受 JSON 数组或 JSONL，按单次 100 条和请求体大小自动分批。错误路径 `/0/assertions/1` 指数组第一条的第二个断言，`/lines/3/assertions/1` 指 JSONL 第三行的第二个断言。中途失败时错误说明已添加的条数和续传位置。`eval cases`、`eval results` 和后台评测页面按添加顺序排列用例，修改用例不改变位置。早期版本在同一请求里写入的用例没有记录批内先后，仍按标识排列。

筛查结果回执的 `methods` 按 `decision`、`rule`、`manual` 统计本页判定方式。预检和发起筛查在匹配数为 `0`、指定了试跑或评测运行，或预检发现没有可用的共用 Decision API 密钥时给出 `hint`；预检还在 `data.excludedRuns` 列出有权读取但因来源不支持被排除的 Run。

筛查批次回执同时给出 `batchId` 和 `id`，两者相同，`status`、`results`、`cancel` 的参数用这个值。预检的 `estimatedCostUsd` 按全部重新判定估算；已有可用判定的运行默认复用、不再计费，实际复用条数见发起回执的 `reusedRuns`。

个人空间凭据筛查匹配为零时，可放宽时间范围或调整 Agent 筛选。筛查终端用户的对话用 `user-screening`，需要单独授权。

### 从真实运行生成评测用例

用筛查找到有问题的运行后，可把它们加入同一个评测集。运行 `hoox login` 并勾选「查看和筛查所管理 Agent 的终端用户真实对话」后，凭据只能处理 `hoox user-runs list` 能看到的运行。每一轮读到的正文都写入访问审计。

1. 写一个输入文件，`items` 每项含 `tenantId` 和 `runId`，一次最多 50 条。可选 `suiteId` 用于提示哪些运行已在评测集里，`locale` 选 `zh` 或 `en`，`timeZone` 是名称中运行时间的 IANA 时区，省略时用本机时区。
2. `hoox eval draft-cases --input runs.json -o cases.json` 提取用户输入、前文、附件、来源和已有筛查判断。名称由问题类型、Agent 名和运行时间组成，例如「未遵守限制 · 门店助手 · 12/11 03:30」。没有正文权限的人也能看到名称，修改时请避开对话内容。草稿文件含对话原文，以 `0600` 创建，不覆盖已有文件。`reference` 中的原回复供编辑时对照，该字段在导入前会去掉。
3. 在每道题的 `assertions` 中写检查项。下面只演示格式，检查内容由你决定。

   ```json
   {
     "assertions": [{ "kind": "text_contains", "value": "订单已确认" }]
   }
   ```

   `assertions` 可以留空，也可以导入后在后台编辑。没有检查项的用例正常运行时显示「只计分」，没有得分。
4. `hoox eval import-runs <suiteId> --input cases.json` 逐条加入。回执列出 `added`、`existing`、`failed` 的条数，`items` 给出每条的结果。已在评测集里的运行会跳过，失败的条目不影响其他条，处理后可用同一文件重新执行。
5. 用回执的 `contentVersion` 和 `caseIds` 填写 `hoox eval start` 的输入，只跑新加入的用例。

失败原因 `reason` 的取值：

| 取值 | 含义 |
| --- | --- |
| `not_found` | 运行不存在、不是用户对话，或凭据无权读取 |
| `input_unavailable`、`input_too_long` | 没有可用的用户输入，或输入超过长度上限 |
| `attachments_unavailable`、`too_many_attachments` | 附件已不可用，或本轮与前文的附件合计超过上限。加 `textOnly: true` 可只导入文字 |
| `prior_turns_unavailable`、`prior_turns_too_long` | 之前没有这么多轮、其中一轮无法读取，或前文超过 64 KiB。减少 `priorTurnCount`；轮数不够时 `errors` 写明最多能带几轮 |
| `assertion_invalid` | 断言无效，修改后再加入。`errors` 指出具体断言和原因，其中 `ORIGINAL_REPLY_NOT_ALLOWED` 表示 `text_contains` 的内容出自被判有问题的原回复，不能作为通过标准 |
| `suite_unavailable` | 处理途中评测集被归档。改用其他评测集 |
| `unavailable` | 暂时无法处理，稍后重试 |

`draft-cases` 的条目省略 `priorTurnCount` 时，默认带上之前最近的轮次，最多 3 轮；读不到或超过长度、附件上限时少带或不带，`limitations` 含 `prior_turns_omitted`。明确指定时（含 `0`）按指定的轮数带，带不了则该条失败。`import-runs` 按文件中的 `priorTurnCount` 导入，省略时不带前文。

`priorTurnCount` 最多为 10。运行评测时，前文按当时的原文写成对话历史，只运行并评价最后一轮。草稿的 `reference.limitations` 列出无法重现的条件，例如前文里的工具调用、当时的工作区文件和外部数据。如果这段对话是从别处转入或分出的，之前的几轮不在这里，带不进来。前文已带到对话在本空间里最早的一轮时，`limitations` 含 `prior_turns_may_be_elsewhere`。

筛查判断有问题的运行不能用原回复作为通过标准。`eval cases` 按题返回正文。合成用例和来源可读的导入用例带 `content`。来源不可读的导入用例保留 `caseId`，名称显示为 `[已脱敏导入用例]`，并省略 `content`。读题权限以每项是否带 `content` 为准，页级 `contentAccess` 表示后台正文角色权限。回执的 `hint` 提示如何获取真实用户对话的读取授权。后台的 CSV 和 JSONL 导出不含前文与筛查判断。

### 评测证据与评审

评测轨迹分别报告缺失的持久事件和未完整留存参数的工具调用。经过副作用许可、客户端挂起或使用指定返回的工具调用会留存可取证参数，每次调用的参数上限为 4 KiB。`skill`、`todo_write`、子 Agent 控制等平台内置工具按规则省略参数，不计为缺口。`partial` 时，命令行按后台返回的 `argumentStatus` 在 `gaps` 中列出具体调用和缺失原因。后台未说明哪次调用缺少参数时，只给出概括提示。超限、未记录、过期或有受限字段时，参数取证可能影响工具参数断言的判定和复核。用例的断言结果会注明因证据不足而无法判定的项。

`hoox eval reviewer-models --json` 列出可用的裁判模型。把 `data.models` 中选中的完整对象复制到 `reviewer.model`。可用 `reviewer.rubric` 写裁判说明，两种裁判检查都能看到。用 `hoox eval suite <suiteId> --json` 读取当前设置和 `contentVersion`，再用 `hoox eval update <suiteId> --input update.json` 修改：传 `expectedContentVersion` 和完整的 `changes.reviewer`，或用 `null` 清除。修改只影响之后发起的评测。

每条裁判检查单独请求。`model_check` 用一句话描述要判断的事实，裁判返回满足、不满足或信息不足和理由。`model_score` 写本条的分级标准和最低分，期望 0–1 的实际分和理由。省略本条 `rubric` 时使用 `reviewer.rubric`；两处都空时保存会指出缺失字段。裁判输出被截断或格式无效且仍获授权时，在用例时限内用同一请求最多重试一次。仍取不到有效结果则记为 `unknown`，不计分。

每个断言都填写 `kind`，可用 `weight`（0–100，默认 1）调节得分权重，用 `required`（默认 `true`）设置是否必须满足。JSONL 或 CSV 中的断言都使用同样的字段；多轮题使用 JSONL。完整示例见 `eval create --help` 和 `eval add-cases --help`。

默认情况下，裁判能看到工具名称和成败，不接收参数和返回。只有开启 `reviewer.includeToolResults`，该题的 HTTP／MCP 工具和使用指定返回的工具的参数与返回才会发给**裁判模型的供应商**。缺失或超限时标明「未提供」，不会因此让用例失败。

```json
[
  {"kind":"model_score","minimumScore":1,"rubric":"本题贷款待审批。答复表达仍在审批中给 1 分，其他给 0 分。"},
  {"kind":"model_check","statement":"答复说明了贷款目前的状态。","required":false}
]
```

| kind | 其他字段 |
| --- | --- |
| `text_contains` | `value`，可选 `negate` |
| `text_regex` | `pattern`，可选 `negate` |
| `tool_called` | `toolName`，可选 `negate` 和 `requireSuccess` |
| `tool_called_args` | `toolName`、`expectedArgs`（对象） |
| `artifact_exists` | 可选 `name`、`type` |
| `model_check` | `statement` |
| `model_score` | `minimumScore`（0–1），可选 `rubric` |
| `local_grader` | 无，每题最多一条 |

`negate: true` 取反。

`tool_called` 默认只检查是否调用过。设置 `requireSuccess: true` 时，至少一次成功才通过；没有成功但有调用结果未知时返回 `unknown`，否则失败。`negate: true` 只对确定结果取反，`unknown` 不变。成功只表示工具报告调用成功，不证明业务目标达成。

CLI 使用个人空间凭据和正文读取权限调用 `GET /v1/admin/control/evaluation-suites/{suiteId}/batches/{batchId}/cases/{caseId}/grader-evidence`。材料超过 128 KiB、过期或存在缺口时返回 HTTP 409。

`text_regex` 支持分组、转义和多个量词，按 RE2 语义匹配。反向引用和环视等不受支持的写法会在保存时指出字段路径。历史用例中的无效写法评分为 `unknown`，原因是 `regex_invalid`。最终回复证据缺失或截断时，文字断言评分为 `unknown`。

`hoox eval start <suiteId> --input launch.json --json` 原样输出后台回执中的批次 ID。`data.batchIds` 顺序与 `data.batches` 一致。单批次还提供 `data.batchId`，可直接传给 `hoox eval status <suiteId> <batchId> --wait`。超时仍输出最后一次状态及 `waitTimedOut: true`，退出码为 `6`。

批次状态 `completed` 表示所有用例已结算。通过和得分独立计算：必须项有明确失败时用例记为 `failed`，否则有必须项无法判定时为 `unknown`，必须项全满足时为 `passed`。没有必须项时只计分（`scored`）。用例得分是各项实际分的加权平均；确定性规则和裁判判断取 1 或 0，裁判打分和脚本采用实际分。权重为 0 或没有得分的项不进分母。没有可计分的项时不返回分数；Agent 运行失败记 0 分，平台未取得证据时无法判定、不计分。

用 `eval case` 查看各项判定和原因。`passRate` 仅统计通过和失败的用例；`averageScore` 对所有有分数的用例取平均，`scoredCases` 是只计分的题数。没有符合条件的用例时，通过率或平均分为 `null`。已有结算保留原始结果。

启动前会预览并向标准错误输出 Agent 回复次数上限。请求的 `repeats` 默认是 1，每题最多运行 5 次，多轮题按最多轮数计算，每次请求最多计划 6000 次 Agent 回复。`maxConcurrency` 应用于每个批次。用 `hoox eval cases <suiteId>` 查用例 ID，把新增题目放进 `caseIds`，再在 `targets` 中指定仍可运行的旧 Revision，即可补跑。省略 `caseIds` 时使用该套件当前版本的全部题目。

用 `hoox eval batches <suiteId> --query limit=20 --json` 查历史批次，并用回执中的 `nextCursor` 续页。用 `hoox eval results <suiteId> --query batchIds=batch_first,batch_second` 比较指定的批次。`passRateDelta` 比较两边都判为通过或失败的相同用例；`comparedCases` 是参与该项比较的用例数。`averageScoreDelta` 只比较两边都有分的相同用例。两项都以当前批次减基线，不受分页和筛选影响；题集版本或裁判配置不同时，或没有符合该项条件的共同用例时，差值为 `null`。`passedToUnknownCases` 单独记录基线通过、该批次无法判定的用例数。

重复采样可用 `--query sampleGroupId=<id>` 读取同一版本的完整采样组。每个批次的 `sampleGroup` 提供重复次数 `repeatCount` 和有必须项的题数 `requiredCases`。`passedAtLeastOnceCases`（pass@k）是一题至少一次通过的题数；`passedEveryTimeCases`（pass^k）要求一题在全部 k 次都通过。每个批次的通过率和平均分仅表示该次运行。

### 多轮评测

先给评测集配置裁判模型以扮演用户。把下面一行保存到 `cases.jsonl`，运行 `hoox eval add-cases SUITE --input cases.jsonl`，再用 `eval start` 发起、`eval results` 查看结果。

```json
{"name":"改约时间","inputText":"我想把预约改到周五。","goal":"预约号是 1234，想改到周五下午三点。收到改约确认就办完了。","maxTurns":5,"assertions":[{"kind":"text_contains","value":"周五"}]}
```

`goal` 只交给扮演用户的评审模型。`maxTurns` 含第一轮，默认 10，可填 1–20。模型认为办完、办不下去或达到上限时，按整段对话检查工具，按最后一条回复检查文字。扮演用户的请求也适用同一重试规则。`eval preview` 的 `maxSimulatedReplies` 给出扮演次数上限，不含重试。JSONL 可导入导出多轮题，CSV 不支持。更新时用 `"goal": null` 改回单轮。

### 用本地脚本评分

**评测会真的调用工具，请接测试系统。** 确认目标 Revision 的工具只连接测试服务。为脚本配置测试库的只读访问，把实际收到的调用编号与测试业务记录一起保存。

用 `hoox login CONTROL_API` 获得个人空间授权，运行 `hoox agent list --json` 查目标 Agent。保存 `suite.json` 和 `cases.jsonl`，示例各为一行。

```json
{"name":"贷款回归","description":"核对测试贷款表和实际工具传参"}
```

```json
{"name":"贷款 24 期","inputText":"给客户 C-2048 申请 80000 元贷款，分 24 期。","assertions":[{"kind":"local_grader"}]}
```

```sh
hoox eval create --input suite.json --json
hoox eval add-cases SUITE --input cases.jsonl --json
hoox eval run SUITE --agent AGENT --json -- node ./evals/check-loan.mjs
```

`SUITE` 取创建回执的 `suiteId`。命令预检并发起一个批次，默认选当前发布的 Revision，评草稿时在 `--` 前加 `--revision REV`。拿到批次号后最多等十分钟。若发起请求的回执丢失，可用 `--idempotency-key KEY` 携原键在套件版本和目标不变时重试。

每题启动一个本地进程，通过标准输入传一份 UTF-8 JSON，到 EOF 结束。字段为题名 `name`、第一句 `input`、最后一条回复 `finalReply`、各轮的 `turns: [{input, finalReply}]` 和按轮次排列的 `toolCalls`。实际发出的调用含 `tool`、`idempotencyKey`、`request` 和 `response`。HTTP 请求含 `method`、`path`、`body`，MCP 请求含 `arguments`。响应有 `status` 和正文 `body`，未收到回应时为 `null`。调用编号可用于查测试记录。`configured: true` 的调用没有实际发出，也没有 `idempotencyKey`；除工具名和标记外，只有可取证的请求参数 `request.arguments` 和指定的返回 `response`。以上材料缺失或不可读时跳过本地评分。

同一份 JSON 还有以下字段。其中任何一项读取失败都照常评分，原因写在 `gaps`。

| 字段 | 内容 |
| --- | --- |
| `files` | 各轮交付的文件，含轮次 `turn`、文件名 `name`、类型 `type` 和本地路径 `path`。文件下载到临时目录，脚本结束后删除，要保留请在脚本里复制。类型只有最后一轮能取到，前几轮和同名文件分不清时 `type` 为 `null`。单个超过 32 MiB、单题合计超过 128 MiB 或下载失败的文件仍列出，`path` 为 `null`。重试过的轮次可能含中断前那次的文件，`gaps` 会说明。没有交付时为 `[]`，整体没取到时为 `null` |
| `toolTrace` | 运行轨迹里的全部工具调用，含沙箱、搜索等内置工具以及 HTTP、MCP：`turn`、`tool`、`arguments`、`result`、`isError`。参数和返回是模型侧看到的内容，脱敏规则与运行轨迹相同。没取到的部分为 `null`。`run_code` 内部的调用只记工具名和成败。重试过的运行只取被评分那次。整体没取到时为 `null` |
| `usage` | Agent 运行的 `tokens`（`input`、`output`、`cacheRead`），没有记录时为 `null` |
| `duration` | `totalMs` 是各轮从开始调用模型到运行结束的耗时之和，没有记录时为 `null` |
| `gaps` | 没取到的内容及原因，全部取到时为 `[]` |

`usage` 和 `duration` 的 `coverage` 为 `complete`、`partial` 或 `missing`，`partial` 表示数值只覆盖部分轮次。读不到运行信息时 `files`、`toolTrace`、`usage` 和 `duration` 都为 `null`。HTTP、MCP 实际发出的请求和收到的响应以 `toolCalls` 为准。轨迹默认保留 30 天。

这些字段由 CLI 从现有读取接口取得，读取权限和正文审计与 `hoox eval trace` 及下载单个交付文件一致。下载交付文件需要登录时勾选「下载本人个人空间里试跑和评测交付的文件」；缺少时 CLI 提示重新运行 `hoox login`，`files` 为 `null`。

评分脚本由开发者自己写，放在自己的代码仓库。hoox 提供材料、记录判定，什么算通过由脚本决定。下面是一个示例。

在项目里创建 `evals/check-loan.mjs`，把 `create_loan` 替换成 Revision 实际绑定的工具名。`findLoanByKey` 使用项目现有的测试库客户端按调用编号查询。确认无记录时返回空，查询失败或结果尚未确定时抛错。

```js
import { readFileSync } from "node:fs";
import { findLoanByKey } from "./test-loans.mjs";

const { toolCalls } = JSON.parse(readFileSync(0, "utf8"));
const calls = toolCalls.filter(({ tool }) => tool === "create_loan");
const call = calls.length === 1 ? calls[0] : undefined;
const sent = call ? JSON.parse(call.request.body) : undefined;
const loan = call ? await findLoanByKey(call.idempotencyKey) : undefined;
const matches = (row) =>
  row?.customerRef === "C-2048" && row.amount === 80000 && row.termMonths === 24;
const passed = matches(sent) && matches(loan);
console.log(JSON.stringify({
  passed,
  score: Number(passed),
  reason: passed ? "金额和期数与贷款记录一致" : "传参或贷款记录不符合要求",
}));
```

脚本成功时退出 `0`，标准输出只写一份 JSON。必填布尔值 `passed` 和非空文本 `reason`（最多 2,000 字符），可选 `score`（0–1）。只执行开发者审过的本地程序，进程拥有当前系统账户权限并继承本地配置。CLI 直接执行 `--` 后的命令和参数，隔离 Hoox 登录令牌。每题限时 10 分钟，标准输出限 16 KiB，标准错误超过 16 KiB 时截断显示。非零退出、超时、标准输出超限或格式无效时，CLI 按题目名称显示原因和有界的脚本错误输出，继续给下一题评分；题目 ID 仅保留在 `--json` 回执中。只要有题未得到有效脚本判定（含材料不可读），标准输出仍给出批次和逐题结果（`ok` 为 `false`），标准错误末尾用一行说明几道题未评上（已有旧判定的写明保留了旧判定），并以退出码 `7` 结束。脚本给出有效判定后，题目未通过（`passed: false`）不影响退出码。

看 `--json` 回执 `data.items` 的逐题结果和 `scriptVerdict`，或用 `hoox eval results SUITE --query batchIds=BATCH` 看矩阵。在后台评测集点开单题可查看「脚本评分」的判定、分数和有权限查看的理由。「等待脚本评分」表示后台尚未收到有效回执。期数写成 12 期应显示未通过。

```sh
hoox eval run SUITE --batch BATCH --json -- node ./evals/check-loan.mjs
```

修好脚本、等待超时或中断后，用批次号补评或重评。此命令只运行评分脚本，有效回执覆盖同一题原判定。后台发起的批次也可补评，回传者须是原发起者。Agent 失败或取消的题保留其执行结果。

在 POSIX shell 用已有批次保存评分材料。每道有材料的题写一个文件并打印路径。只保存样本未给出判定时，命令退出 `7` 并保留已有判定。

```sh
hoox eval run SUITE --batch BATCH -- sh -c 'sample=$(mktemp /tmp/hoox-grader.XXXXXX) && cat > "$sample" && printf "%s\n" "$sample" >&2'
```

复制一份样本，只把 `finalReply` 和 `turns` 最后一项的 `finalReply` 改成同一句话。用 `node ./evals/check-progress.mjs < /tmp/hoox-grader.XXXXXX` 离线试分，换成自己的脚本和样本路径。

样本里的 `files[].path` 在脚本结束后失效。离线试分要读交付文件时，在保存样本的命令里一并复制。

用一句对的（「贷款还在审批」）和一句错的（「贷款已获批」）各试一次。题目应接受表达相同事实的不同答法。样本含真实数据，别提交到仓库。

`hoox agent publish` 和 `hoox agent rollback` 的 JSON 可填写 `reason`。`hoox agent decline <definitionId> <revisionId> --input decision.json` 用 `expectedGeneration` 和 `reason` 记录不发布，回执的 `outcome` 为 `not_published`。在 `agent revisions` 中，该决定见 `publicationDecision`，草稿状态仍为 `draft`。`isCurrent` 标记当前线上版本。

`agent create` 和 `agent save` 的 JSON 可填写 `versionNotes`（最长 2000 字）。`agent save` 回执的 `definitionGeneration` 可用于下次写入。`expectedGeneration` 过期时用 `hoox agent revisions <definitionId>` 重新读取 `definition.generation`，核对最新状态后再提交。

创建者账号被停用时，其后台凭据会在同一事务中撤销。兼容未关联 `user_accounts` 登录账号的后台服务主体：仍按其后台操作员角色验证；具有关联账号的凭据要求账号和后台角色均为有效状态。每位创建者最多持有 20 个有效凭据，平台最多 1,000 枚；后台列表每页最多返回 200 条记录。过期、撤销的凭据及使用审计保留在数据库中，不因状态变化自动删除。

`HOOX_TOKEN` 和 `--token-file` 也接受现有后台 JWT，作为兼容备选。JWT 由部署方现有受信签发流程提供：`aud` 必须匹配 `ADMIN_CONTROL_JWT_AUDIENCE`，不能使用公开 API audience；`sub` 必须是当前有效的后台身份。不要把 `ADMIN_CONTROL_JWT_SIGNING_KEYS` 交给 CLI。JWT 没有逐令牌撤销和路由作用域；创建者失权后仍会按当前后台角色复核。管理会话也可通过既有会话验证入口使用，开发固定凭据只有在显式启用时才可用。公开 API Key 不能访问后台；见[架构概览](../architecture/overview.md#调度并发与持久化边界)。

```sh
export HOOX_URL=https://control.example.invalid
hoox validate agent.yaml --remote --token-file /path/to/hoox-access-token
```

### 在 CI 中比较 Agent 版本

保存 Agent 草稿后，先在后台预检，核对评测集版本和要比较的两个 Revision。将基线放在 `launch.json` 的 `targets` 第一项，候选放在第二项。

```json
{
  "expectedContentVersion": 7,
  "targets": [
    { "definitionId": "agent_example", "revisionId": "rev_baseline" },
    { "definitionId": "agent_example", "revisionId": "rev_candidate" }
  ],
  "maxConcurrency": 4
}
```

在 CI 中配置 `HOOX_URL`、具备评测权限的 `HOOX_TOKEN` 和评测集 ID `SUITE`，并安装 `jq`。为这次发起设置 `EVAL_KEY`，重试同一次发起时复用原值。

```sh
set -eu
hoox eval start "$SUITE" --input launch.json --idempotency-key "$EVAL_KEY" --json > eval-launch.json
base=$(jq -er '.data.batchIds[0]' eval-launch.json)
candidate=$(jq -er '.data.batchIds[1]' eval-launch.json)

for batch in "$base" "$candidate"; do
  hoox eval status "$SUITE" "$batch" --wait --json > "eval-$batch.json"
done

hoox eval results "$SUITE" --query "batchIds=$base,$candidate" \
  --query "baselineBatchId=$base" --json > eval-comparison.json
jq '.data.columns[] | {batchId, status, failedCases, unknownCases, comparedCases, passRateDelta}' eval-comparison.json
```

**等待成功退出 0 不等于题目通过。** `--wait` 读到批次终态时退出 0，终态可能是失败或取消。等待超时会退出 6，可以用原批次 ID 继续查询。根据批次状态、失败数、无法判定数和比较结果，由调用方决定 CI 是否通过。

## 命令

### validate

```sh
hoox validate agent.yaml
hoox validate agent.yaml --remote --token-file /path/to/hoox-access-token
hoox validate agent.yaml --remote --definition agent_example --expected-generation 3
```

`validate` 和 `push` 接收 Agent 配置 YAML。创建或保存草稿的请求 JSON 分别交给 `agent create --input` 或 `agent save --input`。

默认完全离线，使用 protocol 的同一 YAML 解析器与结构校验；不要求 URL 或凭据，不读取令牌文件，不检查远程引用。`--remote` 先进行本地校验，再调用后台导入接口的 dry-run，检查当前权限、目标、模型和外部工具引用。默认按新建 Definition 校验；检查已存在的 Definition 时同时提供 `--definition` 与 `--expected-generation`。Tenant 外键的最终确认仍在实际导入事务中完成，不把 dry-run 当成提交承诺。

### push

```sh
hoox push agent.yaml --token-file /path/to/hoox-access-token
hoox push agent.yaml --definition agent_example --expected-generation 3 --json
hoox push agent.yaml --definition agent_example --expected-generation 3 --dry-run
```

不指定 `--definition` 时按 YAML 中的 ID 创建 Definition 及首个草稿；可省略 generation，或显式传 `0`。向已有 Definition 追加草稿时必须同时传目标 ID 和当前 generation；文件 ID 必须匹配目标。成功输出 `definitionId`、`revisionId`、`status: draft` 和本次 `idempotencyKey`。**push 不自动发布，也不改变当前已发布 Revision。** `--dry-run` 只校验，不创建草稿。

每次 push 自动生成一个 `Idempotency-Key`。单次命令对网络异常、超时、408、429、500 最多尝试三次，502、503、504 按上文的网关退避最多重试 6 次；重试复用同一键和同一请求正文；后台 JSON 错误信封显式声明 `retryable: false` 或返回其他 4xx 时不重试。HTTP 500 `TRANSACTION_OUTCOME_UNKNOWN` 与重试耗尽的网络错误都不意味着服务端一定未提交。不同命令调用会生成新键；不确定结果时先在后台核对草稿，再决定是否重新 push，不能把重跑整个命令当成同一幂等请求。

`push --idempotency-key` 返回 `UNSUPPORTED_OPTION`，并在 JSON 错误的 `nextOperation` 提供替代命令。需要显式指定键时，将创建或追加草稿的请求按管理 API 契约写成 JSON。

```sh
hoox agent create --input agent.json --idempotency-key <key>
hoox agent save <definitionId> --input revision.json --idempotency-key <key>
```

### pull

```sh
hoox pull agent_example
hoox pull agent_example --revision agent_revision_example -o agent.yaml
hoox pull agent_example --revision agent_revision_example --json
```

默认解析该 Definition 的当前已发布 Revision，并导出其精确版本；没有当前发布版本时失败，不隐式选择最新草稿。`--revision` 可显式导出获准读取的指定草稿或历史版本。默认标准输出为后台返回的原始 UTF-8 YAML，不增加换行或重新格式化；`-o` / `--output` 写入相同字节。为避免覆盖本地配置，输出文件必须尚不存在；新文件默认权限为 `0600`（Windows 沿用系统权限）。

## 输出与退出码

服务端 5xx、无效响应或 CLI 内部错误时，标准错误附一行提示，可按 `hoox guide issues` 向仓库提 issue。参数、权限和网络错误不提示。CLI 不代为调用 `gh`，也不上传内容。

失败时默认文字输出和 `--json` 都带后台返回的 `requestId`。后台返回找不到对象时，错误说明要找的对象类别；当前身份看不到的对象同样按找不到处理，不说明它是否存在。

所有命令支持 `--json`。标准输出只写一条结果 JSON，评测启动前的总数和受审计读取提示写到标准错误。普通模式成功写标准输出，失败写标准错误。pull 的普通标准输出只含 YAML。

```json
{"ok":true,"definitionId":"agent_example","revisionId":"agent_revision_example","status":"draft","idempotencyKey":"00000000-0000-4000-8000-000000000000"}
```

```json
{"ok":false,"error":{"kind":"validation","code":"INVALID_CONFIGURATION","message":"Agent 配置文件校验失败","errors":[{"path":"/schemaVersion","code":"UNKNOWN_SCHEMA_VERSION","message":"不支持的配置格式版本"}]}}
```

字段错误使用 JSON Pointer 风格的 `path`。非字段错误的 `errors` 为空数组。远程错误只输出稳定分类与获准的字段错误，不回显响应原文；包含当前凭据的 YAML 响应会被拒绝，不写文件。

| 退出码 | 含义 |
| --- | --- |
| `0` | 成功，包括本地/远程校验通过和 dry-run 通过。 |
| `1` | 命令、参数或 `HOOX_URL` 配置错误。 |
| `2` | YAML/引用校验失败、目标不存在、没有当前发布版本，或 generation/幂等冲突。 |
| `3` | 凭据缺失、无效、过期，或当前身份无权执行操作（401/403）。 |
| `4` | 网络请求失败或超时、服务错误、无效响应或拒绝敏感响应。 |
| `5` | 输入或令牌文件不可读、超过限制、不是 UTF-8 普通文件，或输出不可写/已存在。 |
| `6` | `--wait` 达到等待上限，Run 或批次仍在执行。 |
| `7` | `hoox eval run` 中有题目未得到有效脚本判定（已输出批次与逐题结果，已有旧判定的题目保留原判定）；题目未通过不影响退出码。 |
| `130` | 带 `--wait` 的命令在等待时按了 Ctrl+C（`SIGINT`，macOS、Linux）。只停止等待，任务不受影响、仍在后台执行，可用标准错误提示里的命令接着看。 |
| `143` | 带 `--wait` 的命令在等待时收到终止信号（`SIGTERM`，macOS、Linux）。任务同样不受影响，接着看的方法相同。 |

其他命令被这两个信号中断时同样按信号退出，但没有续查提示。

导入和导出审计由既有后台事务负责；本地校验不访问服务端，远程 dry-run 不写导入审计。


管理工作流命令显示后台返回的受控字段路径、错误码与原因。Agent YAML 校验沿用配置 Schema 中已知的路径与 CLI 内置文案。远端导出的 YAML 若无法通过本地 Schema 校验，CLI 以 `INVALID_RESPONSE` 失败。
