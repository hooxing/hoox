import type { CommandName } from "../admin-commands.js";

export type GuideTopic = "create" | "test" | "eval" | "improve" | "screening" | "issues";
export interface GuideText {
  readonly title: string;
  readonly body: string;
}

/** 每条管理命令的用途与下一步。参数、权限和示例由命令表与协议生成，这里不重复。 */
export interface CommandDoc {
  readonly summary: string;
  readonly fields?: string;
  readonly next?: string;
}

/** 帮助示例里的示意内容；键名和结构由 admin-input-examples 决定。 */
const examples = {
  agent: {
    displayName: "维护通知助手",
    description: "为服务维护撰写通知",
    operatorInstructions: "仅依据输入事实起草通知，并指出缺失的信息。",
    versionNotes: "首个版本：起草维护通知。",
  },
  candidateNotes: "结束时间早于开始时间时，先向用户确认。",
  publishReason: "维护通知回归用例全部通过。",
  declineReason: "缺少跨时区维护通知的覆盖。",
  playgroundMessage: "查一下订单 example-order 的状态。",
  suite: { name: "维护通知回归", description: "核对维护时段。" },
  rubric: "明确请用户核对时间且不自行修改时间得 1 分，否则得 0 分。",
  runCase: {
    locale: "zh",
    name: "未遵守限制",
    rubric: "只统计运营中的门店得 1 分，把停业门店算进去最高 0.3 分。",
  },
  toolName: "工单目录",
  httpToolDescription: "按编号查询工单。",
  providerName: "评审服务",
  modelName: "示例评审",
  skill: {
    displayName: "服务通知格式",
    publisher: "示例团队",
    description: "为服务维护撰写通知。",
    markdown: "# 标准服务通知\n\n保留用户给出的时间范围。\n",
  },
};

const evaluationCase = {
  name: "补充工单编号",
  inputText: "请查一下我的工单状态。",
  goal: "查询工单状态。助手问工单编号时，补充编号 T-123。",
  maxTurns: 3,
  toolResponses: [{ toolName: "http__tickets", status: 200, body: '{"status":"open"}' }],
  assertions: [{ kind: "tool_called", toolName: "http__tickets" }],
};

const generation = "expectedGeneration 取自 agent revisions 返回的 definition.generation。";
const toolGeneration =
  "expectedGeneration 取自上一步回执或 catalog tools 中草稿的 generation：新建为 0，每次修改或保存密钥后加一。";
const tenantSource =
  "tenantId 取自 hoox catalog workspaces；个人空间凭据填 hoox auth status 的 workspaceId。";
const byRunIds =
  '按运行 ID 筛查：加 "runIds": ["run_example"]，createdFrom、createdTo 仍必填且要覆盖这些运行的创建时间；去掉 selection 和 limit（limit 小于 ID 数会报找不到）。selection 取值 suspect、recent、random、all。';
const screeningScope =
  "tenantId（取自 hoox catalog workspaces）、createdFrom、createdTo 必填；只统计所选空间内已结束的真实对话（normal、api），试跑和评测不计入。个人空间凭据须给不超过 50 的 limit 或 runIds，selection 不可为 all。";
const screeningFields = `${screeningScope}${byRunIds}`;
const launchFields =
  "必填：expectedContentVersion（取自 eval suites 的 contentVersion）、targets（1–6 项，每项含 definitionId 和 revisionId，取自 agent list 与 agent revisions）、maxConcurrency（1–32）。可选：repeats（每题次数，1–5）、caseIds（取自 eval cases，只跑部分用例）。凭据须有权读取所选用例的来源运行。";
const userAppStatusGrant =
  "查看绑定也需要 user-app:write，因为状态和 generation 用于申请入口切换。";
const reviewerConfig =
  "从 hoox eval reviewer-models 复制完整引用到 reviewer.model。reviewer.rubric 可写裁判说明。reviewer.includeToolResults 默认关闭；开启后，该题的 HTTP／MCP 和指定返回的工具参数与返回会发给裁判模型的供应商。";
const assertionFields = [
  "每项可选 weight（0–100，默认 1，0 不计分）和 required（默认 true，只有必须项决定通过）。其余字段按 kind 填写：",
  "  text_contains：value；可选 negate",
  "  text_regex：pattern（RE2）；可选 negate",
  "  tool_called：toolName；可选 negate 和 requireSuccess（默认关闭；要求成功但没有成功调用且有调用结果未知时，无法判定）",
  "  tool_called_args：toolName、expectedArgs（对象）",
  "  artifact_exists：可选 name、type",
  "  model_check：statement（一句话），裁判答满足、不满足或信息不足",
  "  model_score：minimumScore（0–1）、rubric（本项的评分标准，省略时须配置 reviewer.rubric）",
  "  local_grader：每题最多一条；用 hoox eval run 执行脚本",
  `negate: true 取反。${reviewerConfig}`,
].join("\n");

