import { parseArgs } from "node:util";
import { builtinDocs } from "./command-docs.js";
import { CliError } from "./errors.js";

export const help = `用法：
  hoox --version
  hoox guide [主题]          按任务阅读使用说明与文档链接
  hoox login [<后台 API 地址>] [--name <设备名>] [--no-browser]
  hoox login [<后台 API 地址>] --token-stdin
      登录后台，浏览器里确认授权范围
  hoox use <后台 API 地址>
      在已登录的后台之间切换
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
退出码：0 成功，1 参数错误，2 校验失败（含目标不存在、版本冲突），3 认证/授权失败，4 网络/服务错误，5 文件错误，6 等待超时，
130 等待时按 Ctrl+C，143 等待时收到终止信号（SIGTERM）。
130、143 指带 --wait 的命令在 macOS、Linux 上被中断：只停止等待，任务不受影响、仍在后台执行，
可用标准错误提示里的命令接着看。其他命令被中断时同样按信号退出，但没有续查提示。
`;

const common = ["json", "token-file", "help"];
const allowed: Record<string, readonly string[]> = {
  login: ["json", "help", "name", "no-browser", "token-stdin"],
  use: ["json", "help"],
  validate: [...common, "remote", "definition", "expected-generation"],
  push: [...common, "definition", "expected-generation", "dry-run"],
  pull: [...common, "revision", "output"],
};
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/;

export function validId(value: unknown): value is string {
  return typeof value === "string" && idPattern.test(value);
}

function usage(): never {
  throw new CliError("usage", "INVALID_ARGUMENTS", "参数无效，请运行 hoox --help");
}

function unsupportedPushOption(): never {
  throw new CliError(
    "usage",
    "UNSUPPORTED_OPTION",
    "hoox push 不支持此参数。请运行 hoox push --help 查看可用参数。",
  );
}

export function parseArguments(args: readonly string[]) {
  const parsed = (() => {
    try {
      return parseArgs({
        args: [...args],
        allowPositionals: true,
        strict: true,
        tokens: true,
        options: {
          json: { type: "boolean" },
          help: { type: "boolean" },
          remote: { type: "boolean" },
          "dry-run": { type: "boolean" },
          definition: { type: "string" },
          "expected-generation": { type: "string" },
          revision: { type: "string" },
          output: { type: "string", short: "o" },
          "token-file": { type: "string" },
          name: { type: "string" },
          "no-browser": { type: "boolean" },
          "token-stdin": { type: "boolean" },
          "idempotency-key": { type: "string" },
        },
      });
    } catch (error) {
      if (
        args[0] === "push" &&
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION"
      )
        unsupportedPushOption();
      return usage();
    }
  })();
  const { values, positionals, tokens } = parsed;
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name)) usage();
    seen.add(token.name);
  }
  if (values.help) {
    const topic = positionals[0];
    const lines = help.split("\n").filter((line) => line.startsWith(`  hoox ${topic} `));
    const flags = topic && allowed[topic];
    const agent = { definitionId: "agent_example", revisionId: "revision_example" };
    const examples: Record<string, object> = {
      use: { origin: "https://control.example.invalid" },
      login: { origin: "https://control.example.invalid", expiresAt: "2026-12-23T20:00:00.000Z" },
      validate: { valid: true, source: "local" },
      push: { ...agent, status: "draft", idempotencyKey: "5cb9f86e-b0af-4ceb-b3bc-cbb33e6be36e" },
      pull: { ...agent, output: "agent.yaml" },
    };
    const usage =
      flags && lines.length
        ? `${lines.join("\n")}\n\n${builtinDocs[topic] ?? ""}\n\n选项：${flags.map((flag) => `--${flag}`).join("、")}\n输出 JSON 示例\n${JSON.stringify({ ok: true, ...examples[topic] }, null, 2)}\n`
        : undefined;
    return { command: "help" as const, json: values.json === true, usage };
  }
  const [command, target] = positionals;
  if (command === "use") {
    if (
      positionals.length !== 2 ||
      !target ||
      [...seen].some((option) => !allowed.use?.includes(option))
    )
      usage();
    return { command, target, json: values.json === true } as const;
  }
  if (command === "login") {
    const name = values.name?.trim() ?? "hoox CLI";
    if (
      positionals.length > 2 ||
      target === "" ||
      [...seen].some((option) => !allowed.login?.includes(option)) ||
      !name ||
      name.length > 120 ||
      (values["token-stdin"] && (values.name || values["no-browser"]))
    )
      usage();
    return {
      command,
      target,
      name,
      browser: values["no-browser"] !== true,
      fromStdin: values["token-stdin"] === true,
      json: values.json === true,
    } as const;
  }
  if (!command || !allowed[command] || positionals.length !== 2 || !target) usage();
  if (command === "push" && seen.has("idempotency-key")) {
    const nextOperation =
      values.definition === undefined
        ? "hoox agent create --input agent.json --idempotency-key <key>"
        : "hoox agent save <definitionId> --input revision.json --idempotency-key <key>";
    throw new CliError(
      "usage",
      "UNSUPPORTED_OPTION",
      `hoox push 不支持 --idempotency-key。请将请求写成 JSON 后改用 ${nextOperation}。`,
      [],
      { retryable: false, nextOperation },
    );
  }
  if ([...seen].some((name) => !allowed[command]?.includes(name))) {
    if (command === "push") unsupportedPushOption();
    usage();
  }
  if (values.definition !== undefined && !validId(values.definition)) usage();
  if (values.revision !== undefined && !validId(values.revision)) usage();
  if (command === "pull" && !validId(target)) usage();
  if (
    command === "validate" &&
    !values.remote &&
    (values.definition || values["expected-generation"])
  )
    usage();
  const generation = values["expected-generation"];
  if (
    generation !== undefined &&
    (!/^(0|[1-9][0-9]*)$/.test(generation) || !Number.isSafeInteger(Number(generation)))
  )
    usage();
  if (values.definition !== undefined && generation === undefined) usage();
  if (values.definition === undefined && generation !== undefined && generation !== "0") usage();
  if (values.output === "" || values["token-file"] === "") usage();
  return {
    command: command as "validate" | "push" | "pull",
    target,
    json: values.json === true,
    remote: values.remote === true,
    dryRun: values["dry-run"] === true,
    definition: values.definition,
    expectedGeneration: generation === undefined ? undefined : Number(generation),
    revision: values.revision,
    output: values.output,
    tokenFile: values["token-file"],
  };
}
