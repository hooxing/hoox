import { parseArgs } from "node:util";
import { CliError } from "./errors.js";
import { messages } from "./i18n/index.js";

const common = ["json", "token-file", "help"];
const allowed: Record<string, readonly string[]> = {
  login: ["json", "help", "name", "no-browser", "token-stdin"],
  use: ["json", "help"],
  logout: ["json", "help", "token-file"],
  validate: [...common, "remote", "definition", "expected-generation"],
  push: [...common, "definition", "expected-generation", "dry-run"],
  pull: [...common, "revision", "output"],
};
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/;

export function validId(value: unknown): value is string {
  return typeof value === "string" && idPattern.test(value);
}

function usage(): never {
  throw new CliError("usage", "INVALID_ARGUMENTS", messages().invalidArguments);
}

function unsupportedPushOption(): never {
  throw new CliError("usage", "UNSUPPORTED_OPTION", messages().unsupportedPushOption);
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
    const text = messages();
    const lines = text.docs.help.split("\n").filter((line) => line.startsWith(`  hoox ${topic} `));
    const flags = topic && allowed[topic];
    const agent = { definitionId: "agent_example", revisionId: "revision_example" };
    const examples: Record<string, object> = {
      use: { origin: "https://control.example.invalid" },
      logout: { origin: "https://control.example.invalid", status: "revoked" },
      login: { origin: "https://control.example.invalid", expiresAt: "2026-12-23T20:00:00.000Z" },
      validate: { valid: true, source: "local" },
      push: { ...agent, status: "draft", idempotencyKey: "5cb9f86e-b0af-4ceb-b3bc-cbb33e6be36e" },
      pull: { ...agent, output: "agent.yaml" },
    };
    const usage =
      flags && lines.length
        ? `${lines.join("\n")}\n\n${(text.docs.builtinDocs as Readonly<Record<string, string>>)[topic] ?? ""}\n\n${text.optionsLine(text.list(flags.map((flag) => `--${flag}`)))}\n${text.jsonExample}\n${JSON.stringify({ ok: true, ...examples[topic] }, null, 2)}\n`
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
  if (command === "logout") {
    if (
      positionals.length > 2 ||
      target === "" ||
      values["token-file"] === "" ||
      [...seen].some((option) => !allowed.logout?.includes(option))
    )
      usage();
    return {
      command,
      target,
      tokenFile: values["token-file"],
      json: values.json === true,
    } as const;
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
      messages().pushIdempotencyKey(nextOperation),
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
