import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { IDEMPOTENCY_KEY_PATTERN_SOURCE } from "@hoox/process-runtime";
import {
  adminCliInputErrors,
  adminOperations,
  type EvaluationRedesignRequest,
  unknownFieldMessage,
} from "@hoox/protocol";
import { adminQueryFields, type HooxAdminClient } from "@hoox/sdk/admin";
import { adminInputExamples, evaluationCaseExample } from "./admin-input-examples.js";
import { controlOrigin, invalidResponse, record } from "./client.js";
import { commandDocs, userAppStatusGrant } from "./command-docs.js";
import { CliError, type FieldError } from "./errors.js";
import {
  type diagnoseEntryRejection,
  entryRejection,
  gatewayRetryDelays,
  isTransientGatewayError,
  type ResilientAdminClient,
} from "./gateway.js";
import { delegatedGrantLabels, missingGrants } from "./grants.js";
import { hideEmails, type IdentityShape } from "./identity.js";
import { addCases, skillDirectoryFiles } from "./local-inputs.js";
import { draftRunCases, importRunCases } from "./run-cases.js";
import { collectTrace, type TraceSource } from "./trace.js";
import { readValidationArtifact } from "./validation-artifacts.js";

type Operation = Parameters<HooxAdminClient["request"]>[0];
const idempotencyKeyPattern = new RegExp(IDEMPOTENCY_KEY_PATTERN_SOURCE, "u");
type Command = {
  readonly operation: Operation;
  readonly paths?: readonly string[];
  readonly body?: true;
  readonly query?: readonly string[];
  readonly keyed?: true;
  readonly wait?: true;
  readonly privateOutput?: true;
  /** 组合多次读取，结果写入 -o 指定的文件。 */
  readonly trace?: TraceSource;
  readonly download?: true;
  /** 从 --input 读取用例清单并分批提交。 */
  readonly addCases?: true;
  /** 真实运行与评测用例之间的转换；draft 把含对话正文的草稿写入 -o 指定的文件。 */
  readonly runCases?: "draft" | "import";
  /** 允许用 --dir 提供文件内容。 */
  readonly directory?: true;
  /** 输出含人员身份，默认隐藏邮箱，支持 --show-email。 */
  readonly identity?: IdentityShape;
};

