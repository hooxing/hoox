import { externalToolSchemaKeywords } from "@hoox/domain";
import { type FieldWording, zhFieldWording } from "@hoox/protocol";
import { zhDocs } from "./zh-docs.js";

/** 中文文案。en.ts 按本文件的类型逐键对照，缺译或多出的键会使类型检查失败。 */
const fieldWording: FieldWording = zhFieldWording;

export const zh = {
  docs: zhDocs,
  fieldWording,
  list: (items: readonly string[]) => items.join("、"),

  // 帮助与通用输出
  workflowHeading: "管理工作流命令",
  queryUsage:
    "使用 --query 字段=值 传递查询参数。支持写入的命令可用 --idempotency-key 指定幂等键。",
  optionsLine: (flags: string) => `选项：${flags}`,
  jsonExample: "输出 JSON 示例",
  caseFileExample: "用例文件示例（JSONL，每行一条）",
  requestExample: "请求 JSON 示例",
  queryExample: "查询示例",
  queryFields: (fields: string) => ` [--query <字段=值>]\n查询字段：${fields}`,
  directoryOption: " [--dir <目录>]",
  requiredPermission: (permission: string) =>
    `所需权限：${permission}（hoox auth status 查看当前凭据）`,
  fieldsNote: (text: string) => `要点：${text}`,
  nextNote: (text: string) => `下一步：${text}`,
  emailNote:
    "默认不输出邮箱（包括用邮箱充当的姓名和空间名），需要时加 --show-email。对话正文保持原文。",

  // 参数与本地文件
  invalidArguments: "参数无效，请运行 hoox --help",
  invalidGuideArguments: "参数无效，请运行 hoox guide 查看主题",
  unsupportedPushOption: "hoox push 不支持此参数。请运行 hoox push --help 查看可用参数。",
  pushIdempotencyKey: (nextOperation: string) =>
    `hoox push 不支持 --idempotency-key。请将请求写成 JSON 后改用 ${nextOperation}。`,
  requestJsonNotYaml:
    "validate 和 push 接收 Agent 配置 YAML。请求 JSON 请用 hoox agent create --input 或 hoox agent save --input。",
  readFailed: "无法读取文件：请确认文件存在、是 UTF-8 普通文件且未超出大小限制",
  outputUnavailable: "请指定可写目录中的新文件名，已有文件不会覆盖。",
  outputWriteFailed: "无法写入输出文件；文件已存在时不会覆盖",
  inputNotJsonObject: "输入须为 JSON 对象",
  inputHasFiles: "使用 --dir 时输入 JSON 须省略 files",
  inputInvalidFields: "输入包含不允许或无效的字段",
  skillDirectoryUnreadable:
    "无法读取 Skill 目录：须为目录，只含普通文件，最多 256 个文件、合计 32 MiB",
  skillMarkdownMissing: "Skill 目录根部缺少 SKILL.md",
  caseLineNotJson: (line: number) => `第 ${line} 行须为有效 JSON`,
  caseFileFormat: "用例文件须为 JSON 数组，或每行一个 JSON 对象",
  caseFileEmpty: "用例文件是空的",
  caseNotObject: (index: number) => `第 ${index} 条用例须为 JSON 对象`,
  caseTooLarge: (index: number) => `第 ${index} 条用例超过单次请求大小上限，请缩短内容`,
  caseFileInvalid: "用例文件含无效字段",
  runCasesFormat: "输入须为含非空 items 数组的 JSON 对象",
  runCasesTooMany: (limit: number) => `一次最多处理 ${limit} 条运行，请拆成多个文件`,
  /** 接在原错误消息后。 */
  casesPartiallyAdded: (added: number, contentVersion: number) =>
    `。前 ${added} 条已添加（用例集版本 ${contentVersion}），请从第 ${added + 1} 条起另存文件后重试`,

  // 校验与执行结果
  localValid: "本地结构校验通过（未联网，未校验远程引用）",
  remoteValid: "远程校验通过，未创建或发布草稿",
  remoteInvalid: "远程配置校验失败",
  configurationInvalid: "Agent 配置文件校验失败",
  draftStatus: "状态：草稿（未发布）",
  noPublishedRevision: "该 Definition 没有当前已发布版本，请用 --revision 显式选择草稿",
  yamlWritten: "YAML 已写入指定文件",
  commandFailed: "命令执行失败",
  plannedRuns: (total: number) => `计划启动 ${total} 次评测运行。`,
  graderBatch: (suiteId: string, batchId: string) =>
    `评测批次 ${batchId}。在后台的 Agent 评测记录查看，或运行 hoox eval results ${suiteId} --query batchIds=${batchId}。`,
  graderNoRevision: "Agent 没有当前发布版本，请用 --revision 指定要评测的版本。",
  graderNoEvidence: (caseName: string) => `${caseName} · 无法读取脚本评分材料`,
  graderFailed: (
    caseName: string,
    failure: "exit" | "timeout" | "output_limit" | "spawn_error" | "format",
    code: number | string | undefined,
  ) =>
    `${caseName} · 无法判定 · ${
      {
        exit: `脚本退出（${code ?? "未知状态"}）`,
        timeout: "脚本超时",
        output_limit: "脚本输出超限",
        spawn_error: `脚本启动失败（${code ?? "未知状态"}）`,
        format: "脚本输出格式无效",
      }[failure]
    }`,
  graderIncomplete: (ungraded: number, keptPrevious: number) =>
    keptPrevious === 0
      ? `${ungraded} 道题未得到有效脚本判定。`
      : keptPrevious === ungraded
        ? `${ungraded} 道题未得到有效脚本判定，已保留旧判定。`
        : `${ungraded} 道题未得到有效脚本判定（其中 ${keptPrevious} 道保留了旧判定）。`,
  materials: {
    turn: (turn: number, reason: string) => `第 ${turn} 轮：${reason}`,
    detail: "未取得运行信息，交付文件、工具调用、用量和耗时缺失。",
    tools: "未取得工具调用。",
    files: "未取得交付文件。",
    download: (name: string) => `未下载交付文件 ${name}。`,
    earlierTurns: "未取得前几轮的交付文件和工具调用。",
    retried: "这轮重试过，交付文件可能含中断前那次的文件",
    overTotal: (name: string) => `交付文件总量超过单题 128 MiB 上限，未下载 ${name}`,
  },
  privateOutputNotice: "输出可能包含终端用户的真实对话内容。正文读取已按后台权限审计。",
  interrupted: (resume: string) => `已中断等待，任务不受影响，仍在后台执行。继续查看：${resume}`,
  platformIssueHint:
    "这可能是 hoox 平台问题。确认不是配置或用法问题后，可按 hoox guide issues 查重并提交 issue。",

  // 凭据与登录
  invalidUrl: "请用 hoox login <后台地址> 选择后台 HTTPS origin（本机可用 HTTP），或设置 HOOX_URL",
  loginFirst: "请先登录该后台",
  originSelected: (origin: string) => `已选择后台 ${origin}`,
  loggedOut: (origin: string, revoked: boolean) =>
    revoked
      ? `已退出 ${origin}：服务端授权已撤销，本机凭据已删除。`
      : `已退出 ${origin}：凭据此前已失效，本机凭据已删除。`,
  notLoggedIn: (origin: string) => `本机没有 ${origin} 的登录凭据，无需退出。`,
  externalTokenKept: (sources: readonly string[]) =>
    `${sources.join("、")} 中的令牌不是 login 保存的，logout 没有撤销它。不再使用时请停止传入，并到后台「后台凭据」页面撤销。`,
  revokeUnconfirmed: (reason: string) =>
    `本机凭据已删除，但没能确认服务端授权已撤销（${reason}），它可能仍然有效。请登录后台，在「后台凭据」页面撤销。`,
  credentialDeleteFailed: (revoked: boolean): string =>
    revoked
      ? "服务端授权已失效，但无法删除本机凭据文件，请检查凭据目录权限"
      : "没能确认服务端授权已撤销，也无法删除本机凭据文件。请到后台「后台凭据」页面撤销，并检查凭据目录权限",
  loggedIn: (origin: string) => `已登录 ${origin}`,
  loggedInUntil: (origin: string, expiresAt: string, autoRenew: boolean) =>
    `已登录 ${origin}，凭据到期时间 ${expiresAt}${
      autoRenew
        ? "。成功使用时自动续期，连续 30 天未使用后需重新运行 hoox login。"
        : "。到期后请重新运行 hoox login。"
    }`,
  credentialReadFailed: "无法安全读取本地凭据，请重新登录",
  credentialWriteFailed: "无法安全写入本地凭据，请检查帐号的凭据目录权限",
  originReadFailed: "无法安全读取已选择的后台地址",
  originWriteFailed: "无法保存后台地址，请检查帐号的凭据目录权限",
  missingToken: "请运行 hoox login，或通过 HOOX_TOKEN 或 --token-file 提供有效的后台凭据",
  enterValidToken: "请输入有效的后台凭据",
  tokenRejected:
    "后台凭据无效、已过期或已撤销，请在后台创建新凭据后重新运行 hoox login --token-stdin",
  authorizationLink: (url: string, code: string) => `浏览器授权链接 ${url}\n请确认授权码 ${code}`,
  authorizationExpired: "授权链接已过期，请重新运行 hoox login",
  loginUnreachable: "无法连接后台，请检查地址和网络",
  loginVerifyUnreachable: "无法验证后台凭据，请检查地址和网络",
  loginTokenLimit: "有效凭据已达创建者或平台上限，请在后台撤销不用的凭据后重新运行 hoox login",
  loginPendingLimit: "当前待授权请求过多，请稍后重新运行 hoox login",
  loginFailed: "后台无法完成命令行授权",

  // 后台响应
  invalidResponse: "后台返回了无效响应",
  unauthorized: "后台凭据无效、已过期或已撤销。请重新运行 hoox login。",
  unauthorizedManualToken:
    "后台凭据无效、已过期或已撤销。请重新运行 hoox login，如果使用手动令牌，请提供新令牌。",
  forbidden: "当前身份无权执行此操作，请运行 hoox auth status 查看权限",
  outcomeUnknown: "写入结果未知，请先核对后台草稿，不要直接重复推送",
  serviceFailed: "后台服务未能完成请求",
  serviceUnavailable: "后台服务暂时不可用",
  requestFailed: "后台请求失败或超时；未确认 push 结果时请先核对后台草稿，勿直接重复推送",
  sensitiveResponse: "后台响应包含敏感凭据，已拒绝输出",
  agentNotFound: "找不到指定的 Agent 或版本。请核对 ID；当前身份看不到的对象也按找不到处理。",
  validationFailed: "配置校验失败、目标不存在或版本冲突",
  fieldCodes: {
    INVALID: "字段值无效",
    REQUIRED: "缺少必填字段",
    UNKNOWN_FIELD: "包含未知字段",
    TOO_SMALL: "字段值低于允许范围",
    TOO_LARGE: "字段值超过允许范围",
    INVALID_TYPE: "字段类型无效",
    INVALID_FORMAT: "字段格式无效",
    CONFLICT: "字段与当前状态冲突",
    UNKNOWN_SCHEMA_VERSION: "不支持的配置格式版本",
    INVALID_VALUE: "字段值无效",
    YAML_SYNTAX: "YAML 语法无效",
    YAML_DUPLICATE_KEY: "YAML 中存在重复键",
    YAML_ALIAS: "YAML 别名无效",
    YAML_COMPLEXITY_LIMIT: "YAML 结构超过复杂度限制",
    DOCUMENT_TOO_LARGE: "配置文件超过允许大小",
  },
  unsupportedSchemaKeyword: (keyword: string | undefined) =>
    `${keyword ? `不支持 ${keyword}` : "包含不受支持的关键字"}。支持的关键字为 ${externalToolSchemaKeywords.join("、")}。`,
  fieldRejected: "字段值未通过校验",
  otherFieldsRejected: "另有字段未通过校验",
  /** 文本输出里代替整份配置的路径名；--json 里的 path 不随语言变化。 */
  configurationPath: "配置",
  staleGeneration: (serverMessage: string) => serverMessage,
  staleGenerationHint: (serverMessage: string) =>
    `${serverMessage}。用 hoox agent revisions <definitionId> 查看 definition.generation。`,
  staleConflict: (serverMessage: string, refresh: string) => `${serverMessage}。${refresh}。`,
  /** SDK 生成的消息本身是中文，原样使用。 */
  sdkMessage: (error: { message: string; code?: string; status?: number }) => error.message,

  // 网关与入口
  retryNotice: (status: number | undefined, seconds: number, attempt: number, total: number) =>
    `后台暂时不可用（HTTP ${status}），${seconds} 秒后重试（第 ${attempt}/${total} 次）。`,
  endpointNotExposed:
    "凭据有效，但后台入口没有向命令行开放这个接口。重新登录无法解决，请让部署方检查入口放行规则。",
  entryRejected:
    "后台入口返回了 401，且暂时无法确认是凭据失效还是接口未开放。请稍后重新执行原命令。",
  retryOriginal: "稍后重新执行原命令",
  outcomeUnknownWrite: "写入结果未知。这个操作没有幂等键，请先核对后台当前状态，不要直接重复执行",
  outcomeUnknownKeyed: (retries: number, key: string) =>
    `最多重试 ${retries} 次后仍失败，写入结果可能未知。后台恢复后用 --idempotency-key ${key} 重新执行原命令`,
  readFailedResume: (resume: string) =>
    `只读请求重试后仍失败。后台可能持续故障，任务本身不受影响；恢复后继续等待：${resume}`,
  readFailedRetryLater: "只读请求重试后仍失败。后台可能持续故障，请稍后重新执行原命令",
  runCasesRetryLater:
    "重试后仍失败。已加入评测集的运行会自动跳过，后台恢复后可以直接重新执行原命令",
  withAdvice: (message: string, advice: string) => `${message}。${advice}`,

  // 下一步
  next: {
    checkResult: "核对操作结果",
    retryWithKey: "用原幂等键重新执行原命令",
    confirmSwitch: "在后台确认用户端入口的版本切换",
    checkResultAndKey: "核对操作结果和原幂等键",
    reread: "重新读取当前对象及版本",
    newAgentGeneration: "新建 Agent 时填 0",
    userAppStatusGeneration: "用 hoox user-app status 查看 generation",
    userAppFeaturesGeneration: "用 hoox user-app features 查看 generation",
    draftGeneration: "用 hoox catalog tools 查看该草稿的 generation",
    definitionGeneration: (definitionId: string | undefined) =>
      `用 hoox agent revisions ${definitionId} 查看 definition.generation`,
  },

  // 授权
  grants: {
    delegated: {
      "external-tools:write": "注册、探测并发布平台 MCP 工具",
      "skill:publish": "发布平台 Skill",
      "model-providers:write": "创建模型供应商草稿并探测连接",
      "user-app:write": "修改用户端设置并申请入口切换",
      "user-app-runs:read": "查看和筛查所管理 Agent 的终端用户真实对话（含原文和轨迹）",
      "validation-artifacts:read":
        "下载本人个人空间里试跑和评测交付的文件（不含真实用户对话里的文件）",
    },
    workflow: "管理个人空间中的 Agent 版本（含发布与停用）、试运行、评测、筛查和真实运行原文",
    write: "Agent 配置写入（包含读取）",
  },
  missingGrants: (labels: readonly string[], note: string) =>
    `当前登录缺少授权${labels.map((label) => `「${label}」`).join("和")}。${note}请重新运行 hoox login，在授权页勾选后再试。`,

  // 找不到对象
  objects: {
    definitionId: "Agent",
    revisionId: "Agent 版本",
    suiteId: "评测集",
    caseId: "评测用例",
    runId: "运行",
    artifactId: "交付文件",
    draftId: "工具草稿",
    submissionId: "Skill 提交",
    providerKey: "模型供应商",
    revision: "模型供应商版本",
    evaluationBatch: "评测批次",
    screeningBatch: "筛查批次",
    workspace: "空间",
  },
  references: {
    agentContent: "模型、工具或 Skill",
    playground: "Agent 或版本",
    caseIds: "用例（caseId）",
    suiteId: "评测集（suiteId）",
    run: "运行",
    evaluationTargets: "Agent、版本或用例（targets、caseIds）",
    runFilter: "空间或 Agent",
    screeningScope: "空间或运行（tenantId、runIds）",
    any: "对象",
  },
  notFound: (kinds: readonly string[], referenced: string | undefined) => {
    const target = kinds.length
      ? `指定的${kinds.length > 1 ? `${kinds.slice(0, -1).join("、")}或${kinds.at(-1)}` : kinds[0]}`
      : "";
    const inBody = referenced ? `请求内容里引用的${referenced}` : "";
    const subject = [target, inBody].filter(Boolean).join("，或") || "所请求的对象";
    // 中英文之间留空格。
    const spaced = subject.replace(
      /(?<=[\u4e00-\u9fff])(?=Agent|Skill)|(?<=Agent|Skill)(?=[\u4e00-\u9fff])/gu,
      " ",
    );
    return `找不到${spaced}。请核对 ID；当前身份看不到的对象也按找不到处理。`;
  },
  artifactsNotFound:
    "找不到交付物。请确认 Run 属于本人个人空间的试跑或评测，并在后台运行详情核对 Run 和文件 ID。",

  // 空结果与判定说明
  userSpaceHint:
    "终端用户的运行在各自的个人空间里，开发者自己的空间通常查不到。去掉 tenantId 执行 hoox user-runs list，再用回执里的 tenantId 和 runId。",
  declinedHint: "已记录不发布的决定。用 hoox agent revisions 查看该草稿的 publicationDecision。",
  noEstimateHint:
    "estimate 为空表示没有可推算的历史数据：每个目标版本都要在当前用例集版本上有一次跑完全部用例的批次，且 repeats 为 1、不带 caseIds。",
  caseContentHidden: (grant: string) =>
    `这一页含有来自终端用户真实对话的用例，当前凭据不能读取正文。需要授权「${grant}」，且运行属于所管理 Agent 的用户端；其他用例可用 --query limit=1 逐条翻页读取。`,
  draftsNeedInput: "needsInput 里的草稿还有待补充的内容，补完或删掉那一行后再导入。",
  priorTurnsMayBeElsewhere:
    "limitations 含 prior_turns_may_be_elsewhere 的草稿，前文已到这段对话在本空间里最早的一轮。如果对话是从别处转入或分出的，之前的几轮带不进来。",
  runCasesFailed:
    "失败的条目按 reason 和 errors 处理后，可以用同一文件重新执行，已加入的会跳过；附件不可用时可加 textOnly: true。",
  suiteReviewerMissing:
    "评测集还没有评审模型，评分断言无法判定。先用 hoox eval update 设置 reviewer。",
  /** 多条提示拼成一段时的间隔。 */
  hintSeparator: "",
  excludedRuns: (
    listed: readonly { runId: string; origin: "playground" | "evaluation" }[],
    total: number,
    userApp: boolean,
  ) => {
    const items = listed
      .map((item) => `${item.runId}（${item.origin === "playground" ? "试跑" : "评测"}）`)
      .join("、");
    const suffix = total > listed.length ? ` 等 ${total} 条（完整清单见 data.excludedRuns）` : "";
    const next = userApp
      ? "请用 hoox user-runs list 查出可筛查的真实运行后再试。"
      : "请移除这些运行，或用 hoox runs list / hoox user-runs list 查出可筛查的真实运行后再试。";
    return `以下指定运行因来源不支持已被排除（筛查只统计已结束的真实对话 normal 和 api，试跑和评测不计入）：${items}${suffix}。${next}`;
  },
  reusedBatch: (count: number, finishedAt: string) =>
    `本批 ${count} 条复用已有结果，没有重新判定（其中最近一次判定于 ${finishedAt}，逐条时间见 results 的 items[].snapshot）。需要重新判定时，用 runIds 加 "refresh": true 发起筛查。`,
  noMatchesUserApp:
    "当前条件下匹配数为 0：筛查只统计所选空间内用户的真实对话（normal 和 api 的已结束运行），试跑和评测不计入。tenantId 应取自 hoox user-runs list（不带 tenantId 查询）回执里的运行，而不是开发者自己的空间；也可放宽时间范围或调整 Agent 筛选。",
  noMatches: (grant: string) =>
    `当前条件下匹配数为 0。请放宽时间范围或调整 Agent 筛选。筛查终端用户真实对话请用 hoox user-screening preview，需要单独授权「${grant}」。`,
  emptyBatchUserApp:
    "本次批次匹配数为 0：筛查只统计所选空间内用户的真实对话（normal 和 api 的已结束运行），试跑和评测不计入。tenantId 应取自 hoox user-runs list（不带 tenantId 查询）回执里的运行，而不是开发者自己的空间；也可放宽时间范围或调整 Agent 筛选。",
  emptyBatch: (grant: string) =>
    `本次批次匹配数为 0。请放宽时间范围或调整 Agent 筛选。筛查终端用户真实对话请用 hoox user-screening start，需要单独授权「${grant}」。`,
  noDecisionKey:
    "没有可用的共用 Decision API 密钥，本次只能做规则筛查。请开发者在后台“评测 → 运行筛查 → 筛查配置”填写一次，所有空间共用。",
  noDecisionResults:
    "本页没有 Decision API 判定。若没有可用的共用密钥，请开发者在后台“评测 → 运行筛查 → 筛查配置”填写。",
  reusedResults: (listed: readonly { runId: string; finishedAt: string }[], total: number) => {
    const items = listed.map((item) => `${item.runId}（判定于 ${item.finishedAt}）`).join("、");
    const more = total > listed.length ? ` 等（逐条见 items[].snapshot）` : "";
    return `本页 ${total} 条复用已有结果，没有重新判定：${items}${more}。需要重新判定时，用 runIds 加 "refresh": true 发起筛查。`;
  },

  // 邮箱隐藏
  identity: {
    user: "用户",
    teamSpace: "团队空间",
    personalSpace: "个人空间",
    ownedSpace: (owner: string) => `${owner}的个人空间`,
    apiUser: (id: string) => `接入用户 ${id}`,
    duplicate: (name: string, index: number) => `${name}（${index}）`,
    hiddenHint:
      "邮箱已隐藏，需要时加 --show-email。“用户 N”“个人空间 N”“团队空间 N”这类编号只在本次输出内有效。",
  },

  // 轨迹导出
  trace: {
    notice: "本文件可能包含终端用户的真实对话内容。读取已按后台权限审计。",
    argumentStatus: {
      partial: "受限字段已省略",
      limit: "超过参数取证上限",
      not_recorded: "未记录或已过期",
    },
    missingEvents: (count: number) => `评测轨迹缺少 ${count} 条持久事件，可能影响对评分依据的复核`,
    unknownTool: "未知工具",
    toolCall: (sequence: string, name: string, reason: string) =>
      `sequence ${sequence} ${name}（${reason}）`,
    missingArguments: (calls: readonly string[], impact: string) =>
      `${calls.length} 次工具调用的参数未完整留存（${calls.join("、")}）。${impact}`,
    someArgumentsMissing: (impact: string) =>
      `有工具调用的参数未完整留存（受限字段、超过取证上限、未记录或已过期）。${impact}`,
    argumentImpact: "参数缺口只影响工具参数的复核。",
    caseNeedsNoArguments: "本用例的断言无需工具参数。",
    caseArgumentImpact: "参数缺口只影响工具参数断言的判定和复核，具体判定见断言结果。",
    tooManyPages: (pages: number) => `轨迹超过 ${pages} 页，其余事件未读取`,
    evidenceStatus: (status: string) => `后台标记轨迹证据状态为 ${status}`,
    truncatedEvents: (sequences: readonly string[]) =>
      `${sequences.length} 个事件超过后台单页上限，正文被后台省略（sequence：${sequences.join("、")}）`,
    noEvents: "没有轨迹事件：可能尚未记录，或已超过保留期",
    unfinished: (status: string) => `运行尚未结束（状态 ${status}），结束后重新导出`,
    attempt: (attemptId: string, reason: string) => `Attempt ${attemptId}：${reason}`,
    noContentAccess: "当前凭据无权读取正文",
    truncatedTimeline: (id: string, limit: number) =>
      `时间线记录 ${id} 的文字只保留末尾 ${limit} 个字符，完整内容以 events 为准`,
    missingInternalEvents: (count: number) =>
      `内部轨迹缺少 ${count} 条事件（序号不连续，写入时丢失或已过期）`,
    noAttempts: "运行还没有 Attempt",
    noFinalReply: "没有取得最终回复",
    unfinishedReply: (stopReason: string) => `最后一段回复未正常结束（stopReason：${stopReason}）`,
    caseNoContentAccess: "当前凭据无权读取这条用例的正文",
    caseNoRun: "这条用例还没有运行记录",
    caseNoAttempts: "这条用例还没有 Attempt",
    caseNoRunTrace: "当前凭据不能读取这条运行的内部轨迹，文件只含评测视图的轨迹",
  },

  // 交付文件下载
  artifactMetadata:
    "后台没有返回可校验的文件大小和摘要，或文件超过 32 MiB。请在后台运行详情核对交付物。",
  artifactInterrupted: "下载中断，请检查网络后重新下载。",
  artifactMismatch: "文件大小或摘要校验失败。请重新下载，仍失败时在后台运行详情核对交付物。",
};

export type Messages = typeof zh;