const agentToolFields =
  "平台自动把工具名称、描述和参数交给模型。指令只需说明何时使用工具和业务规则。\n" +
  "客户端工具 inputSchema 顶层必须是封闭对象，支持 type、description、properties、required、additionalProperties、items 和 enum。";

const commandDocs: Record<CommandName, CommandDoc> = {
  "auth status": {
    summary: "查看当前凭据能做什么",
    next: "缺少权限时重新 hoox login 并在浏览器勾选。",
  },
  "catalog models": {
    summary: "列出可用模型与版本",
    next: "把选中的模型写进 Agent 配置的 model。",
  },
  "catalog tools": {
    summary: "列出已发布的外部工具与草稿",
    fields:
      "在 drafts 查看 MCP 草稿，在 httpDrafts 查看 HTTP 草稿的 generation 和 credentialConfigured。",
    next: "把版本 ID 写进 Agent 配置的 tools。",
  },
  "catalog workspaces": {
    summary: "列出可访问的空间（tenantId）",
    next: "运行与筛查命令需要 tenantId。",
  },
  "tool create": {
    summary: "新建 MCP 工具草稿",
    fields: "服务需要认证时，把 credentialSetupUrl 交给开发者在后台填写凭据。",
    next: "hoox tool probe <draftId>",
  },
  "tool update": {
    summary: "修改 MCP 工具草稿",
    fields: toolGeneration,
    next: "hoox tool probe <draftId>",
  },
  "tool probe": {
    summary: "连接测试 MCP 工具草稿",
    fields: toolGeneration,
    next: "hoox tool publish <draftId>",
  },
  "tool publish": {
    summary: "发布 MCP 工具（新版本会把接口返回的内容交给 Agent）",
    fields: toolGeneration,
    next: "hoox catalog tools 取版本 ID。",
  },
  "model create": {
    summary: "新建模型供应商草稿（不含密钥）",
    fields: "密钥只能由开发者打开 credentialSetupUrl 填写。",
    next: "hoox model probe <providerKey> <revision>",
  },
  "model probe": {
    summary: "测试模型连接",
    fields: "expectedVersionToken 取自 model create 回执或 catalog models 的 versionToken。",
    next: "hoox catalog models",
  },
  "user-app status": {
    summary: "查看用户端当前绑定的 Agent",
    fields: userAppStatusGrant,
    next: "hoox user-app bind <definitionId>",
  },
  "user-app bind": {
    summary: "申请把用户端切换到某个 Agent",
    fields: "expectedGeneration 取自 user-app status 的 generation。",
    next: "把 confirmationUrl 交给开发者确认。",
  },
  "user-app features": { summary: "查看用户端功能开关", next: "hoox user-app save-features" },
  "user-app save-features": {
    summary: "保存用户端功能开关",
    fields: "expectedGeneration 取自 user-app features；requestId 每次新的修改换一个值。",
  },
  "skill list": {
    summary: "列出 Skill 提交",
    next: "hoox skill publish <submissionId>",
  },
  "skill create": {
    summary: "提交一个 Skill 版本",
    fields: "用 --dir 指定含 SKILL.md 的本地目录时，输入 JSON 省略 files。",
    next: "hoox skill publish <submissionId>",
  },
  "skill publish": {
    summary: "发布 Skill 提交",
    fields:
      "expectedVersionToken 取自 skill create 回执或 skill list 的 versionToken，新提交为 0。首次发布须设 recommended: true。",
    next: "把 skillId 与 version 写进 Agent 配置。",
  },
  "agent list": { summary: "列出 Agent", next: "hoox agent revisions <definitionId>" },
  "agent create": {
    summary: "新建 Agent 与首个草稿版本",
    fields: `expectedGeneration 填 0。content 含提示词、推荐问题、模型、工具与 Skill。includeTenantSkills 为 false 时，用户端技能中心装的 Skill 不会进入运行，用户端绑定该 Agent 时也不展示技能中心。versionNotes 可选，写这版改了什么，最长 2000 字。\n${agentToolFields}\n用 hoox catalog tools --json 找到已发布 HTTP 工具，从 data.batches[].tools[].toolVersionId 取值，替换示例中 content.tools.externalTools[0].versionId。id 和 revisionId 填你为新 Agent 和首个版本选的标识。`,
    next: "hoox playground start 试跑草稿。",
  },
  "agent revisions": {
    summary: "查看版本历史、当前线上版本和发布决定",
    fields:
      "publicationDecision.outcome 为 not_published 表示已记录不发布的决定，版本状态仍为 draft。",
    next: "hoox agent revision <definitionId> <revisionId>",
  },
  "agent revision": { summary: "读取一个版本的完整配置", next: "修改后 hoox agent save。" },
  "agent save": {
    summary: "为现有 Agent 追加草稿版本",
    fields: `${generation}回执的 definitionGeneration 是保存后的新值。versionNotes 可选，写这版改了什么，最长 2000 字。\n${agentToolFields}`,
    next: "用同一评测集比较新旧版本。",
  },
  "agent publish": {
    summary: "发布指定版本",
    fields: `${generation} reason 可写发布原因。`,
    next: "返回 pending_confirmation 时把 confirmationUrl 交给开发者。",
  },
  "agent rollback": {
    summary: "重新发布历史版本",
    fields: generation,
    next: "hoox agent revisions 核对当前版本。",
  },
  "agent decline": {
    summary: "记录草稿不发布及原因",
    fields: generation,
    next: "回执 outcome 为 not_published。用 hoox agent revisions 查看该草稿的 publicationDecision。",
  },
  "agent disable": { summary: "停用已发布的 Agent", fields: generation },
  "agent restore": { summary: "恢复已撤销的 Agent", fields: generation },
  "playground start": {
    summary: "用指定版本发起一次试跑",
    fields:
      "mocks 的值是模拟返回的 JSON。客户端工具用 name 作键；HTTP 和 MCP 工具用版本 ID 作键，即 hoox agent revision <definitionId> <revisionId> 返回的 data.content.tools.externalTools[].versionId（不接受工具名）。只写该版本实际有的工具，多一个键整个请求会被拒绝。\n" +
      "填了 mock 的工具返回模拟值，不调用。未填的 HTTP 和 MCP 工具按正式运行真的调用，写操作也会执行，请接测试系统。未填的客户端工具调用失败，验证它请用接入该工具的正式客户端。",
    next: "hoox playground status <tenantId> <runId> --wait",
  },
  "playground status": {
    summary: "查看试跑状态",
    fields: "data.finalReply 是已完成的最终回复文本；暂无回复或无正文权限时为 null。",
    next: "hoox runs trace <tenantId> <runId> -o trace.json",
  },
  "eval suites": {
    summary: "列出评测集",
    fields: "包括后台有权查看的评测集和本工作区用 CLI 创建的评测集。",
    next: "hoox eval cases <suiteId>",
  },
  "eval suite": {
    summary: "读取一个评测集，含评审设置",
    fields: "data.reviewer 是当前评审设置，null 表示未配置；无正文权限时不返回该字段。",
    next: "hoox eval update <suiteId>",
  },
  "eval reviewer-models": {
    summary: "列出可用于模型评分的评审模型",
    next: "把完整对象写进评测集的 reviewer.model。",
  },
  "eval create": {
    summary: "新建评测集",
    fields: `reviewer 可选，可用 hoox eval update 修改。示例中的模型引用需换成当前目录中的值。\n${assertionFields}`,
    next: "hoox eval add-cases <suiteId>",
  },
  "eval update": {
    summary: "修改评测集名称、说明或评审设置",
    fields: `本命令不改用例；增、改、停用用例用 hoox eval save-cases。expectedContentVersion 取自 eval suites。changes 只传要修改的字段，reviewer 设为 null 可清除评审设置。${reviewerConfig}修改仅用于随后发起的批次。`,
    next: "hoox eval preview <suiteId>",
  },
  "eval cases": {
    summary: "列出评测用例",
    fields:
      "合成用例和来源可读的导入用例带 content。来源不可读的导入用例保留 caseId，名称脱敏并省略 content。",
    next: "hoox eval preview <suiteId>",
  },
  "eval add-cases": {
    summary: "从一个文件批量添加用例",
    fields: `--input 接受 JSON 数组（.json）或 JSONL（.jsonl），每条含 name、inputText、assertions，可选 attachments。路径 /0 表示数组第一条，/lines/1 表示 JSONL 第一行。超过单次上限时自动分批，已提交的批次不回滚。\n多轮题需要给评测集配置评审模型。goal 告诉扮演用户的模型要做什么，maxTurns 限制总轮数（默认 10，可填 1–20）。指定工具返回时，toolResponses 每项含 toolName、status（100–599 的整数）和 body（字符串，JSON 正文也写成字符串）。HTTP 和 MCP 在 toolResponses 和工具检查项中都使用 hoox catalog tools --json 返回的 data.batches[].tools[].modelToolName。示例中的 http__tickets 换成目标版本已启用的工具名。\n${assertionFields}`,
    next: "hoox eval preview <suiteId>",
  },
  "eval draft-cases": {
    summary: "把真实运行起草成评测用例，写入文件供编辑",
    fields: `items 每项含 tenantId 和 runId（取自 user-runs list 或 user-screening results），最多 50 条。可选 priorTurnCount（0–10，默认带上最近最多三轮）和 textOnly（不带附件）。顶层的 suiteId 用于标记已在该评测集里的运行。locale（zh 或 en）选择题名语言。草稿的 assertions 默认为空，检查内容由你决定。格式示例：{"assertions":[{"kind":"text_contains","value":"订单已确认"}]}。reference 含供对照的真实对话，请妥善保管文件。`,
    next: "定义检查项后执行 hoox eval import-runs <suiteId> --input cases.json",
  },
  "eval import-runs": {
    summary: "把起草好的真实运行加入评测集",
    fields:
      "--input 用 eval draft-cases 生成的文件，允许 assertions 留空。逐条返回 added、existing（已在评测集里，跳过）或 failed 及原因；可以重复执行，不会重复添加。前文按原文重放，只评最后一轮；前文里的工具调用、生成的文件和当时的外部数据不会重现。",
    next: "用回执的 caseIds 填写 launch.json，执行 hoox eval start <suiteId>",
  },
  "eval save-cases": {
    summary: "按操作列表增、改、停用用例（单次最多 100 项）",
    fields: [
      "expectedContentVersion 取自 eval suites 的 contentVersion，caseId 取自 eval cases。operations 每项用 op 区分（没有 create、delete）：",
      '  新增 {"op":"add","value":{"name":"…","inputText":"…","attachments":[],"assertions":[{"kind":"text_contains","value":"确认"}]}}',
      '  修改 {"op":"update","caseId":"case_example","changes":{"inputText":"…"}}，changes 只写要改的字段，assertions 整组替换',
      '  停用 {"op":"retire","caseId":"case_example"}',
      assertionFields,
    ].join("\n"),
    next: "只新增时用 hoox eval add-cases 更简单。",
  },
  "eval preview": {
    summary: "预检一次评测运行",
    fields: `${launchFields}estimate 按历史批次推算：每个目标版本都要在当前用例集版本上有一次跑完全部用例的批次，且 repeats 为 1、不带 caseIds，否则为 null。`,
    next: "hoox eval start <suiteId>",
  },
  "eval start": {
    summary: "发起评测",
    fields: launchFields,
    next: "hoox eval status <suiteId> <batchId> --wait",
  },
  "eval run": {
    summary: "运行评测并用本地脚本判定，或重评已有批次",
    fields: `默认评测当前发布版本。可用 --idempotency-key <key> 重试同一次发起。--batch 只执行评分脚本。-- 后依次给出命令和参数。只要有题未得到有效脚本判定就以退出码 7 结束，题目未通过不影响退出码。评测会真的调用工具，请接测试系统。
评分脚本每题从标准输入收到一份 JSON。主要字段如下。
  name、input、finalReply、turns[].{input,finalReply}
  toolCalls[].{tool,idempotencyKey,request,response,configured}：HTTP、MCP 和指定返回的工具，部分字段随工具类型变化。HTTP 请求用 request.{method,path,body}，MCP 用 request.arguments；response 含 status、body，也可能为 null。
  toolTrace[].{turn,tool,arguments,result,isError}：从 arguments 取模型传给工具的参数，包含内置工具。
  files[].{turn,name,type,path}：交付文件的本地路径在 path，脚本结束后删除。下载需要在 hoox login 时勾选授权。
  usage.{tokens,coverage}：tokens 含 input、output、cacheRead。
  duration.{totalMs,coverage}：总耗时（毫秒）。
  gaps[]：材料缺口的说明文字。files 或 toolTrace 为 null 表示没有取到这部分材料。
在 POSIX shell 保存已有批次的评分材料（有材料的题各写一份并打印路径，未给出判定时退出 7 并保留原判定）：
  hoox eval run SUITE --batch BATCH -- sh -c 'sample=$(mktemp /tmp/hoox-grader.XXXXXX) && cat > "$sample" && printf "%s\\n" "$sample" >&2'
复制样本，只改 finalReply 和 turns 最后一项的 finalReply。用 node ./evals/check-progress.mjs < /tmp/hoox-grader.XXXXXX 离线试分，换成自己的脚本和样本路径。
用一句对的和一句错的各试一次，允许表达相同事实的不同答法。样本含真实数据，别提交到仓库。`,
  },
  "eval status": {
    summary: "查看评测批次状态",
    fields: "completed 表示所有用例已结算，unknown 是已结算但无法判定。--wait 只等待指定批次。",
    next: "hoox eval results <suiteId> --query batchIds=<batchId>",
  },
  "eval batches": {
    summary: "翻查历史批次",
    next: "hoox eval results <suiteId> --query batchIds=a,b",
  },
  "eval results": {
    summary: "查看逐题结果矩阵",
    next: "对失败的题用 hoox eval trace <suiteId> <batchId> <caseId> -o trace.json",
  },
  "eval case": {
    summary: "读取一条用例的回复与断言结果",
    fields: "有正文权限时，模型评分的理由在对应的 data.assertions[].reason。",
    next: "hoox eval trace 取完整轨迹。",
  },
  "eval trace": {
    summary: "导出一条评测用例的详情与完整轨迹到文件",
    next: "按 trace 修改 Agent，追加草稿后复跑。",
  },
  "eval cancel": { summary: "取消评测批次" },
  "runs list": {
    summary: "按条件查找本空间的运行",
    fields: tenantSource,
    next: "hoox runs trace <tenantId> <runId> -o trace.json",
  },
  "runs get": { summary: "查看运行状态与 Attempt", next: "hoox runs trace 导出全部内容。" },
  "runs content": { summary: "读取一个 Attempt 的正文时间线" },
  "runs trajectory": {
    summary: "读取一页原始轨迹事件",
    next: "要完整内容直接用 hoox runs trace。",
  },
  "runs trace": {
    summary: "把运行的输入、回复、全部 Attempt 与完整轨迹写到文件",
    next: "检查文件里的 complete 与 gaps，再决定改哪里。",
  },
  "runs artifacts": {
    summary: "列出本人个人空间里一次试跑或评测的交付文件",
    next: "用文件 ID 执行 hoox runs download <tenantId> <runId> <artifactId> -o <file>。",
  },
  "runs download": {
    summary: "下载本人个人空间里一次试跑或评测交付的文件",
    fields: "校验大小和摘要，已有文件不会覆盖。",
    next: "缺少权限时重新运行 hoox login 并勾选「下载本人个人空间里试跑和评测交付的文件」。",
  },
  "user-runs list": {
    summary: "查找用户端真实运行",
    fields:
      "默认不带 tenantId，返回所管理 Agent 的全部用户端运行。每位终端用户有自己的空间，填自己的空间通常查不到结果。",
    next: "用回执里每条运行的 tenantId 和 runId 执行 hoox user-runs trace <tenantId> <runId> -o trace.json",
  },
  "user-runs get": { summary: "查看用户端运行状态", next: "hoox user-runs trace" },
  "user-runs content": { summary: "读取用户端运行的正文时间线" },
  "user-runs trajectory": { summary: "读取用户端运行的一页原始轨迹事件" },
  "user-runs trace": {
    summary: "把用户端运行的完整内容写到文件",
    next: "文件含真实用户对话，只在本机使用。",
  },
  "user-screening preview": {
    summary: "预检用户端运行筛查",
    fields: `每批只限一个空间、最多 50 条。tenantId 取自 hoox user-runs list 回执里运行的 tenantId，不是开发者自己的空间。${byRunIds}estimatedCostUsd 按全部重新判定估算；已有可用判定的运行默认复用、不再计费，实际复用条数见 start 回执的 reusedRuns。`,
    next: "hoox user-screening start",
  },
  "user-screening start": {
    summary: "筛查用户端运行",
    fields: `每批只限一个空间。tenantId 取自 hoox user-runs list 回执里运行的 tenantId，不是开发者自己的空间。${byRunIds}`,
    next: "hoox user-screening status <tenantId> <batchId> --wait",
  },
  "user-screening status": {
    summary: "查看用户端筛查批次状态",
    next: "hoox user-screening results <tenantId> <batchId>",
  },
  "user-screening results": {
    summary: "读取用户端筛查结果与判定方式",
    next: "对有问题的条目用 hoox user-runs trace。",
  },
  "screening preview": {
    summary: "预检运行筛查的样本与费用",
    fields: `${screeningFields}estimatedCostUsd 按全部重新判定估算；已有可用判定的运行默认复用、不再计费，实际复用条数见 start 回执的 reusedRuns。`,
    next: "hoox screening start",
  },
  "screening start": {
    summary: "筛查已结束的运行记录",
    fields: screeningFields,
    next: "hoox screening status <tenantId> <batchId> --wait",
  },
  "screening status": {
    summary: "查看筛查批次状态",
    next: "hoox screening results <tenantId> <batchId>",
  },
  "screening results": {
    summary: "读取筛查结果与判定方式",
    fields: "screening.source：decision 为 Decision API，rule 为规则筛查，manual 为人工。",
    next: "对有问题的条目用 hoox runs trace，改 Agent 后把该场景加进评测集。",
  },
  "screening trends": { summary: "按版本查看筛查覆盖率与问题趋势" },
  "screening cancel": { summary: "取消筛查批次" },
};

