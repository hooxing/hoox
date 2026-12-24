import { randomUUID } from "node:crypto";
import {
  AGENT_CONFIGURATION_MAX_BYTES,
  AgentConfigurationError,
  parseAgentConfiguration,
} from "@hoox/protocol";
import { openCliLoginPage } from "@hoox/tool-router/cli-browser";
import {
  assertCliOutputAvailable,
  loadCliCredential,
  loadCliOrigin,
  readCliTextFile,
  storeCliCredential,
  storeCliOrigin,
  writeCliBinaryFile,
  writeCliTextFile,
} from "@hoox/tool-router/cli-files";
import { adminCommandHelp, parseAdminCommand, runAdminCommand } from "./admin-commands.js";
import { help, parseArguments, validId } from "./arguments.js";
import { ControlClient, controlOrigin, fieldErrors, invalidResponse, record } from "./client.js";
import { CliError, exitCodes, platformIssueHint } from "./errors.js";
import { diagnoseEntryRejection, ResilientAdminClient } from "./gateway.js";
import { guide, introduction, issueReporting } from "./guide.js";
import { login } from "./login.js";
import { runCaseFileMaxBytes } from "./run-cases.js";
import type { collectTrace } from "./trace.js";

export interface CliDependencies {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetcher?: typeof fetch;
  readonly readFile?: typeof readCliTextFile;
  readonly writeFile?: typeof writeCliTextFile;
  readonly stdout?: (text: string) => void;
  readonly stderr?: (text: string) => void;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly openLoginPage?: typeof openCliLoginPage;
  readonly loadCredential?: typeof loadCliCredential;
  readonly storeCredential?: typeof storeCliCredential;
  readonly loadOrigin?: typeof loadCliOrigin;
  readonly storeOrigin?: typeof storeCliOrigin;
  readonly stdin?: AsyncIterable<Uint8Array>;
}

