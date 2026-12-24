const raw = "https://raw.githubusercontent.com/hooxing/hoox/main";

export const introduction = `hoox 是开源的云端 Agent 平台：写好提示词、接上工具和 Skill，就能得到一个可以发布使用的 Agent。
本命令行让开发者和编码 Agent 完成后台工作：新建 Agent → 试跑看 trace → 建评测集 → 按结果改进 → 发布 → 筛查真实记录再修正。
第一次使用先读 hoox guide。`;

export const issueReporting = `## 发现平台问题时
1. 先判断是平台问题，还是 Agent 配置或用法问题。参数错误、权限不足、网络不通和模型回答不理想通常属于后者。
2. 查重：gh issue list --repo hooxing/hoox --search "<关键词>"
3. 提交：gh issue create --repo hooxing/hoox
   写清 CLI 版本（hoox --version）、命令、错误码、requestId、复现步骤、预期与实际。只提 issue，不提 PR。
4. 仓库是公开的：不写密钥、令牌、客户对话原文、客户信息、内部地址和完整 trace。
5. 安全漏洞不要发 issue，走 https://github.com/hooxing/hoox/security/advisories/new
hoox 不会代你调用 gh，也不会自动上传任何内容。`;

export const guideTopics: Readonly<Record<string, { title: string; body: string }>> = {
  create: {
    title: "从想法到第一版 Agent",
    body: `## 从想法到第一版 Agent
1. hoox login <后台 API 地址>，由开发者在浏览器确认；hoox auth status 查看权限。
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
${JSON.stringify(evaluationCaseExample)}
${assertionFields}
3. hoox eval preview <suiteId> --input launch.json → hoox eval start <suiteId> --input launch.json
   preview 的 estimate 要有同版本用例集上的完整历史批次才给出，首次运行为 null。
4. 对回执的每个 batchId 执行 hoox eval status <suiteId> <batchId> --wait；completed 可包含已结算的 unknown。
   用 hoox eval results <suiteId> --query batchIds=<逗号分隔的批次ID> 比较同一批次集合。
5. 失败的题：hoox eval trace <suiteId> <batchId> <caseId> -o case.json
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
   需要回退时用 hoox agent rollback。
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
   补完评分标准后 hoox eval import-runs <suiteId> --input cases.json。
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

export function guide(topic: string | undefined): string | undefined {
  if (topic === undefined)
    return `${introduction}

用 hoox guide <主题> 阅读某一步，hoox guide all 阅读全部：
${Object.entries(guideTopics)
  .map(([name, { title }]) => `  ${name.padEnd(10)} ${title}`)
  .join("\n")}

每条命令的参数、权限和示例用 --help 查看。

${links}
`;
  if (topic === "all")
    return `${Object.values(guideTopics)
      .map(({ body }) => body)
      .join("\n\n")}\n\n${links}\n`;
  return Object.hasOwn(guideTopics, topic) ? `${guideTopics[topic]?.body}\n` : undefined;
}

import { evaluationCaseExample } from "./admin-input-examples.js";
import { assertionFields } from "./command-docs.js";