const table = {
  "auth status": { operation: "getAgentAccess" },
  "catalog models": { operation: "listModelProviders" },
  "catalog tools": { operation: "listExternalTools" },
  "catalog workspaces": { identity: "workspace", operation: "listWorkspaces" },
  "tool create": { operation: "createMcpToolDraft", body: true, keyed: true, query: [] },
  "tool update": {
    operation: "updateMcpToolDraft",
    paths: ["draftId"],
    body: true,
    keyed: true,
    query: [],
  },
  "tool probe": {
    operation: "probeMcpToolDraft",
    paths: ["draftId"],
    body: true,
    keyed: true,
    query: [],
  },
  "tool publish": {
    operation: "publishMcpToolDraft",
    paths: ["draftId"],
    body: true,
    keyed: true,
    query: [],
  },
  "model create": { operation: "createCliModelDraft", body: true, keyed: true, query: [] },
  "model probe": {
    operation: "probeModelProvider",
    paths: ["providerKey", "revision"],
    body: true,
    keyed: true,
    query: [],
  },
  "user-app status": { operation: "getUserAppSettings", query: [] },
  "user-app bind": {
    operation: "previewUserAppBinding",
    paths: ["definitionId"],
    body: true,
    query: [],
  },
  "user-app features": { operation: "getUserAppFeatures", query: [] },
  "user-app save-features": { operation: "saveUserAppFeatures", body: true, query: [] },
  "skill list": { operation: "listSkillSubmissions", query: ["cursor", "limit", "latestOnly"] },
  "skill create": {
    operation: "createSkillSubmission",
    body: true,
    keyed: true,
    query: [],
    directory: true,
  },
  "skill publish": {
    operation: "publishSkillSubmission",
    paths: ["submissionId"],
    body: true,
    keyed: true,
    query: [],
  },
  "agent list": { identity: "author", operation: "listAgentDefinitions" },
  "agent create": { identity: "author", operation: "createAgent", body: true, keyed: true },
  "agent revisions": {
    identity: "author",
    operation: "listAgentRevisions",
    paths: ["definitionId"],
  },
  "agent revision": {
    identity: "author",
    operation: "getAgentRevision",
    paths: ["definitionId", "revisionId"],
  },
  "agent save": {
    identity: "author",
    operation: "saveAgentRevision",
    paths: ["definitionId"],
    body: true,
    keyed: true,
  },
  "agent publish": {
    operation: "publishAgentRevision",
    paths: ["definitionId", "revisionId"],
    body: true,
    keyed: true,
  },
  "agent rollback": {
    operation: "publishAgentRevision",
    paths: ["definitionId", "revisionId"],
    body: true,
    keyed: true,
  },
  "agent decline": {
    operation: "declineAgentRevision",
    paths: ["definitionId", "revisionId"],
    body: true,
    keyed: true,
  },
  "agent restore": { operation: "restoreAgent", paths: ["definitionId"], body: true, keyed: true },
  "playground start": { operation: "startPlaygroundRun", body: true, keyed: true },
  "playground status": {
    identity: "run",
    operation: "getRun",
    paths: ["tenantId", "runId"],
    wait: true,
  },
  "eval suites": { operation: "listEvaluationSuites" },
  "eval suite": { operation: "getEvaluationSuite", paths: ["suiteId"] },
  "eval reviewer-models": { operation: "listEvaluationReviewerModels", query: [] },
  "eval create": { operation: "createEvaluationSuite", body: true },
  "eval update": { operation: "updateEvaluationSuite", paths: ["suiteId"], body: true },
  "eval cases": { operation: "listEvaluationCases", paths: ["suiteId"], privateOutput: true },
  "eval add-cases": {
    operation: "updateEvaluationCases",
    paths: ["suiteId"],
    body: true,
    query: [],
    addCases: true,
  },
  "eval draft-cases": {
    operation: "draftEvaluationImportCases",
    body: true,
    query: [],
    privateOutput: true,
    runCases: "draft",
  },
  "eval import-runs": {
    operation: "importEvaluationRunCases",
    paths: ["suiteId"],
    body: true,
    query: [],
    runCases: "import",
  },
  "eval save-cases": { operation: "updateEvaluationCases", paths: ["suiteId"], body: true },
  "eval preview": { operation: "previewEvaluationBatch", paths: ["suiteId"], body: true },
  "eval start": {
    operation: "launchEvaluationBatches",
    paths: ["suiteId"],
    body: true,
    keyed: true,
  },
  "eval status": { operation: "getEvaluationBatch", paths: ["suiteId", "batchId"], wait: true },
  "eval batches": { operation: "listEvaluationBatches", paths: ["suiteId"] },
  "eval results": { operation: "getEvaluationMatrix", paths: ["suiteId"] },
  "eval case": {
    operation: "getEvaluationBatchCase",
    paths: ["suiteId", "batchId", "caseId"],
    privateOutput: true,
  },
  "eval trace": {
    identity: "run",
    operation: "getEvaluationBatchCase",
    paths: ["suiteId", "batchId", "caseId"],
    query: [],
    trace: "case",
  },
  "eval cancel": { operation: "cancelEvaluationBatch", paths: ["suiteId", "batchId"] },
  "runs list": { identity: "run", operation: "listRuns", body: true, privateOutput: true },
  "runs get": {
    identity: "run",
    operation: "getRun",
    paths: ["tenantId", "runId"],
    wait: true,
    privateOutput: true,
  },
  "runs content": {
    identity: "run",
    operation: "getRunContent",
    paths: ["tenantId", "runId"],
    privateOutput: true,
  },
  "runs trajectory": {
    operation: "getRunTrajectory",
    paths: ["tenantId", "runId"],
    privateOutput: true,
  },
  "runs trace": {
    identity: "run",
    operation: "getRunContent",
    paths: ["tenantId", "runId"],
    query: [],
    trace: "run",
  },
  "runs artifacts": { operation: "listRunArtifacts", paths: ["tenantId", "runId"], query: [] },
  "runs download": {
    operation: "downloadRunArtifact",
    paths: ["tenantId", "runId", "artifactId"],
    query: [],
    download: true,
  },
  "user-runs list": {
    identity: "run",
    operation: "listUserAppRuns",
    body: true,
    privateOutput: true,
  },
  "user-runs get": {
    identity: "run",
    operation: "getUserAppRun",
    paths: ["tenantId", "runId"],
    wait: true,
    privateOutput: true,
  },
  "user-runs content": {
    identity: "run",
    operation: "getUserAppRunContent",
    paths: ["tenantId", "runId"],
    privateOutput: true,
  },
  "user-runs trajectory": {
    operation: "getUserAppRunTrajectory",
    paths: ["tenantId", "runId"],
    privateOutput: true,
  },
  "user-runs trace": {
    identity: "run",
    operation: "getUserAppRunContent",
    paths: ["tenantId", "runId"],
    query: [],
    trace: "user-run",
  },
  "user-screening preview": {
    operation: "previewUserAppScreening",
    body: true,
    privateOutput: true,
  },
  "user-screening start": {
    operation: "launchUserAppScreening",
    body: true,
    keyed: true,
    privateOutput: true,
  },
  "user-screening status": {
    operation: "getUserAppScreening",
    paths: ["tenantId", "batchId"],
    wait: true,
    privateOutput: true,
  },
  "user-screening results": {
    identity: "run",
    operation: "listUserAppScreeningResults",
    paths: ["tenantId", "batchId"],
    privateOutput: true,
  },
  "screening preview": { operation: "previewScreening", body: true },
  "screening start": { operation: "launchScreening", body: true, keyed: true },
  "screening status": {
    operation: "getScreeningBatch",
    paths: ["tenantId", "batchId"],
    wait: true,
  },
  "screening results": {
    identity: "run",
    operation: "listScreeningResults",
    paths: ["tenantId", "batchId"],
    privateOutput: true,
  },
  "screening trends": { operation: "getScreeningTrends", paths: ["tenantId"] },
  "screening cancel": { operation: "cancelScreeningBatch", paths: ["tenantId", "batchId"] },
} satisfies Record<string, Command>;