const builtinDocs: Readonly<Record<string, string>> = {
  login: "登录后台，浏览器里确认授权范围",
  use: "在已登录的后台之间切换",
  logout:
    "撤销 login 保存的凭据并从本机删除。用 login --token-stdin 保存的令牌可能是在后台手动创建、别处也在用的，logout 会连它一起撤销。",
  validate: "校验 Agent YAML；--remote 需要 agent-config:read",
  push: "把 Agent YAML 上传为草稿（不发布）；需要 agent-config:write。下一步 hoox playground start",
  pull: "导出 Agent 为 YAML；需要 agent-config:read",
};

const raw = "https://raw.githubusercontent.com/hooxing/hoox/main";

const introduction = `hoox 是开源的云端 Agent 平台：写好提示词、接上工具和 Skill，就能得到一个可以发布使用的 Agent。
本命令行让开发者和编码 Agent 完成后台工作：新建 Agent → 试跑看 trace → 建评测集 → 按结果改进 → 发布 → 筛查真实记录再修正。
第一次使用先读 hoox guide。`;

const issueReporting = `## 发现平台问题时
1. 先判断是平台问题，还是 Agent 配置或用法问题。参数错误、权限不足、网络不通和模型回答不理想通常属于后者。
2. 查重：gh issue list --repo hooxing/hoox --search "<关键词>"
3. 提交：gh issue create --repo hooxing/hoox
   写清 CLI 版本（hoox --version）、命令、错误码、requestId、复现步骤、预期与实际。只提 issue，不提 PR。
4. 仓库是公开的：不写密钥、令牌、客户对话原文、客户信息、内部地址和完整 trace。
5. 安全漏洞不要发 issue，走 https://github.com/hooxing/hoox/security/advisories/new
hoox 不会代你调用 gh，也不会自动上传任何内容。`;

