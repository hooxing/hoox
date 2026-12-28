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
  removeCliCredential,
  storeCliCredential,
  storeCliOrigin,
  writeCliBinaryFile,
  writeCliTextFile,
} from "@hoox/tool-router/cli-files";
import { adminCommandHelp, parseAdminCommand, runAdminCommand } from "./admin-commands.js";
import { parseArguments, validId } from "./arguments.js";
import {
  ControlClient,
  controlOrigin,
  fieldErrors,
  invalidResponse,
  otherFieldsPath,
  record,
} from "./client.js";
import { CliError, exitCodes, platformIssueHint } from "./errors.js";
import { diagnoseEntryRejection, ResilientAdminClient } from "./gateway.js";
import { guide } from "./guide.js";
import { messages, resolveLocale, withLocale } from "./i18n/index.js";
import { login } from "./login.js";
import { logout } from "./logout.js";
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
  readonly removeCredential?: typeof removeCliCredential;
  readonly loadOrigin?: typeof loadCliOrigin;
  readonly storeOrigin?: typeof storeCliOrigin;
  readonly stdin?: AsyncIterable<Uint8Array>;
}

export function runCli(
  args: readonly string[],
  dependencies: CliDependencies = {},
): Promise<number> {
  const env = dependencies.env ?? process.env;
  return withLocale(resolveLocale(env), () => execute(args, dependencies, env));
}