export type CommandName = keyof typeof table;
const commands: Readonly<Record<string, Command>> = table;

function inputOption(command: Command) {
  return command.addCases ? " --input <cases.jsonl|cases.json>" : " --input <file.json>";
}

function writesFile(command: Command) {
  return Boolean(command.trace || command.download || command.runCases === "draft");
}

function signature(name: string, command: Command) {
  return `hoox ${name}${(command.paths ?? []).map((path) => ` <${path}>`).join("")}${command.body ? inputOption(command) : ""}${command.trace || command.runCases === "draft" ? " -o <file.json>" : ""}${command.download ? " -o <file>" : ""}${command.wait ? " [--wait]" : ""}`;
}

export const adminCommandHelp = Object.entries(commands)
  .map(
    ([name, command]) =>
      `  ${signature(name, command)}\n      ${commandDocs[name as CommandName].summary}`,
  )
  .join("\n");

function requiredPermission(command: Command) {
  if (command.trace === "case") return adminOperations.getEvaluationBatchCase.permission;
  return adminOperations[command.operation as keyof typeof adminOperations].permission;
}

function example(name: string, command: Command, names: readonly string[]) {
  if (command.trace) return "";
  if (command.addCases)
    return `用例文件示例（JSONL，每行一条）\n${JSON.stringify(evaluationCaseExample)}\n`;
  const input = adminInputExamples[command.operation];
  if (command.body) return `请求 JSON 示例\n${JSON.stringify(input ?? {}, null, 2)}\n`;
  // 不带 --input 的命令只接受 --query；没有可照抄的参数时不给示例。
  const query = input ?? (names.includes("limit") ? { limit: 20 } : undefined);
  if (query === undefined) return "";
  const params = (command.paths ?? []).map((path) => ` <${path}>`).join("");
  const flags = Object.entries(query)
    .map(([field, value]) => ` --query ${field}=${String(value)}`)
    .join("");
  return `查询示例\nhoox ${name}${params}${flags}\n`;
}

function helpForCommand(name: string, command: Command) {
  const names = command.query ?? adminQueryFields(command.operation);
  const query = names.length ? ` [--query <字段=值>]\n查询字段：${names.join("、")}` : "";
  const params = (command.paths ?? []).map((path) => ` <${path}>`).join("");
  const options = [
    command.body && inputOption(command),
    command.directory && " [--dir <目录>]",
    (command.trace || command.runCases === "draft") && " -o <file.json>",
    command.download && " -o <file>",
    command.keyed && " [--idempotency-key <key>]",
    command.wait && " [--wait]",
    command.identity && " [--show-email]",
    " [--json] [--token-file <file>] [--help]",
  ]
    .filter(Boolean)
    .join("");
  const doc = commandDocs[name as CommandName];
  const notes = [
    doc.summary,
    `所需权限：${requiredPermission(command)}（hoox auth status 查看当前凭据）`,
    doc.fields && `要点：${doc.fields}`,
    doc.next && `下一步：${doc.next}`,
    command.identity &&
      "默认不输出邮箱（包括用邮箱充当的姓名和空间名），需要时加 --show-email。对话正文保持原文。",
  ]
    .filter(Boolean)
    .join("\n");
  return `hoox ${name}${params}${options}${query}\n\n${notes}\n\n${example(name, command, names)}`;
}

/** 续查命令里的路径含空格等字符时加引号，照抄可执行。 */
function shellWord(value: string) {
  if (/^[A-Za-z0-9_./:\\~=@-]+$/u.test(value)) return value;
  return process.platform === "win32" ? `"${value}"` : `'${value.replaceAll("'", "'\\''")}'`;
}

function usage(): never {
  throw new CliError("usage", "INVALID_ARGUMENTS", "参数无效，请运行 hoox --help");
}

