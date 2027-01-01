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
import { adminInputExamples } from "./admin-input-examples.js";
import { controlOrigin, invalidResponse, record } from "./client.js";
import { CliError, type FieldError } from "./errors.js";
import {
  type diagnoseEntryRejection,
  entryRejection,
  gatewayRetryDelays,
  isTransientGatewayError,
  type ResilientAdminClient,
} from "./gateway.js";
import { missingGrants } from "./grants.js";
import { messages } from "./i18n/index.js";
import type { Messages } from "./i18n/zh.js";
import { hideEmails, type IdentityShape } from "./identity.js";
import { type GraderContext, gradeEvaluationBatch } from "./local-grader.js";
import { addCases, skillDirectoryFiles } from "./local-inputs.js";
import { draftRunCases, importRunCases } from "./run-cases.js";
import { collectTrace, type TraceSource } from "./trace.js";
import { readValidationArtifact } from "./validation-artifacts.js";

type Operation = Parameters<HooxAdminClient["request"]>[0];
const idempotencyKeyPattern = new RegExp(IDEMPOTENCY_KEY_PATTERN_SOURCE, "u");
type HttpToolOperation = "createHttpToolDraft" | "updateHttpToolDraft" | "publishHttpToolDraft";
type Command = {
  readonly operation: Operation;
  readonly httpOperation?: HttpToolOperation;
  readonly paths?: readonly string[];
  readonly body?: true;
  readonly query?: readonly string[];
  readonly keyed?: true;
  readonly localGrader?: true;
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
  "tool create": {
    operation: "createMcpToolDraft",
    httpOperation: "createHttpToolDraft",
    body: true,
    keyed: true,
    query: [],
  },
  "tool update": {
    operation: "updateMcpToolDraft",
    httpOperation: "updateHttpToolDraft",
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
    httpOperation: "publishHttpToolDraft",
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
  "agent disable": {
    operation: "deactivateAgent",
    paths: ["definitionId"],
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
  "eval run": {
    operation: "launchEvaluationBatches",
    paths: ["suiteId"],
    keyed: true,
    localGrader: true,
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
  if (command.localGrader)
    return `hoox ${name} SUITE (--agent AGENT [--revision REV] [--idempotency-key <key>] | --batch BATCH) [--token-file <file>] [--json] -- COMMAND [ARGS...]`;
  return `hoox ${name}${(command.paths ?? []).map((path) => ` <${path}>`).join("")}${command.body ? inputOption(command) : ""}${command.trace || command.runCases === "draft" ? " -o <file.json>" : ""}${command.download ? " -o <file>" : ""}${command.httpOperation ? " [--http]" : ""}${command.wait ? " [--wait]" : ""}`;
}

export function adminCommandHelp() {
  const { commandDocs } = messages().docs;
  return Object.entries(commands)
    .map(
      ([name, command]) =>
        `  ${signature(name, command)}\n      ${commandDocs[name as CommandName].summary}`,
    )
    .join("\n");
}

function requiredPermission(command: Command) {
  if (command.trace === "case") return adminOperations.getEvaluationBatchCase.permission;
  return adminOperations[command.operation as keyof typeof adminOperations].permission;
}

function example(name: string, command: Command, names: readonly string[]) {
  if (command.trace) return "";
  const text = messages();
  if (command.addCases)
    return `${text.caseFileExample}\n${JSON.stringify(text.docs.evaluationCase)}\n`;
  const input = adminInputExamples()[command.operation];
  if (command.body) return `${text.requestExample}\n${JSON.stringify(input ?? {}, null, 2)}\n`;
  // 不带 --input 的命令只接受 --query；没有可照抄的参数时不给示例。
  const query = input ?? (names.includes("limit") ? { limit: 20 } : undefined);
  if (query === undefined) return "";
  const params = (command.paths ?? []).map((path) => ` <${path}>`).join("");
  const flags = Object.entries(query)
    .map(([field, value]) => ` --query ${field}=${String(value)}`)
    .join("");
  return `${text.queryExample}\nhoox ${name}${params}${flags}\n`;
}

function helpForCommand(name: string, command: Command, httpOperation?: HttpToolOperation) {
  const names = command.query ?? adminQueryFields(command.operation);
  const text = messages();
  if (command.localGrader) {
    const doc = text.docs.commandDocs["eval run"];
    return `${signature(name, command)}\n\n${doc.summary}\n${doc.fields}\n${text.requiredPermission("evaluations:read, evaluations:run")}\n`;
  }
  const query = names.length ? text.queryFields(text.list(names)) : "";
  const params = (command.paths ?? []).map((path) => ` <${path}>`).join("");
  const options = [
    command.httpOperation && (httpOperation ? " --http" : " [--http]"),
    command.body && inputOption(command),
    command.directory && text.directoryOption,
    (command.trace || command.runCases === "draft") && " -o <file.json>",
    command.download && " -o <file>",
    command.keyed && " [--idempotency-key <key>]",
    command.wait && " [--wait]",
    command.identity && " [--show-email]",
    " [--json] [--token-file <file>] [--help]",
  ]
    .filter(Boolean)
    .join("");
  const doc = httpOperation
    ? text.docs.httpToolDocs[httpOperation]
    : text.docs.commandDocs[name as CommandName];
  const notes = [
    doc.summary,
    text.requiredPermission(requiredPermission(command)),
    doc.fields && text.fieldsNote(doc.fields),
    command.httpOperation && !httpOperation && text.docs.httpToolHelp,
    doc.next && text.nextNote(doc.next),
    command.identity && text.emailNote,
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
  throw new CliError("usage", "INVALID_ARGUMENTS", messages().invalidArguments);
}

export function parseAdminCommand(args: readonly string[]) {
  const name = args.slice(0, 2).join(" ");
  const baseCommand = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!baseCommand) {
    const group = args[0];
    if (group && args.includes("--help")) {
      const allCommands = adminCommandHelp();
      const lines = allCommands.split("\n").filter((line) => line.startsWith(`  hoox ${group} `));
      if (lines.length)
        return {
          help: true,
          json: args.includes("--json"),
          usage: `${allCommands
            .split(/\n(?= {2}hoox )/u)
            .filter((entry) => entry.startsWith(`  hoox ${group} `))
            .join("\n")}\n`,
        } as const;
    }
    return undefined;
  }
  const separator = baseCommand.localGrader ? args.indexOf("--", 2) : -1;
  const script = separator < 0 ? [] : args.slice(separator + 1);
  const parsed = (() => {
    try {
      return parseArgs({
        args: args.slice(2, separator < 0 ? undefined : separator),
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
          agent: { type: "string" },
          revision: { type: "string" },
          batch: { type: "string" },
          http: { type: "boolean" },
        },
      });
    } catch {
      return usage();
    }
  })();
  const { values, positionals } = parsed;
  const json = values.json === true;
  const httpOperation = values.http ? baseCommand.httpOperation : undefined;
  if (values.http && !httpOperation) usage();
  const command = httpOperation ? { ...baseCommand, operation: httpOperation } : baseCommand;
  if (values.help)
    return {
      help: true,
      json,
      usage: helpForCommand(name, command, httpOperation),
      operation: String(command.operation),
    } as const;
  const pathKeys = command.paths ?? [];
  const objectId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/u;
  const { agent, revision, batch } = values;
  const [scriptCommand, ...scriptArgs] = script;
  if (positionals.length !== pathKeys.length || positionals.some((value) => !objectId.test(value)))
    usage();
  if (
    command.localGrader &&
    (!scriptCommand ||
      (agent === undefined) === (batch === undefined) ||
      [agent, revision, batch].some((value) => value !== undefined && !objectId.test(value)) ||
      (batch !== undefined &&
        (revision !== undefined || values["idempotency-key"] !== undefined)) ||
      values.query !== undefined)
  )
    usage();
  const grader =
    command.localGrader && scriptCommand
      ? { agent, revision, batch, script: [scriptCommand, ...scriptArgs] as const }
      : undefined;
  if (
    Boolean(values.input) !== Boolean(command.body) ||
    Boolean(values.output) !== writesFile(command) ||
    (values.dir !== undefined && (!command.directory || !values.dir)) ||
    (values.wait && !command.wait) ||
    (!grader && [agent, revision, batch].some((value) => value !== undefined)) ||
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
        throw new CliError("usage", "INVALID_ARGUMENTS", messages().invalidArguments, [
          {
            path: `/${field}`,
            code: "UNKNOWN_FIELD",
            message: unknownFieldMessage(field, command.query, messages().fieldWording),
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
    grader,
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
    key:
      command.keyed && batch === undefined
        ? (values["idempotency-key"] ?? randomUUID())
        : undefined,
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
  graderContext?: GraderContext,
) {
  const run = (invocation: Invocation & { body?: object }) =>
    runAdminOperation(invocation, client, origin, diagnose, read, sleep, showPlannedRuns);
  if (!options.grader || !graderContext) return run(options);
  const suiteId = String(options.path.suiteId);
  return gradeEvaluationBatch(options.grader, suiteId, client, graderContext, {
    start: async (body) => (await run({ ...options, command: table["eval start"], body })).data,
    wait: async (batchId) => {
      const status = await run({
        ...options,
        command: table["eval status"],
        key: undefined,
        wait: true,
        path: { suiteId, batchId },
      });
      return { data: status.data, waitTimedOut: "waitTimedOut" in status && status.waitTimedOut };
    },
  });
}

async function runAdminOperation(
  options: Invocation & { body?: object },
  client: ResilientAdminClient,
  origin: URL,
  diagnose: () => ReturnType<typeof diagnoseEntryRejection>,
  read: (path: string) => Promise<string>,
  sleep: (milliseconds: number) => Promise<void>,
  showPlannedRuns: (total: number) => void,
) {
  let body = options.body;
  let skipped: string[] | undefined;
  if (options.inputFile && !options.command.addCases && !options.command.runCases) {
    const text = await read(options.inputFile);
    try {
      body = record(JSON.parse(text));
    } catch {
      throw new CliError("usage", "INVALID_INPUT_JSON", messages().inputNotJsonObject);
    }
    if (options.directory) {
      if ("files" in body)
        throw new CliError("usage", "INVALID_INPUT_FILE", messages().inputHasFiles);
      const directory = await skillDirectoryFiles(options.directory);
      body = { ...body, files: directory.files };
      if (directory.skipped.length) skipped = directory.skipped;
    }
    const invalid = adminCliInputErrors(
      options.command.operation as Parameters<typeof adminCliInputErrors>[0],
      body,
      messages().fieldWording,
    );
    if (invalid.length)
      throw new CliError(
        "validation",
        "INVALID_CONFIGURATION",
        messages().inputInvalidFields,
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
        options.command.operation === "publishMcpToolDraft" ||
        options.command.operation === "publishHttpToolDraft";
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
      if (options.command.operation === "listExternalTools") {
        for (const drafts of [data.drafts, data.httpDrafts])
          if (Array.isArray(drafts))
            for (const draft of drafts)
              resolveAdminLink(record(draft), "credentialSetupUrl", origin);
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
        if (options.commandName === "playground status")
          data.finalReply = playgroundFinalReply(data);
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
      const rejection = entryRejection(verdict);
      throw new CliError(rejection.kind, rejection.code, rejection.message, [], {
        retryable: verdict === "unknown",
        ...(options.key === undefined ? {} : { idempotencyKey: options.key }),
        nextOperation: rejection.nextOperation,
      });
    }
    if (isTransientGatewayError(error)) {
      const safety = error.replaySafety;
      // addCases 会在原消息后追加已提交条数，保留它。
      const text = messages();
      const advice = options.command.runCases
        ? text.runCasesRetryLater
        : safety === "write"
          ? text.outcomeUnknownWrite
          : safety === "keyed"
            ? text.outcomeUnknownKeyed(gatewayRetryDelays.length, String(options.key))
            : options.resume
              ? text.readFailedResume(options.resume)
              : text.readFailedRetryLater;
      throw new CliError("service", details.code, text.withAdvice(error.message, advice), [], {
        retryable: safety !== "write",
        ...(details.requestId === undefined ? {} : { requestId: details.requestId }),
        ...(options.key === undefined ? {} : { idempotencyKey: options.key }),
        nextOperation:
          safety === "write"
            ? text.next.checkResult
            : safety === "keyed"
              ? text.next.retryWithKey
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
          messages().missingGrants(
            missing,
            options.command.operation === "getUserAppSettings"
              ? messages().docs.userAppStatusGrant
              : "",
          ),
          [],
          {
            retryable: false,
            nextOperation: "hoox login",
            ...(details.requestId === undefined ? {} : { requestId: details.requestId }),
          },
        );
    }
    const text = messages();
    const stale = details.fields?.find(
      (field) => field.path === "/expectedGeneration" && field.code === "STALE_GENERATION",
    );
    if (details.status === 409 && stale) {
      const command = options.command.operation;
      const refresh =
        command === "createAgent"
          ? text.next.newAgentGeneration
          : command === "previewUserAppBinding"
            ? text.next.userAppStatusGeneration
            : command === "saveUserAppFeatures"
              ? text.next.userAppFeaturesGeneration
              : options.path.draftId
                ? text.next.draftGeneration
                : text.next.definitionGeneration(options.path.definitionId);
      throw new CliError(
        "validation",
        details.code,
        text.staleConflict(stale.message, refresh),
        (details.fields ?? []).map((field) =>
          field === stale ? { ...field, message: text.staleGeneration(field.message) } : field,
        ),
        {
          retryable: false,
          nextOperation: refresh,
          ...(details.requestId === undefined ? {} : { requestId: details.requestId }),
          ...(options.key === undefined ? {} : { idempotencyKey: options.key }),
        },
      );
    }
    if (artifacts && details.status === 404) {
      throw new CliError("validation", details.code, text.artifactsNotFound, [], {
        retryable: false,
        ...(details.requestId === undefined ? {} : { requestId: details.requestId }),
      });
    }
    const nextOperation =
      details.code === "AGENT_BOUND_TO_USER_APP"
        ? text.next.confirmSwitch
        : details.code === "TRANSACTION_OUTCOME_UNKNOWN" || details.code === "NETWORK_ERROR"
          ? text.next.checkResultAndKey
          : details.status === 409
            ? text.next.reread
            : details.status === 401
              ? "hoox login"
              : details.status === 403
                ? "hoox auth status"
                : options.command.operation;
    const message =
      details.status === 401
        ? text.unauthorizedManualToken
        : details.status === 403 && options.command.operation === "getUserAppSettings"
          ? text.docs.userAppStatusGrant
          : // HTTP_404 是没有错误信封的响应，多半是接口不存在，不能说成对象找不到。
            details.status === 404 && details.code !== "HTTP_404"
            ? notFoundMessage(options.commandName, options.command)
            : "serverMessage" in error && typeof error.serverMessage === "string"
              ? error.serverMessage
              : error.message;
    throw new CliError(kind, details.code, message, details.fields, {
      retryable: details.retryable,
      ...(details.requestId === undefined ? {} : { requestId: details.requestId }),
      ...(options.key === undefined ? {} : { idempotencyKey: options.key }),
      nextOperation,
    });
  }
}

function playgroundFinalReply(data: Record<string, unknown>): string | null {
  if (data.contentAccess !== true || data.timeline === undefined) return null;
  const records = record(data.timeline).records;
  if (!Array.isArray(records)) return null;
  const lastReply = records.findLast((entry: unknown) => {
    const item = record(entry);
    return (
      item.kind === "assistant" &&
      item.event === "message" &&
      item.detail !== undefined &&
      record(item.detail).stopReason === "stop"
    );
  });
  if (!lastReply) return null;
  const text = record(lastReply.detail).text;
  return typeof text === "string" && text.length > 0 ? text : null;
}

/** 请求内容里可能引用到的对象。 */
const referencedObjects: Partial<Record<Operation, keyof Messages["references"]>> = {
  createAgent: "agentContent",
  saveAgentRevision: "agentContent",
  startPlaygroundRun: "playground",
  updateEvaluationCases: "caseIds",
  draftEvaluationImportCases: "suiteId",
  importEvaluationRunCases: "run",
  previewEvaluationBatch: "evaluationTargets",
  launchEvaluationBatches: "evaluationTargets",
  listRuns: "runFilter",
  listUserAppRuns: "runFilter",
  previewScreening: "screeningScope",
  launchScreening: "screeningScope",
  previewUserAppScreening: "screeningScope",
  launchUserAppScreening: "screeningScope",
};

// 只按命令自身的参数说明要找的类别，不转述服务端信息，避免透露别的空间里是否存在该对象。
function notFoundMessage(name: string, command: Command) {
  const { objects, references, notFound } = messages();
  const names: Readonly<Record<string, string>> = objects;
  const paths = command.paths ?? [];
  const kinds = paths.flatMap((path) => {
    if (path === "batchId")
      return [name.startsWith("eval ") ? objects.evaluationBatch : objects.screeningBatch];
    return names[path] ?? [];
  });
  if (!kinds.length && paths.includes("tenantId")) kinds.push(objects.workspace);
  // 有路径参数时，只有请求内容确实引用别的对象的命令才一并说明。
  const referenced = referencedObjects[command.operation];
  const inBody = command.body
    ? referenced
      ? references[referenced]
      : kinds.length
        ? undefined
        : references.any
    : undefined;
  return notFound(kinds, inBody);
}

function hiddenEmails(options: Invocation, data: unknown) {
  const { identity } = options.command;
  return identity ? hideEmails(identity, data, options.showEmail) : undefined;
}

/** 结果合法但为空时，说明最可能的原因和下一步。 */
function emptyResultHint(operation: Operation, data: Record<string, unknown>, body?: object) {
  if (operation === "declineAgentRevision" && data.outcome === "not_published")
    return { hint: messages().declinedHint };
  const filtered = body !== undefined && "tenantId" in body;
  if (
    operation === "listUserAppRuns" &&
    filtered &&
    Array.isArray(data.items) &&
    !data.items.length
  )
    return { hint: messages().userSpaceHint };
  if (
    operation === "listEvaluationCases" &&
    Array.isArray(data.items) &&
    data.items.some((item) => !("content" in record(item)))
  )
    return {
      hint: messages().caseContentHidden(messages().grants.delegated["user-app-runs:read"]),
    };
  if (operation === "previewEvaluationBatch" && data.estimate === null)
    return { hint: messages().noEstimateHint };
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

/** 让调用方不必查协议就知道结果是怎么判出来的。 */
function screeningHint(operation: Operation, data: Record<string, unknown>) {
  const text = messages();
  const grant = text.grants.delegated["user-app-runs:read"];
  const reusedBatch =
    typeof data.reusedRuns === "number"
      ? text.reusedBatch(data.reusedRuns, String(data.reusedFinishedAt))
      : undefined;
  if (/^preview\w*Screening$/u.test(operation)) {
    const userApp = operation === "previewUserAppScreening";
    const hints: string[] = [];
    const excluded = readExcludedScreeningRuns(data.excludedRuns);
    if (excluded.length > 0) {
      hints.push(text.excludedRuns(excluded.slice(0, 5), excluded.length, userApp));
    } else if (data.matchedRuns === 0) {
      hints.push(userApp ? text.noMatchesUserApp : text.noMatches(grant));
    }
    if (data.credentialConfigured === false) hints.push(text.noDecisionKey);
    return hints.length > 0 ? { hint: hints.join(" ") } : {};
  }
  if (/^launch\w*Screening$/u.test(operation)) {
    if (data.total === 0) {
      const userApp = operation === "launchUserAppScreening";
      return { hint: userApp ? text.emptyBatchUserApp : text.emptyBatch(grant) };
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
  if (methods.rule && !methods.decision) hints.push(text.noDecisionResults);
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
    return reused === true ? [{ runId: String(runId), finishedAt: String(finishedAt) }] : [];
  });
  if (!reused.length) return undefined;
  return messages().reusedResults(reused.slice(0, 5), reused.length);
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