const guideTopics: Readonly<Record<GuideTopic, GuideText>> = {
  create: {
    title: "从想法到第一版 Agent",
    body: `## 从想法到第一版 Agent
1. hoox login <后台 API 地址>，由开发者在浏览器确认；hoox auth status 查看权限。开发者要求退出时用 hoox logout。
2. 看可用资源：hoox catalog models、hoox catalog tools、hoox skill list。
3. 需要外部工具：hoox tool create → tool probe → tool publish。
   需要 Skill：hoox skill create --input meta.json --dir <Skill 目录> → skill publish。
4. 起草提示词、推荐问题与配置：hoox agent create --input agent.json（示例见 hoox agent create --help），
   或写 agent.yaml 后 hoox validate agent.yaml --remote → hoox push agent.yaml。
   includeTenantSkills 保持 true；设为 false 时用户端技能中心装的 Skill 不生效。
5. 外部服务的密钥只能由开发者在后台填写。不要向开发者索要密钥。`,
  },
  test: {
    title: "试跑并读取 trace",
    body: `## 试跑并读取 trace
1. hoox playground start --input run.json（固定草稿 revisionId，输入用合成数据）。
   未填 mocks 的 HTTP 和 MCP 工具会真的调用（含写操作），请接测试系统。
2. hoox playground status <tenantId> <runId> --wait（退出码 6 表示仍在运行，用原 ID 继续查）。
   --wait 被 Ctrl+C 或 SIGTERM 中断时任务继续执行，按标准错误里的命令接着查。
   部署重启造成的 502、503、504 会自动退避重试约一分钟。仍报 retryable: true 时稍后重新执行；
   带 idempotencyKey 的写操作用 --idempotency-key 传回原键，避免重复写入。
3. hoox runs trace <tenantId> <runId> -o trace.json
4. 先看文件里的 complete 与 gaps：有缺口时不要把文件当作完整记录。
   再看 finalReply、attempts[].timeline（按步骤归并）和 attempts[].events（原始事件）。
5. 核验交付文件：重新运行 hoox login 并勾选「下载本人个人空间里试跑和评测交付的文件」，
   用 hoox runs artifacts <tenantId> <runId> 列出文件，再用 hoox runs download <tenantId> <runId> <artifactId> -o <file> 下载。`,
  },
  eval: {
    title: "建评测集并运行",
    body: `## 建评测集并运行
1. hoox eval create --input suite.json（见 --help 的完整示例）。模型用 hoox eval reviewer-models 选取，已有套件的名称、说明和评审设置用 hoox eval update 修改，用例用 hoox eval save-cases 修改。
2. hoox eval add-cases <suiteId> --input cases.jsonl 或用 hoox eval save-cases 修改。cases.jsonl 示例：
${JSON.stringify(evaluationCase)}
   将示例中的工具名替换为目标版本已启用的工具名，查法见 hoox eval add-cases --help。
${assertionFields}
3. hoox eval preview <suiteId> --input launch.json → hoox eval start <suiteId> --input launch.json
   preview 的 estimate 要有同版本用例集上的完整历史批次才给出，首次运行为 null。
4. 对回执的每个 batchId 执行 hoox eval status <suiteId> <batchId> --wait；completed 可包含已结算的 unknown。
   passRate 和 averageScore 分开报告；无必须项时只计分。重复运行的 sampleGroup 分别报告至少一次、每次都通过的题数。
   用 hoox eval results <suiteId> --query batchIds=<逗号分隔的批次ID> 比较同一批次集合。
5. 失败的题：hoox eval trace <suiteId> <batchId> <caseId> -o case.json
   调试本地评分脚本时，见 hoox eval run --help 的样本回放步骤。
6. 核验产出时从用例详情取得 Run ID，按 hoox guide test 的交付文件步骤下载。`,
  },
  improve: {
    title: "按结果改进并发布",
    body: `## 按结果改进并发布
1. 从 trace 判断原因：提示词、模型、工具、Skill 还是输入本身。
2. hoox agent save <definitionId> --input revision.json 追加草稿（expectedGeneration 取自 agent revisions 的 definition.generation）。
   回执的 definitionGeneration 是保存后的新值，发布时直接用。
3. 用同一评测集跑新旧两个版本再比较；波动的题设 repeats。
4. 通过后 hoox agent publish <definitionId> <revisionId> --input publish.json（reason 写明依据）。
   hoox agent decline 记录不发布的原因，agent revisions 的 publicationDecision 显示 not_published。
   需要回退时用 hoox agent rollback。需要停用时用 hoox agent disable <definitionId> --input disable.json。
5. 用户端入口切换返回 confirmationUrl，交给开发者确认。`,
  },
  screening: {
    title: "筛查真实记录并修正",
    body: `## 筛查真实记录并修正
1. hoox screening preview --input screening.json（用户端真实对话用 user-screening，需单独授权）。
   按运行 ID 筛查时给 runIds，时间范围仍必填且要覆盖它们，去掉 selection 和 limit。
   results 的 hint 会列出复用了此前判定的运行。
   用户端先用 hoox user-runs list（不带 tenantId）查运行；每位终端用户有自己的空间，
   user-screening 每批只限一个空间，tenantId 取自该回执。
   筛查只统计所选空间内用户的真实对话（normal、api 的已结束运行），试跑和评测不计入。
   匹配数为 0 时可放宽时间范围或调整 Agent 筛选；指定的 runIds 含试跑或评测时，
   preview 在 data.excludedRuns 列出因来源不支持而被排除的运行，start 返回 UNSUPPORTED_RUN_ORIGIN 字段错误。
   credentialConfigured 为 false 表示没有可用的共用 Decision API 密钥，只能做规则筛查；
   请开发者在后台“评测 → 运行筛查 → 筛查配置”填写一次，所有空间共用。密钥不经过命令行。
2. hoox screening start → screening status --wait → screening results。
   每条结果的 screening.source 是判定方式：decision（Decision API）、rule（规则）、manual（人工）。
3. 有问题的记录：用结果里的 runId 执行 hoox runs trace <tenantId> <runId> -o trace.json。
   运行（含试跑状态）、筛查结果、空间列表和 Agent 版本记录默认不输出邮箱，确实需要时加 --show-email；对话正文保持原文。
4. 把有问题的用户端运行加入评测集：hoox eval draft-cases --input runs.json -o cases.json，
   在 assertions 中定义检查项后 hoox eval import-runs <suiteId> --input cases.json。
   导入的用例受正文权限保护并留有审计；不要把真实对话原文复制进普通用例、代码或 issue。
5. 改 Agent（见 hoox guide improve），用回执的 caseIds 复跑这些用例。`,
  },
  issues: { title: "向平台提 issue", body: issueReporting },
};