export function parseAdminCommand(args: readonly string[]) {
  const name = args.slice(0, 2).join(" ");
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command) {
    const group = args[0];
    if (group && args.includes("--help")) {
      const lines = adminCommandHelp
        .split("\n")
        .filter((line) => line.startsWith(`  hoox ${group} `));
      if (lines.length)
        return {
          help: true,
          json: args.includes("--json"),
          usage: `${adminCommandHelp
            .split(/\n(?= {2}hoox )/u)
            .filter((entry) => entry.startsWith(`  hoox ${group} `))
            .join("\n")}\n`,
        } as const;
    }
    return undefined;
  }
  const parsed = (() => {
    try {
      return parseArgs({
        args: args.slice(2),
        allowPositionals: true,
        strict: true,
        tokens: true,
        options: {
          json: { type: "boolean" },
          help: { type: "boolean" },
          input: { type: "string" },
          query: { type: "string", multiple: true },
          wait: { type: "boolean" },
          "token-file": { type: "string" },
          "idempotency-key": { type: "string" },
          output: { type: "string", short: "o" },
          dir: { type: "string" },
          "show-email": { type: "boolean" },
        },
      });
    } catch {
      return usage();
    }
  })();
  const { values, positionals } = parsed;
  const json = values.json === true;
  if (values.help)
    return {
      help: true,
      json,
      usage: helpForCommand(name, command),
      operation: String(command.operation),
    } as const;
  const pathKeys = command.paths ?? [];
  if (
    positionals.length !== pathKeys.length ||
    positionals.some((value) => !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/u.test(value))
  )
    usage();
  if (
    Boolean(values.input) !== Boolean(command.body) ||
    Boolean(values.output) !== writesFile(command) ||
    (values.dir !== undefined && (!command.directory || !values.dir)) ||
    (values.wait && !command.wait) ||
    (values["show-email"] && !command.identity) ||
    (values["idempotency-key"] !== undefined &&
      (!command.keyed || !idempotencyKeyPattern.test(values["idempotency-key"]))) ||
    values["token-file"] === ""
  )
    usage();
  const query = Object.fromEntries(
    (values.query ?? []).map((entry) => {
      const split = entry.indexOf("=");
      const field = entry.slice(0, split);
      if (split < 1 || !/^[A-Za-z][A-Za-z0-9]*$/u.test(field)) usage();
      if (command.query !== undefined && !command.query.includes(field))
        throw new CliError("usage", "INVALID_ARGUMENTS", "参数无效，请运行 hoox --help", [
          {
            path: `/${field}`,
            code: "UNKNOWN_FIELD",
            message: unknownFieldMessage(field, command.query),
          },
        ]);
      return [field, entry.slice(split + 1)];
    }),
  );
  return {
    help: false,
    json,
    command,
    commandName: name,
    tokenFile: values["token-file"],
    // 轮询中断时给出的续查命令；位置参数已按白名单校验，可直接回显。
    resume:
      values.wait === true
        ? `hoox ${name} ${positionals.join(" ")} --wait${values["token-file"] === undefined ? "" : ` --token-file ${shellWord(values["token-file"])}`}`
        : undefined,
    inputFile: values.input,
    output: values.output,
    directory: values.dir,
    wait: values.wait === true,
    showEmail: values["show-email"] === true,
    path: Object.fromEntries(pathKeys.map((key, index) => [key, positionals[index]])),
    query,
    key: command.keyed ? (values["idempotency-key"] ?? randomUUID()) : undefined,
  } as const;
}

const screeningBatchOperation = /^(launch|get|cancel)\w*Screening(Batch)?$/u;
type Invocation = Extract<ReturnType<typeof parseAdminCommand>, { help: false }>;
const active = new Set(["queued", "running", "waiting", "pending", "launching", "processing"]);

