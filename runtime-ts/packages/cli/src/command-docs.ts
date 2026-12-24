import type { CommandName } from "./admin-commands.js";

/** 每条管理命令的用途与下一步。参数、权限和示例由命令表与协议生成，这里不重复。 */
export interface CommandDoc {
  readonly summary: string;
  readonly fields?: string;
  readonly next?: string;
}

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
  "必填：expectedContentVersion（取自 eval suites 的 contentVersion）、targets（1–6 项，每项含 definitionId 和 revisionId，取自 agent list 与 agent revisions）、maxConcurrency（1–32）。可选：repeats（每题次数，1–5）、caseIds（取自 eval cases，只跑部分用例）。";
export const userAppStatusGrant =
  "查看绑定也需要 user-app:write，因为状态和 generation 用于申请入口切换。";
const reviewerConfig =
  "模型评分标准写在 reviewer.rubric；reviewer.model 从 hoox eval reviewer-models 复制完整引用。";
export const assertionFields = [
  "每个断言按 kind 填字段：",
  "  text_contains：value；可选 negate",
  "  text_regex：pattern（RE2）；可选 negate",
  "  tool_called：toolName；可选 negate",
  "  tool_called_args：toolName、expectedArgs（对象）",
  "  artifact_exists：可选 name、type",
  "  model_score：minimumScore（0–1）；可选 rubric，只用于这条断言的评分标准，省略时用评测集的 reviewer.rubric",
  "negate: true 取反。" + reviewerConfig,
].join("\n");

export const commandDocs: Record<CommandName, CommandDoc> = {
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
    next: "把版本 ID 写进 Agent 配置的 tools。",
  },
  "catalog workspaces": {
    summary: "列出可访问的空间（tenantId）",
    next: "运行与筛查命令需要 tenantId。",
  },
  "tool create": {
    summary: "新建 MCP 工具草稿",
    fields: "草稿不含密钥；需要认证时把 credentialSetupUrl 交给开发者在后台填写。",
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
    summary: "发布 MCP 工具",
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
    fields:
      "expectedGeneration 填 0。content 含提示词、推荐问题、模型、工具与 Skill。includeTenantSkills 为 false 时，用户端技能中心装的 Skill 不会进入运行，用户端绑定该 Agent 时也不展示技能中心。versionNotes 可选，写这版改了什么，最长 2000 字。",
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
    fields: `${generation}回执的 definitionGeneration 是保存后的新值。versionNotes 可选，写这版改了什么，最长 2000 字。`,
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
  "agent restore": { summary: "恢复已停用的 Agent", fields: generation },
  "playground start": {
    summary: "用指定版本发起一次试跑",
    next: "hoox playground status <tenantId> <runId> --wait",
  },
  "playground status": {
    summary: "查看试跑状态",
    next: "hoox runs trace <tenantId> <runId> -o trace.json",
  },
  "eval suites": { summary: "列出评测集", next: "hoox eval cases <suiteId>" },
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
  "eval cases": { summary: "列出评测用例", next: "hoox eval preview <suiteId>" },
  "eval add-cases": {
    summary: "从一个文件批量添加用例",
    fields: `--input 接受 JSON 数组（.json）或 JSONL（.jsonl），每条含 name、inputText、assertions，可选 attachments。路径 /0 表示数组第一条，/lines/1 表示 JSONL 第一行。超过单次上限时自动分批，已提交的批次不回滚。\n${assertionFields}`,
    next: "hoox eval preview <suiteId>",
  },
  "eval draft-cases": {
    summary: "把真实运行起草成评测用例，写入文件供编辑",
    fields:
      "items 每项含 tenantId 和 runId（取自 user-runs list 或 user-screening results），最多 50 条；可选 priorTurnCount（带几轮前文，0–10，省略时按筛查判断建议）和 textOnly（不带附件）。给出 suiteId 时标出已在该评测集里的运行。评分标准由固定模板和已有筛查结果生成，不调用模型；〔待补充〕需要补完或删掉。文件里的 reference 是供对照的真实对话，请妥善保管。",
    next: "编辑文件后执行 hoox eval import-runs <suiteId> --input cases.json",
  },
  "eval import-runs": {
    summary: "把起草好的真实运行加入评测集",
    fields:
      "--input 用 eval draft-cases 生成的文件。逐条返回 added、existing（已在评测集里，跳过）或 failed 及原因；可以重复执行，不会重复添加。前文按原文重放，只评最后一轮；前文里的工具调用、生成的文件和当时的外部数据不会重现。",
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

export const builtinDocs: Readonly<Record<string, string>> = {
  login: "登录后台，浏览器里确认授权范围",
  use: "在已登录的后台之间切换",
  validate: "校验 Agent YAML；--remote 需要 agent-config:read",
  push: "把 Agent YAML 上传为草稿（不发布）；需要 agent-config:write。下一步 hoox playground start",
  pull: "导出 Agent 为 YAML；需要 agent-config:read",
};