const links = `## 文档（原始 Markdown，可直接读取）
- 命令、凭据、输出与退出码：${raw}/docs/reference/cli.md
- Agent 配置文件字段：${raw}/docs/reference/agent-configuration.md
- 管理 API OpenAPI：${raw}/docs/reference/openapi/admin-v1.json
- 文档索引：${raw}/docs/README.md`;

const help = `用法：
  hoox --version
  hoox guide [主题]          按任务阅读使用说明与文档链接
  hoox login [<后台 API 地址>] [--name <设备名>] [--no-browser]
  hoox login [<后台 API 地址>] --token-stdin
      登录后台，浏览器里确认授权范围
  hoox use <后台 API 地址>
      在已登录的后台之间切换
  hoox logout [<后台 API 地址>]
      撤销 login 保存的凭据并从本机删除
  hoox validate <file.yaml> [--remote] [--definition <id> --expected-generation <n>]
      校验 Agent YAML
  hoox push <file.yaml> [--definition <id>] [--expected-generation <n>] [--dry-run]
      把 Agent YAML 上传为草稿（不发布）
  hoox pull <definitionId> [--revision <id>] [-o <file>]
      导出 Agent 为 YAML

公共参数：--json、--token-file <file>、--help
环境变量：HOOX_URL（后台地址）、HOOX_TOKEN（后台 Bearer 凭据）、HOOX_CREDENTIAL_DIR（凭据目录）
push 只创建草稿，不自动发布。pull 默认导出当前已发布版本；-o 不覆盖已有文件。
push 自动生成幂等键。需要指定幂等键时，用 hoox agent create 或 hoox agent save 提交 JSON 请求。
部署重启期间的 502、503、504：只读请求、--wait 和带幂等键的写操作自动退避重试（约一分钟）；
仍失败时按错误里的 retryable 和 idempotencyKey 处理。没有幂等键的写操作不重试，先核对后台状态。
退出码：0 成功，1 参数错误，2 校验失败（含目标不存在、版本冲突），3 认证/授权失败，4 网络/服务错误，5 文件错误，6 等待超时，7 脚本未给出有效判定，
130 等待时按 Ctrl+C，143 等待时收到终止信号（SIGTERM）。
130、143 指带 --wait 的命令在 macOS、Linux 上被中断：只停止等待，任务不受影响、仍在后台执行，
可用标准错误提示里的命令接着看。其他命令被中断时同样按信号退出，但没有续查提示。
`;