export async function runAdminCommand(
  options: Invocation,
  client: ResilientAdminClient,
  origin: URL,
  diagnose: () => ReturnType<typeof diagnoseEntryRejection>,
  read: (path: string) => Promise<string>,
  sleep: (milliseconds: number) => Promise<void>,
  showPlannedRuns: (total: number) => void,
) {
  let body: object | undefined;
  let skipped: string[] | undefined;
  if (options.inputFile && !options.command.addCases && !options.command.runCases) {
    const text = await read(options.inputFile);
    try {
      body = record(JSON.parse(text));
    } catch {
      throw new CliError("usage", "INVALID_INPUT_JSON", "输入须为 JSON 对象");
    }
    if (options.directory) {
      if ("files" in body)
        throw new CliError("usage", "INVALID_INPUT_FILE", "使用 --dir 时输入 JSON 须省略 files");
      const directory = await skillDirectoryFiles(options.directory);
      body = { ...body, files: directory.files };
      if (directory.skipped.length) skipped = directory.skipped;
    }
    const invalid = adminCliInputErrors(
      options.command.operation as Parameters<typeof adminCliInputErrors>[0],
      body,
    );
    if (invalid.length)
      throw new CliError(
        "validation",
        "INVALID_CONFIGURATION",
        "输入包含不允许或无效的字段",
        invalid,
      );
  }
  const headers = options.key === undefined ? {} : { "idempotency-key": options.key };
  const request = {
    path: options.path,
    query: options.query,
    headers,
    ...(body === undefined ? {} : { body }),
  };
  let envelope: unknown;
  try {
    if (options.command.download) {
      const response = await client.request("downloadRunArtifact", {
        path: {
          tenantId: options.path.tenantId as string,
          runId: options.path.runId as string,
          artifactId: options.path.artifactId as string,
        },
        signal: AbortSignal.timeout(60_000),
      });
      return { download: await readValidationArtifact(response) };
    }
    if (options.command.trace) {
      const trace = await collectTrace(
        client,
        options.command.trace,
        options.path as Record<string, string>,
      );
      const hint = hiddenEmails(options, trace);
      return { data: { ...trace, ...(hint ? { hint } : {}) } };
    }
    if (options.command.addCases)
      return {
        data: await addCases(
          client,
          String(options.path.suiteId),
          await read(String(options.inputFile)),
        ),
      };
    if (options.command.runCases === "draft")
      return draftRunCases(client, await read(String(options.inputFile)));
    if (options.command.runCases === "import")
      return {
        data: await importRunCases(
          client,
          String(options.path.suiteId),
          await read(String(options.inputFile)),
        ),
      };
    if (options.command.operation === "launchEvaluationBatches" && body) {
      const preview = await client.request("previewEvaluationBatch", {
        path: { suiteId: String(options.path.suiteId) },
        body: body as EvaluationRedesignRequest<"previewBatch">["body"],
        signal: AbortSignal.timeout(30_000),
      });
      const total = preview.data.totalRuns;
      if (!Number.isSafeInteger(total) || total < 0) return invalidResponse();
      showPlannedRuns(total);
    }
    const deadline = Date.now() + 10 * 60_000;
    if (options.wait) client.deadline = deadline;
    for (;;) {
      const toolOperation =
        options.command.operation === "probeMcpToolDraft" ||
        options.command.operation === "publishMcpToolDraft";
      envelope = await client.request(options.command.operation, {
        ...request,
        signal: AbortSignal.timeout(toolOperation ? 190_000 : 30_000),
      } as Parameters<HooxAdminClient["request"]>[1]);
      const data = record(record(envelope).data);
      if (options.command.operation === "listAgentRevisions" && Array.isArray(data.items)) {
        const definition = record(data.definition);
        for (const item of data.items) {
          const revision = record(item);
          if (revision.isCurrent === undefined)
            revision.isCurrent =
              definition.status === "published" && revision.id === definition.currentRevisionId;
        }
      }
      resolveAdminLink(data, "credentialSetupUrl", origin);
      if (
        options.command.operation === "previewUserAppBinding" ||
        options.command.operation === "publishAgentRevision"
      )
        resolveAdminLink(data, "confirmationUrl", origin);
      if (options.command.operation === "listExternalTools" && Array.isArray(data.drafts))
        for (const draft of data.drafts)
          resolveAdminLink(record(draft), "credentialSetupUrl", origin);
      // 兼容只返回 batches 的旧后台。
      if (
        options.command.operation === "launchEvaluationBatches" &&
        data.batchIds === undefined &&
        Array.isArray(data.batches)
      ) {
        const batchIds = data.batches.map((batch) =>
          typeof batch === "object" && batch !== null ? batch.batchId : undefined,
        );
        if (batchIds.length > 0 && batchIds.every((id) => typeof id === "string")) {
          data.batchIds = batchIds;
          if (batchIds.length === 1) data.batchId = batchIds[0];
        }
      }
      if (options.command.operation === "getEvaluationBatchCase") attachReviewReasons(data);
      // status、results 的参数名是 batchId，筛查回执只有 id。
      if (screeningBatchOperation.test(options.command.operation) && typeof data.id === "string")
        data.batchId = data.id;
      const status =
        data.status ??
        (typeof data.run === "object" && data.run ? record(data.run).status : undefined);
      const waiting = options.wait && typeof status === "string" && active.has(status);
      if (!waiting || Date.now() >= deadline) {
        const hints: { hint?: string } = {
          ...screeningHint(options.command.operation, data),
          ...emptyResultHint(options.command.operation, data, body),
        };
        const hidden = hiddenEmails(options, data);
        if (hidden) hints.hint = hints.hint ? `${hints.hint} ${hidden}` : hidden;
        return {
          data,
          ...(skipped ? { skippedFiles: skipped } : {}),
          ...hints,
          ...(waiting ? { waitTimedOut: true } : {}),
          ...(options.key === undefined ? {} : { idempotencyKey: options.key }),
        };
      }
      await sleep(2500);
    }
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "HooxError") throw error;
    const details = error as Error & {
      code: string;
      status?: number;
      requestId?: string;
      retryable: boolean;
      fields?: readonly FieldError[];
    };
    // 入口直接拒绝时 SDK 拿不到错误信封，只能得到 HTTP_401。
    if (details.status === 401 && details.code === "HTTP_401") {
      const verdict =
        options.command.operation === "getAgentAccess" ? "credential" : await diagnose();
      const rejection = entryRejection[verdict];
      throw new CliError(rejection.kind, rejection.code, rejection.message, [], {
        retryable: verdict === "unknown",
        ...(options.key === undefined ? {} : { idempotencyKey: options.key }),
        nextOperation: rejection.nextOperation,
      });
    }
    if (isTransientGatewayError(error)) {
      const safety = error.replaySafety;
      // addCases 会在原消息后追加已提交条数，保留它。
      const advice = options.command.runCases
        ? "重试后仍失败。已加入评测集的运行会自动跳过，后台恢复后可以直接重新执行原命令"
        : safety === "write"
          ? "写入结果未知。这个操作没有幂等键，请先核对后台当前状态，不要直接重复执行"
          : safety === "keyed"
            ? `最多重试 ${gatewayRetryDelays.length} 次后仍失败，写入结果可能未知。后台恢复后用 --idempotency-key ${options.key} 重新执行原命令`
            : options.resume
              ? `只读请求重试后仍失败。后台可能持续故障，任务本身不受影响；恢复后继续等待：${options.resume}`
              : "只读请求重试后仍失败。后台可能持续故障，请稍后重新执行原命令";
      throw new CliError("service", details.code, `${error.message}。${advice}`, [], {
        retryable: safety !== "write",
        ...(details.requestId === undefined ? {} : { requestId: details.requestId }),
        ...(options.key === undefined ? {} : { idempotencyKey: options.key }),
        nextOperation:
          safety === "write"
            ? "核对操作结果"
            : safety === "keyed"
              ? "用原幂等键重新执行原命令"
              : (options.resume ?? options.command.operation),
      });
    }
    const kind =
      details.status === 401 || details.status === 403
        ? "authentication"
        : details.status && details.status >= 400 && details.status < 500
          ? "validation"
          : "service";
    const artifacts =
      options.command.operation === "listRunArtifacts" || options.command.download === true;
    if (details.status === 403) {
      const missing = await missingGrants(
        client,
        options.command.operation as Parameters<typeof missingGrants>[1],
      );
      if (missing.length)
        throw new CliError(
          "authentication",
          details.code,
          `当前登录缺少授权${missing.map((label) => `「${label}」`).join("和")}。${options.command.operation === "getUserAppSettings" ? userAppStatusGrant : ""}请重新运行 hoox login，在授权页勾选后再试。`,
          [],
          {
            retryable: false,
            nextOperation: "hoox login",
            ...(details.requestId === undefined ? {} : { requestId: details.requestId }),
          },
        );
    }
    const stale = details.fields?.find(
      (field) => field.path === "/expectedGeneration" && field.code === "STALE_GENERATION",
    );
    if (details.status === 409 && stale) {
      const command = options.command.operation;
      const refresh =
        command === "createAgent"
          ? "新建 Agent 时填 0"
          : command === "previewUserAppBinding"
            ? "用 hoox user-app status 查看 generation"
            : command === "saveUserAppFeatures"
              ? "用 hoox user-app features 查看 generation"
              : options.path.draftId
                ? "用 hoox catalog tools 查看该草稿的 generation"
                : `用 hoox agent revisions ${options.path.definitionId} 查看 definition.generation`;
      throw new CliError(
        "validation",
        details.code,
        `${stale.message}。${refresh}。`,
        details.fields,
        {
          retryable: false,
          nextOperation: refresh,
          ...(details.requestId === undefined ? {} : { requestId: details.requestId }),
          ...(options.key === undefined ? {} : { idempotencyKey: options.key }),
        },
      );
    }
    if (artifacts && details.status === 404) {
      throw new CliError(
        "validation",
        details.code,
        "找不到交付物。请确认 Run 属于本人个人空间的试跑或评测，并在后台运行详情核对 Run 和文件 ID。",
        [],
        {
          retryable: false,
          ...(details.requestId === undefined ? {} : { requestId: details.requestId }),
        },
      );
    }
    const nextOperation =
      details.code === "AGENT_BOUND_TO_USER_APP"
        ? "在后台确认用户端入口的版本切换"
        : details.code === "TRANSACTION_OUTCOME_UNKNOWN" || details.code === "NETWORK_ERROR"
          ? "核对操作结果和原幂等键"
          : details.status === 409
            ? "重新读取当前对象及版本"
            : details.status === 401
              ? "hoox login"
              : details.status === 403
                ? "hoox auth status"
                : options.command.operation;
    const message =
      details.status === 401
        ? "后台凭据无效、已过期或已撤销。请重新运行 hoox login，如果使用手动令牌，请提供新令牌。"
        : details.status === 403 && options.command.operation === "getUserAppSettings"
          ? userAppStatusGrant
          : // HTTP_404 是没有错误信封的响应，多半是接口不存在，不能说成对象找不到。
            details.status === 404 && details.code !== "HTTP_404"
            ? notFoundMessage(options.commandName, options.command)
            : error.message;
    throw new CliError(kind, details.code, message, details.fields, {
      retryable: details.retryable,
      ...(details.requestId === undefined ? {} : { requestId: details.requestId }),
      ...(options.key === undefined ? {} : { idempotencyKey: options.key }),
      nextOperation,
    });
  }
}