export async function runCli(
  args: readonly string[],
  dependencies: CliDependencies = {},
): Promise<number> {
  const env = dependencies.env ?? process.env;
  const credentialDirectory = env.HOOX_CREDENTIAL_DIR || undefined;
  const stdout =
    dependencies.stdout ??
    ((text) => {
      process.stdout.write(text);
    });
  const stderr =
    dependencies.stderr ??
    ((text) => {
      process.stderr.write(text);
    });
  const read = dependencies.readFile ?? readCliTextFile;
  const write = dependencies.writeFile ?? writeCliTextFile;
  const secrets = new Set<string>(env.HOOX_TOKEN ? [env.HOOX_TOKEN, env.HOOX_TOKEN.trim()] : []);
  const redact = (text: string): string => {
    let result = text;
    for (const secret of secrets) if (secret) result = result.split(secret).join("[REDACTED]");
    return result;
  };
  let json = args.includes("--json");
  try {
    const admin = parseAdminCommand(args);
    if (admin?.help) {
      stdout(
        admin.json
          ? `${JSON.stringify({ ok: true, help: admin.usage, ...("operation" in admin ? { operation: admin.operation } : {}) })}\n`
          : admin.usage,
      );
      return 0;
    }
    if (admin && !admin.help) {
      json = admin.json;
      const origin = await selectedOrigin();
      const rawToken = await credential(admin.tokenFile, origin);
      const token = verifiedToken(rawToken);
      const outputFailure = () =>
        new CliError("file", "WRITE_FAILED", "请指定可写目录中的新文件名，已有文件不会覆盖。");
      if (admin.output !== undefined)
        await assertCliOutputAvailable(admin.output).catch(() => {
          throw outputFailure();
        });
      const sleep =
        dependencies.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
      const release = admin.resume ? announceInterrupt(admin.resume, stderr) : undefined;
      const result = await runAdminCommand(
        admin,
        new ResilientAdminClient(
          {
            baseUrl: origin.origin,
            token,
            ...(dependencies.fetcher === undefined ? {} : { fetch: dependencies.fetcher }),
          },
          sleep,
          (message) => stderr(`${message}\n`),
        ),
        origin,
        () => diagnoseEntryRejection(origin, token, dependencies.fetcher ?? fetch),
        (path) =>
          readFile(
            path,
            // 草稿文件带有供对照的对话原文，比配置文件大。
            admin.command.runCases ? runCaseFileMaxBytes : AGENT_CONFIGURATION_MAX_BYTES,
            read,
          ),
        sleep,
        (total) => stderr(`计划启动 ${total} 次评测运行。\n`),
      ).finally(release);
      const notice =
        admin.command.privateOutput || admin.command.trace
          ? "输出可能包含终端用户的真实对话内容。正文读取已按后台权限审计。"
          : undefined;
      if (notice) stderr(`${notice}\n`);
      if (admin.output !== undefined && "download" in result && result.download !== undefined) {
        await writeCliBinaryFile(admin.output, result.download.bytes).catch(() => {
          throw outputFailure();
        });
        stdout(
          `${redact(JSON.stringify({ ok: true, output: admin.output, sizeBytes: result.download.sizeBytes }, null, json ? undefined : 2))}\n`,
        );
        return 0;
      }
      if (admin.output !== undefined) {
        const trace = result.data as Awaited<ReturnType<typeof collectTrace>> & { hint?: string };
        await write(admin.output, `${redact(JSON.stringify(trace, null, 2))}\n`).catch(() => {
          throw outputFailure();
        });
        const summary = {
          output: admin.output,
          ...("summary" in result
            ? result.summary
            : {
                complete: trace.complete,
                gaps: trace.gaps,
                ...(trace.hint ? { hint: trace.hint } : {}),
              }),
        };
        stdout(
          `${redact(JSON.stringify({ ok: true, ...summary, notice }, null, json ? undefined : 2))}\n`,
        );
        return 0;
      }
      stdout(
        `${redact(JSON.stringify({ ok: true, ...result, ...(notice ? { notice } : {}) }, null, json ? undefined : 2))}\n`,
      );
      return "waitTimedOut" in result && result.waitTimedOut ? exitCodes.wait_timeout : 0;
    }
    if (args[0] === "guide") {
      const rest = args.slice(1).filter((value) => value !== "--json" && value !== "--help");
      const text = rest.length > 1 ? undefined : guide(rest[0]);
      if (text === undefined)
        throw new CliError("usage", "INVALID_ARGUMENTS", "参数无效，请运行 hoox guide 查看主题");
      stdout(json ? `${JSON.stringify({ ok: true, guide: text })}\n` : text);
      return 0;
    }
    const options = parseArguments(args);
    json = options.json;
    if (options.command === "help") {
      const usage =
        options.usage ??
        `${introduction}\n\n${help}\n管理工作流命令\n${adminCommandHelp}\n使用 --query 字段=值 传递查询参数。支持写入的命令可用 --idempotency-key 指定幂等键。\n\n${issueReporting}\n`;
      stdout(json ? `${JSON.stringify({ ok: true, help: usage })}\n` : usage);
      return 0;
    }
    const emit = (data: object, text: string) =>
      stdout(`${redact(json ? JSON.stringify({ ok: true, ...data }) : text)}\n`);
    const sleep =
      dependencies.sleep ??
      ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
    if (options.command === "use") {
      const origin = controlOrigin(options.target);
      if (!(await savedCredential(origin)))
        throw new CliError("authentication", "INVALID_TOKEN", "请先登录该后台");
      await selectOrigin(origin);
      emit({ origin: origin.origin }, `已选择后台 ${origin.origin}`);
      return 0;
    }
    if (options.command === "login") {
      const origin = await selectedOrigin(options.target);
      const result = await login({
        origin,
        name: options.name,
        browser: options.browser,
        ...(options.fromStdin
          ? { manualToken: await readStdin(dependencies.stdin ?? process.stdin) }
          : {}),
        fetcher: dependencies.fetcher ?? fetch,
        sleep,
        openPage: dependencies.openLoginPage ?? openCliLoginPage,
        save:
          dependencies.storeCredential ??
          ((origin, token) => storeCliCredential(origin, token, credentialDirectory)),
        inform: (message) => (json ? stderr : stdout)(`${message}\n`),
      });
      await selectOrigin(origin);
      emit(
        { origin: origin.origin, ...result },
        result.expiresAt === undefined
          ? `已登录 ${origin.origin}`
          : `已登录 ${origin.origin}，凭据到期时间 ${result.expiresAt}${
              result.autoRenew === true
                ? "。成功使用时自动续期，连续 30 天未使用后需重新运行 hoox login。"
                : "。到期后请重新运行 hoox login。"
            }`,
      );
      return 0;
    }
    let yaml: string | undefined;
    if (options.command !== "pull") {
      yaml = await readFile(options.target, AGENT_CONFIGURATION_MAX_BYTES, read);
      if (/^\s*\{/u.test(yaml)) {
        const request = (() => {
          try {
            return JSON.parse(yaml) as unknown;
          } catch {
            return undefined;
          }
        })();
        if (
          request &&
          typeof request === "object" &&
          "revisionId" in request &&
          "content" in request
        )
          throw new CliError(
            "validation",
            "INVALID_CONFIGURATION",
            "validate 和 push 接收 Agent 配置 YAML。请求 JSON 请用 hoox agent create --input 或 hoox agent save --input。",
          );
      }
      if (options.command === "validate" && !options.remote) {
        parseAgentConfiguration(yaml);
        emit({ valid: true, source: "local" }, "本地结构校验通过（未联网，未校验远程引用）");
        return 0;
      }
    }
    const origin = await selectedOrigin();
    const token = verifiedToken(await credential(options.tokenFile, origin));
    if (yaml !== undefined) parseAgentConfiguration(yaml);
    const client = new ControlClient(
      origin,
      token,
      dependencies.fetcher ?? fetch,
      sleep,
      (message) => stderr(`${message}\n`),
    );
    if (options.command !== "pull") {
      const dryRun = options.command === "validate" || options.dryRun;
      const key = randomUUID();
      const data = record(
        await client.request(options.definition ? `/${options.definition}/import` : "/import", {
          key,
          body: {
            yaml,
            dryRun,
            ...(options.expectedGeneration === undefined
              ? {}
              : { expectedGeneration: options.expectedGeneration }),
          },
        }),
      );
      if (dryRun) {
        if (data.valid === false)
          throw new CliError(
            "validation",
            "INVALID_CONFIGURATION",
            "远程配置校验失败",
            fieldErrors(data.errors),
          );
        if (data.valid !== true) invalidResponse();
        emit({ valid: true, source: "remote" }, "远程校验通过，未创建或发布草稿");
      } else {
        const definition = options.definition === undefined ? record(data.definition) : undefined;
        const revision = definition === undefined ? data : record(data.revision);
        const definitionId = definition?.id ?? revision.definitionId;
        if (!validId(definitionId) || !validId(revision.id) || revision.status !== "draft")
          invalidResponse();
        emit(
          { definitionId, revisionId: revision.id, status: "draft", idempotencyKey: key },
          `Definition: ${definitionId}\nRevision: ${revision.id}\n状态：草稿（未发布）\nIdempotency-Key: ${key}`,
        );
      }
      return 0;
    }
    let revisionId = options.revision;
    if (revisionId === undefined) {
      const history = record(await client.request(`/${options.target}/revisions`));
      const definition = record(history.definition);
      if (!validId(definition.currentRevisionId))
        throw new CliError(
          "validation",
          "NO_PUBLISHED_REVISION",
          "该 Definition 没有当前已发布版本，请用 --revision 显式选择草稿",
        );
      revisionId = definition.currentRevisionId;
    }
    const exported = await client.request(`/${options.target}/revisions/${revisionId}/export`, {
      yaml: true,
    });
    if (typeof exported !== "string") invalidResponse();
    try {
      parseAgentConfiguration(exported);
    } catch (error) {
      if (error instanceof AgentConfigurationError) invalidResponse();
      throw error;
    }
    if (options.output !== undefined) {
      try {
        await write(options.output, exported);
      } catch {
        throw new CliError("file", "WRITE_FAILED", "无法写入输出文件；文件已存在时不会覆盖");
      }
      emit(
        { definitionId: options.target, revisionId, output: options.output },
        "YAML 已写入指定文件",
      );
    } else if (json) {
      emit({ definitionId: options.target, revisionId, yaml: exported }, "");
    } else {
      stdout(exported);
    }
    return 0;
  } catch (error) {
    const failure =
      error instanceof CliError
        ? error
        : error instanceof AgentConfigurationError
          ? new CliError(
              "validation",
              "INVALID_CONFIGURATION",
              "Agent 配置文件校验失败",
              fieldErrors(error.errors),
            )
          : new CliError("service", "INTERNAL_ERROR", "命令执行失败");
    const payload = {
      ok: false,
      error: {
        kind: failure.kind,
        code: failure.code,
        message: redact(failure.message),
        ...(failure.details ?? {}),
        errors: failure.errors.map((item) => ({
          path: redact(item.path),
          code: redact(item.code),
          message: redact(item.message),
        })),
      },
    };
    if (json) stdout(`${JSON.stringify(payload)}\n`);
    else {
      const requestId = failure.details?.requestId;
      stderr(
        `${failure.code}: ${redact(failure.message)}\n${payload.error.errors.map((item) => `${item.path}: ${item.code}: ${item.message}\n`).join("")}${requestId ? `requestId: ${redact(requestId)}\n` : ""}`,
      );
    }
    const issueHint = platformIssueHint(failure);
    if (issueHint) stderr(`${issueHint}\n`);
    return exitCodes[failure.kind];
  }

  function credential(tokenFile: string | undefined, origin: URL) {
    if (tokenFile !== undefined) return readFile(tokenFile, 8192, read);
    return env.HOOX_TOKEN ?? savedCredential(origin);
  }

  function savedCredential(origin: URL) {
    return (
      dependencies.loadCredential?.(origin.origin) ??
      loadCliCredential(origin.origin, credentialDirectory)
    ).catch(() => {
      throw new CliError("file", "CREDENTIAL_READ_FAILED", "无法安全读取本地凭据，请重新登录");
    });
  }

  async function selectedOrigin(target?: string) {
    const value =
      target ??
      env.HOOX_URL ??
      (await (dependencies.loadOrigin?.() ?? loadCliOrigin(credentialDirectory)).catch(() => {
        throw new CliError("file", "ORIGIN_READ_FAILED", "无法安全读取已选择的后台地址");
      }));
    return controlOrigin(value);
  }

  async function selectOrigin(origin: URL) {
    try {
      await (dependencies.storeOrigin?.(origin.origin) ??
        storeCliOrigin(origin.origin, credentialDirectory));
    } catch {
      throw new CliError(
        "file",
        "ORIGIN_WRITE_FAILED",
        "无法保存后台地址，请检查帐号的凭据目录权限",
      );
    }
  }

  function verifiedToken(rawToken: string | undefined) {
    const token = rawToken?.trim();
    if (rawToken) secrets.add(rawToken);
    if (token) secrets.add(token);
    if (!token || token.length > 8192 || !/^[A-Za-z0-9._~+/-]+=*$/.test(token))
      throw new CliError(
        "authentication",
        "INVALID_TOKEN",
        "请运行 hoox login，或通过 HOOX_TOKEN 或 --token-file 提供有效的后台凭据",
      );
    return token;
  }
}

/** --wait 被中断时先给出续查命令，再按原信号退出。中断的只是轮询，后台任务继续执行。 */
function announceInterrupt(resume: string, stderr: (text: string) => void) {
  const signals = ["SIGINT", "SIGTERM"] as const;
  const release = () => {
    for (const signal of signals) process.off(signal, interrupted);
  };
  const interrupted = (signal: NodeJS.Signals) => {
    release();
    stderr(`已中断等待，任务不受影响，仍在后台执行。继续查看：${resume}\n`);
    // 写完提示再重新发出信号，退出状态与未拦截时一致。
    process.stderr.write("", () => process.kill(process.pid, signal));
  };
  for (const signal of signals) process.on(signal, interrupted);
  return release;
}

async function readStdin(input: AsyncIterable<Uint8Array>): Promise<string> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of input) {
    bytes += chunk.byteLength;
    if (bytes > 8192)
      throw new CliError("authentication", "INVALID_TOKEN", "请输入有效的后台访问令牌");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function readFile(
  path: string,
  limit: number,
  read: typeof readCliTextFile,
): Promise<string> {
  try {
    return await read(path, limit);
  } catch {
    throw new CliError(
      "file",
      "READ_FAILED",
      "无法读取文件：请确认文件存在、是 UTF-8 普通文件且未超出大小限制",
    );
  }
}