function guideIndex(topics: string) {
  return `${introduction}

用 hoox guide <主题> 阅读某一步，hoox guide all 阅读全部：
${topics}

每条命令的参数、权限和示例用 --help 查看。

${links}
`;
}

const httpDraftHelp =
  "示例用 example.com 演示格式。实际使用时填写出站策略允许的 HTTPS 服务地址。不要把密钥写进固定参数，请在后台填写密钥。";

const httpToolDocs: Record<
  "createHttpToolDraft" | "updateHttpToolDraft" | "publishHttpToolDraft",
  CommandDoc
> = {
  createHttpToolDraft: {
    summary: "新建 HTTP 工具草稿",
    fields: `设置 expectedGeneration 为 0，HTTP 请求定义放在 settings.httpSpec。服务需要认证时，把 credentialSetupUrl 交给开发者在后台填写凭据。${httpDraftHelp}`,
    next: "hoox tool publish <draftId> --http",
  },
  updateHttpToolDraft: {
    summary: "修改 HTTP 工具草稿",
    fields: `提交完整 settings。新建后直接更新时用 expectedGeneration: 0。后续使用上一步回执或 hoox catalog tools 中 httpDrafts 的 generation。服务需要认证时，把 credentialSetupUrl 交给开发者在后台填写凭据。${httpDraftHelp}`,
    next: "hoox tool publish <draftId> --http",
  },
  publishHttpToolDraft: {
    summary: "发布 HTTP 工具",
    fields:
      "新建后直接发布时用 expectedGeneration: 0。更新或在后台填写密钥后，使用回执或 hoox catalog tools 中 httpDrafts 的当前 generation。",
    next: "hoox catalog tools 取版本 ID。",
  },
};

export const zhDocs = {
  help,
  introduction,
  issueReporting,
  guideTopics,
  guideIndex,
  links,
  commandDocs,
  httpToolDocs,
  httpToolHelp: "HTTP 工具加 --http；用 --http --help 查看 HTTP 入参示例。",
  builtinDocs,
  userAppStatusGrant,
  examples,
  evaluationCase,
};