const objectNames: Readonly<Record<string, string>> = {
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
};

/** 请求内容里可能引用到的对象。 */
const referencedObjects: Partial<Record<Operation, string>> = {
  createAgent: "模型、工具或 Skill",
  saveAgentRevision: "模型、工具或 Skill",
  startPlaygroundRun: "Agent 或版本",
  updateEvaluationCases: "用例（caseId）",
  draftEvaluationImportCases: "评测集（suiteId）",
  importEvaluationRunCases: "运行",
  previewEvaluationBatch: "Agent、版本或用例（targets、caseIds）",
  launchEvaluationBatches: "Agent、版本或用例（targets、caseIds）",
  listRuns: "空间或 Agent",
  listUserAppRuns: "空间或 Agent",
  previewScreening: "空间或运行（tenantId、runIds）",
  launchScreening: "空间或运行（tenantId、runIds）",
  previewUserAppScreening: "空间或运行（tenantId、runIds）",
  launchUserAppScreening: "空间或运行（tenantId、runIds）",
};

// 只按命令自身的参数说明要找的类别，不转述服务端信息，避免透露别的空间里是否存在该对象。
function notFoundMessage(name: string, command: Command) {
  const paths = command.paths ?? [];
  const kinds = paths.flatMap((path) => {
    if (path === "batchId") return [name.startsWith("eval ") ? "评测批次" : "筛查批次"];
    return objectNames[path] ?? [];
  });
  if (!kinds.length && paths.includes("tenantId")) kinds.push("空间");
  const target = kinds.length
    ? `指定的${kinds.length > 1 ? `${kinds.slice(0, -1).join("、")}或${kinds.at(-1)}` : kinds[0]}`
    : "";
  // 有路径参数时，只有请求内容确实引用别的对象的命令才一并说明。
  const inBody = command.body
    ? (referencedObjects[command.operation] ?? (target ? undefined : "对象"))
    : undefined;
  const referenced = inBody ? `请求内容里引用的${inBody}` : "";
  const subject = [target, referenced].filter(Boolean).join("，或") || "所请求的对象";
  // 中英文之间留空格。
  const spaced = subject.replace(
    /(?<=[\u4e00-\u9fff])(?=Agent|Skill)|(?<=Agent|Skill)(?=[\u4e00-\u9fff])/gu,
    " ",
  );
  return `找不到${spaced}。请核对 ID；当前身份看不到的对象也按找不到处理。`;
}