async function execute(
  args: readonly string[],
  dependencies: CliDependencies,
  env: NonNullable<CliDependencies["env"]>,
): Promise<number> {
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
  const separator = args[0] === "eval" && args[1] === "run" ? args.indexOf("--", 2) : -1;
  let json = args.slice(0, separator < 0 ? undefined : separator).includes("--json");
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
        new CliError("file", "WRITE_FAILED", messages().outputUnavailable);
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
        (total) => stderr(`${messages().plannedRuns(total)}\n`),
        { env, redact, notify: (text) => stderr(`${redact(text)}\n`) },
      ).finally(release);
      const notice =
        admin.command.privateOutput || admin.command.trace
          ? messages().privateOutputNotice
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
      const graderFailed = "graderFailed" in result && result.graderFailed;
      const body = "graderFailed" in result ? { data: result.data } : result;
      stdout(
        `${redact(JSON.stringify({ ok: !graderFailed, ...body, ...(notice ? { notice } : {}) }, null, json ? undefined : 2))}\n`,
      );
      if ("waitTimedOut" in result && result.waitTimedOut) return exitCodes.wait_timeout;
      return graderFailed ? exitCodes.grader_failed : 0;
    }
    if (args[0] === "guide") {
      const rest = args.slice(1).filter((value) => value !== "--json" && value !== "--help");
      const text = rest.length > 1 ? undefined : guide(rest[0]);
      if (text === undefined)
        throw new CliError("usage", "INVALID_ARGUMENTS", messages().invalidGuideArguments);
      stdout(json ? `${JSON.stringify({ ok: true, guide: text })}\n` : text);
      return 0;
    }
    const options = parseArguments(args);
    json = options.json;
    if (options.command === "help") {
      const { docs, workflowHeading, queryUsage } = messages();
      const usage =
        options.usage ??
        `${docs.introduction}\n\n${docs.help}\n${workflowHeading}\n${adminCommandHelp()}\n${queryUsage}\n\n${docs.issueReporting}\n`;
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
        throw new CliError("authentication", "INVALID_TOKEN", messages().loginFirst);
      await selectOrigin(origin);
      emit({ origin: origin.origin }, messages().originSelected(origin.origin));
      return 0;
    }
    if (options.command === "logout") {
      const origin = await selectedOrigin(options.target);
      // --token-file 与 HOOX_TOKEN 的令牌不是 login 保存的，不读取也不撤销。
      const external = [
        ...(options.tokenFile === undefined ? [] : ["--token-file"]),
        ...(env.HOOX_TOKEN ? ["HOOX_TOKEN"] : []),
      ];
      const notice = external.length ? messages().externalTokenKept(external) : undefined;
      const status = await logout({
        origin,
        fetcher: dependencies.fetcher ?? fetch,
        sleep,
        load: async () => {
          const token = await savedCredential(origin);
          if (token) secrets.add(token.trim());
          return token;
        },
        remove: () =>
          dependencies.removeCredential?.(origin.origin) ??
          removeCliCredential(origin.origin, credentialDirectory),
        inform: (message) => stderr(`${message}\n`),
      }).catch((error) => {
        if (notice) stderr(`${notice}\n`);
        throw error;
      });
      const message =
        status === "not_logged_in"
          ? messages().notLoggedIn(origin.origin)
          : messages().loggedOut(origin.origin, status === "revoked");
      emit(
        { origin: origin.origin, status, ...(notice ? { notice } : {}) },
        notice ? `${message}\n${notice}` : message,
      );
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
          ? messages().loggedIn(origin.origin)
          : messages().loggedInUntil(origin.origin, result.expiresAt, result.autoRenew === true),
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
          throw new CliError("validation", "INVALID_CONFIGURATION", messages().requestJsonNotYaml);
      }
      if (options.command === "validate" && !options.remote) {
        parseAgentConfiguration(yaml);
        emit({ valid: true, source: "local" }, messages().localValid);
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
            messages().remoteInvalid,
            fieldErrors(data.errors),
          );
        if (data.valid !== true) invalidResponse();
        emit({ valid: true, source: "remote" }, messages().remoteValid);
      } else {
        const definition = options.definition === undefined ? record(data.definition) : undefined;
        const revision = definition === undefined ? data : record(data.revision);
        const definitionId = definition?.id ?? revision.definitionId;
        if (!validId(definitionId) || !validId(revision.id) || revision.status !== "draft")
          invalidResponse();
        emit(
          { definitionId, revisionId: revision.id, status: "draft", idempotencyKey: key },
          `Definition: ${definitionId}\nRevision: ${revision.id}\n${messages().draftStatus}\nIdempotency-Key: ${key}`,
        );
      }
      return 0;
    }
    let revisionId = options.revision;
    if (revisionId === undefined) {
      const history = record(await client.request(`/${options.target}/revisions`));
      const definition = record(history.definition);
      if (!validId(definition.currentRevisionId))
        throw new CliError("validation", "NO_PUBLISHED_REVISION", messages().noPublishedRevision);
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
        throw new CliError("file", "WRITE_FAILED", messages().outputWriteFailed);
      }
      emit(
        { definitionId: options.target, revisionId, output: options.output },
        messages().yamlWritten,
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
              messages().configurationInvalid,
              fieldErrors(error.errors),
            )
          : new CliError("service", "INTERNAL_ERROR", messages().commandFailed);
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
        `${failure.code}: ${redact(failure.message)}\n${payload.error.errors.map((item) => `${displayPath(item.path)}: ${item.code}: ${item.message}\n`).join("")}${requestId ? `requestId: ${redact(requestId)}\n` : ""}`,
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
      throw new CliError("file", "CREDENTIAL_READ_FAILED", messages().credentialReadFailed);
    });
  }

  async function selectedOrigin(target?: string) {
    const value =
      target ??
      env.HOOX_URL ??
      (await (dependencies.loadOrigin?.() ?? loadCliOrigin(credentialDirectory)).catch(() => {
        throw new CliError("file", "ORIGIN_READ_FAILED", messages().originReadFailed);
      }));
    return controlOrigin(value);
  }

  async function selectOrigin(origin: URL) {
    try {
      await (dependencies.storeOrigin?.(origin.origin) ??
        storeCliOrigin(origin.origin, credentialDirectory));
    } catch {
      throw new CliError("file", "ORIGIN_WRITE_FAILED", messages().originWriteFailed);
    }
  }

  function verifiedToken(rawToken: string | undefined) {
    const token = rawToken?.trim();
    if (rawToken) secrets.add(rawToken);
    if (token) secrets.add(token);
    if (!token || token.length > 8192 || !/^[A-Za-z0-9._~+/-]+=*$/.test(token))
      throw new CliError("authentication", "INVALID_TOKEN", messages().missingToken);
    return token;
  }
}

/** --wait 被中断时先给出续查命令，再按原信号退出。中断的只是轮询，后台任务继续执行。 */
function announceInterrupt(resume: string, stderr: (text: string) => void) {
  // 信号回调不在本次调用的语言上下文里，提示语提前生成。
  const notice = messages().interrupted(resume);
  const signals = ["SIGINT", "SIGTERM"] as const;
  const release = () => {
    for (const signal of signals) process.off(signal, interrupted);
  };
  const interrupted = (signal: NodeJS.Signals) => {
    release();
    stderr(`${notice}\n`);
    // 写完提示再重新发出信号，退出状态与未拦截时一致。
    process.stderr.write("", () => process.kill(process.pid, signal));
  };
  for (const signal of signals) process.on(signal, interrupted);
  return release;
}

/** 客户端补的占位路径只在文本输出里换成当前语言。 */
function displayPath(path: string) {
  return path === otherFieldsPath ? messages().configurationPath : path;
}

async function readStdin(input: AsyncIterable<Uint8Array>): Promise<string> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of input) {
    bytes += chunk.byteLength;
    if (bytes > 8192)
      throw new CliError("authentication", "INVALID_TOKEN", messages().enterValidToken);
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
    throw new CliError("file", "READ_FAILED", messages().readFailed);
  }
}