function hiddenEmails(options: Invocation, data: unknown) {
  const { identity } = options.command;
  return identity ? hideEmails(identity, data, options.showEmail) : undefined;
}

const userSpaceHint =
  "终端用户的运行在各自的个人空间里，开发者自己的空间通常查不到。去掉 tenantId 执行 hoox user-runs list，再用回执里的 tenantId 和 runId。";

/** 结果合法但为空时，说明最可能的原因和下一步。 */
function emptyResultHint(operation: Operation, data: Record<string, unknown>, body?: object) {
  if (operation === "declineAgentRevision" && data.outcome === "not_published")
    return {
      hint: "已记录不发布的决定。用 hoox agent revisions 查看该草稿的 publicationDecision。",
    };
  const filtered = body !== undefined && "tenantId" in body;
  if (
    operation === "listUserAppRuns" &&
    filtered &&
    Array.isArray(data.items) &&
    !data.items.length
  )
    return { hint: userSpaceHint };
  if (operation === "listEvaluationCases" && data.contentAccess === false)
    return {
      hint: `这一页含有来自终端用户真实对话的用例，当前凭据不能读取正文。需要授权「${delegatedGrantLabels["user-app-runs:read"]}」，且运行属于所管理 Agent 的用户端；其他用例可用 --query limit=1 逐条翻页读取。`,
    };
  if (operation === "previewEvaluationBatch" && data.estimate === null)
    return {
      hint: "estimate 为空表示没有可推算的历史数据：每个目标版本都要在当前用例集版本上有一次跑完全部用例的批次，且 repeats 为 1、不带 caseIds。",
    };
  return {};
}

type ExcludedScreeningRun = {
  readonly runId: string;
  readonly origin: "playground" | "evaluation";
};

function readExcludedScreeningRuns(value: unknown): readonly ExcludedScreeningRun[] {
  if (!Array.isArray(value)) return [];
  const result: ExcludedScreeningRun[] = [];
  for (const item of value) {
    const entry = record(item);
    if (
      typeof entry.runId === "string" &&
      (entry.origin === "playground" || entry.origin === "evaluation")
    ) {
      result.push({ runId: entry.runId, origin: entry.origin });
    }
  }
  return result;
}

function formatExcludedRunsHint(excluded: readonly ExcludedScreeningRun[], userApp: boolean) {
  const listed = excluded
    .slice(0, 5)
    .map((item) => `${item.runId}（${item.origin === "playground" ? "试跑" : "评测"}）`)
    .join("、");
  const suffix =
    excluded.length > 5 ? ` 等 ${excluded.length} 条（完整清单见 data.excludedRuns）` : "";
  const next = userApp
    ? "请用 hoox user-runs list 查出可筛查的真实运行后再试。"
    : "请移除这些运行，或用 hoox runs list / hoox user-runs list 查出可筛查的真实运行后再试。";
  return `以下指定运行因来源不支持已被排除（筛查只统计已结束的真实对话 normal 和 api，试跑和评测不计入）：${listed}${suffix}。${next}`;
}

/** 让调用方不必查协议就知道结果是怎么判出来的。 */
function screeningHint(operation: Operation, data: Record<string, unknown>) {
  const reusedBatch =
    typeof data.reusedRuns === "number"
      ? `本批 ${data.reusedRuns} 条复用已有结果，没有重新判定（其中最近一次判定于 ${String(data.reusedFinishedAt)}，逐条时间见 results 的 items[].snapshot）。需要重新判定时，用 runIds 加 "refresh": true 发起筛查。`
      : undefined;
  if (/^preview\w*Screening$/u.test(operation)) {
    const userApp = operation === "previewUserAppScreening";
    const hints: string[] = [];
    const excluded = readExcludedScreeningRuns(data.excludedRuns);
    if (excluded.length > 0) {
      hints.push(formatExcludedRunsHint(excluded, userApp));
    } else if (data.matchedRuns === 0) {
      hints.push(
        userApp
          ? "当前条件下匹配数为 0：筛查只统计所选空间内用户的真实对话（normal 和 api 的已结束运行），试跑和评测不计入。tenantId 应取自 hoox user-runs list（不带 tenantId 查询）回执里的运行，而不是开发者自己的空间；也可放宽时间范围或调整 Agent 筛选。"
          : `当前条件下匹配数为 0。请放宽时间范围或调整 Agent 筛选。筛查终端用户真实对话请用 hoox user-screening preview，需要单独授权「${delegatedGrantLabels["user-app-runs:read"]}」。`,
      );
    }
    if (data.credentialConfigured === false) {
      hints.push(
        "没有可用的共用 Decision API 密钥，本次只能做规则筛查。请开发者在后台“评测 → 运行筛查 → 筛查配置”填写一次，所有空间共用。",
      );
    }
    return hints.length > 0 ? { hint: hints.join(" ") } : {};
  }
  if (/^launch\w*Screening$/u.test(operation)) {
    if (data.total === 0) {
      const userApp = operation === "launchUserAppScreening";
      return {
        hint: userApp
          ? "本次批次匹配数为 0：筛查只统计所选空间内用户的真实对话（normal 和 api 的已结束运行），试跑和评测不计入。tenantId 应取自 hoox user-runs list（不带 tenantId 查询）回执里的运行，而不是开发者自己的空间；也可放宽时间范围或调整 Agent 筛选。"
          : `本次批次匹配数为 0。请放宽时间范围或调整 Agent 筛选。筛查终端用户真实对话请用 hoox user-screening start，需要单独授权「${delegatedGrantLabels["user-app-runs:read"]}」。`,
      };
    }
    return reusedBatch ? { hint: reusedBatch } : {};
  }
  if (/^get\w*Screening(Batch)?$/u.test(operation)) return reusedBatch ? { hint: reusedBatch } : {};
  if (!/^list\w*ScreeningResults$/u.test(operation) || !Array.isArray(data.items)) return {};
  const methods = { decision: 0, rule: 0, manual: 0 };
  for (const item of data.items) {
    const source = record(record(item).screening).source;
    if (source === "decision" || source === "rule" || source === "manual") methods[source] += 1;
  }
  const hints: string[] = [];
  if (methods.rule && !methods.decision)
    hints.push(
      "本页没有 Decision API 判定。若没有可用的共用密钥，请开发者在后台“评测 → 运行筛查 → 筛查配置”填写。",
    );
  const reused = reusedResultsHint(data.items);
  if (reused) hints.push(reused);
  return { methods, ...(hints.length ? { hint: hints.join(" ") } : {}) };
}

// 评审理由随正文返回在 content.explanations；同时写到对应断言上，读分数时能直接看到。
function attachReviewReasons(data: Record<string, unknown>) {
  const { assertions, content } = data;
  if (!Array.isArray(assertions) || typeof content !== "object" || content === null) return;
  const { explanations } = record(content);
  if (!Array.isArray(explanations)) return;
  for (const explanation of explanations) {
    const { assertionIndex, reason } = record(explanation);
    const target = assertions.find((item) => record(item).assertionIndex === assertionIndex);
    if (target !== undefined) record(target).reason = reason;
  }
}

function reusedResultsHint(items: readonly unknown[]): string | undefined {
  const reused = items.flatMap((item) => {
    const { runId, snapshot } = record(item);
    if (typeof snapshot !== "object" || snapshot === null) return [];
    const { reused, finishedAt } = record(snapshot);
    return reused === true ? [`${String(runId)}（判定于 ${String(finishedAt)}）`] : [];
  });
  if (!reused.length) return undefined;
  const more = reused.length > 5 ? ` 等（逐条见 items[].snapshot）` : "";
  return `本页 ${reused.length} 条复用已有结果，没有重新判定：${reused.slice(0, 5).join("、")}${more}。需要重新判定时，用 runIds 加 "refresh": true 发起筛查。`;
}

function resolveAdminLink(data: Record<string, unknown>, key: string, origin: URL) {
  const value = data[key];
  if (value === undefined) return;
  try {
    if (typeof value !== "string" || value.length > 2_048) return invalidResponse();
    const url = new URL(value, origin);
    controlOrigin(url.origin);
    if (url.username || url.password || url.hash) return invalidResponse();
    data[key] = url.href;
  } catch {
    return invalidResponse();
  }
}
