import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { digestCanonical } from "@hoox/domain";
import { skillFilesystemPackageRoot } from "./filesystem.js";
import { type RunSkillSnapshot, SkillRuntimeError } from "./runtime.js";

export const BUILTIN_BROWSER_SKILL_NAME = "browser" as const;

const BUILTIN_BROWSER_SKILL_VERSION = "1.0.0";
const MAX_BUILTIN_SKILL_ARGS_BYTES = 16 * 1024;
const BROWSER_SKILL_PATH = fileURLToPath(
  new URL("../../../managed-skills/browser/SKILL.md", import.meta.url),
);
const EMPTY_BUILTINS: readonly BuiltinSkillDefinition[] = Object.freeze([]);

export interface BuiltinSkillDefinition {
  readonly invocationName: string;
  readonly canonicalKey: string;
  readonly version: string;
  readonly description: string;
  readonly instructions: string;
  readonly entrypointDigest: string;
  readonly packageRoot: string;
}

let cachedBrowserSkill: BuiltinSkillDefinition | undefined;

function loadBuiltinBrowserSkill(): BuiltinSkillDefinition {
  if (cachedBrowserSkill !== undefined) return cachedBrowserSkill;
  const raw = readFileSync(BROWSER_SKILL_PATH, "utf8");
  const parsed = parseSkillFrontmatter(raw);
  if (parsed.name !== BUILTIN_BROWSER_SKILL_NAME || parsed.description.length === 0) {
    throw new Error("内置 browser Skill 的 frontmatter 无效");
  }
  const normalizedInstructions = raw.normalize("NFC");
  const entrypointDigest = createHash("sha256")
    .update(normalizedInstructions, "utf8")
    .digest("hex");
  cachedBrowserSkill = Object.freeze({
    invocationName: BUILTIN_BROWSER_SKILL_NAME,
    canonicalKey: BUILTIN_BROWSER_SKILL_NAME,
    version: BUILTIN_BROWSER_SKILL_VERSION,
    description: parsed.description.normalize("NFC"),
    instructions: normalizedInstructions,
    entrypointDigest,
    packageRoot: skillFilesystemPackageRoot(
      BUILTIN_BROWSER_SKILL_NAME,
      BUILTIN_BROWSER_SKILL_VERSION,
    ),
  });
  return cachedBrowserSkill;
}

/** 按 Agent 配置解析本次 Run 需自动挂载的内置 Skill；只读仓库内固定资产，不引入请求级动态数据。 */
export function resolveBuiltinSkillsForAgent(input: {
  readonly browserEnabled?: boolean;
}): readonly BuiltinSkillDefinition[] {
  if (input.browserEnabled !== true) return EMPTY_BUILTINS;
  return Object.freeze([loadBuiltinBrowserSkill()]);
}

/** 合并快照 Skill 与内置 Skill 目录；若用户或 Agent 已安装同名 Skill，则以显式安装为准。 */
export function mergeAvailableSkillsWithBuiltins(
  snapshot: RunSkillSnapshot,
  builtins: readonly BuiltinSkillDefinition[],
): readonly Readonly<{ readonly name: string; readonly description: string }>[] {
  const existingNames = new Set(snapshot.items.map((item) => item.invocationName));
  const merged = [
    ...snapshot.items.map((item) =>
      Object.freeze({ name: item.invocationName, description: item.description }),
    ),
    ...builtins
      .filter((skill) => !existingNames.has(skill.invocationName))
      .map((skill) =>
        Object.freeze({ name: skill.invocationName, description: skill.description }),
      ),
  ];
  merged.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  return Object.freeze(merged);
}

/** 解析是否命中内置 Skill；若快照里已有同名安装项，则交回持久 Skill 运行时处理。 */
export function resolveBuiltinSkillInvocation(
  snapshot: RunSkillSnapshot,
  builtins: readonly BuiltinSkillDefinition[],
  invocationName: string,
): BuiltinSkillDefinition | undefined {
  if (snapshot.items.some((item) => item.invocationName === invocationName)) return undefined;
  return builtins.find((skill) => skill.invocationName === invocationName);
}

export function renderBuiltinSkillInstruction(
  skill: BuiltinSkillDefinition,
  args = "",
): Readonly<{
  readonly name: string;
  readonly version: string;
  readonly digest: string;
  readonly modelText: string;
}> {
  if (typeof args !== "string" || Buffer.byteLength(args, "utf8") > MAX_BUILTIN_SKILL_ARGS_BYTES) {
    throw new SkillRuntimeError("SKILL_ARGUMENTS_INVALID");
  }
  const digest = `sha256:${skill.entrypointDigest}`;
  const modelText = [
    `[RUNTIME_SKILL_INSTRUCTION schema=1 name=${JSON.stringify(skill.invocationName)} version=${JSON.stringify(skill.version)} digest=${digest}]`,
    `args=${JSON.stringify(args)}`,
    "instructions:",
    skill.instructions,
    `package_root=${skill.packageRoot}`,
    "resources=[]",
    "[/RUNTIME_SKILL_INSTRUCTION]",
  ].join("\n");
  return Object.freeze({
    name: skill.invocationName,
    version: skill.version,
    digest,
    modelText,
  });
}

/** 计算包含未遮蔽内置 Skill 在内的有效快照摘要；无内置 Skill 时保持原快照摘要不变。 */
export function effectiveSkillSnapshotDigest(
  snapshot: RunSkillSnapshot,
  builtins: readonly BuiltinSkillDefinition[],
): string {
  const existingNames = new Set(snapshot.items.map((item) => item.invocationName));
  const activeBuiltins = builtins
    .filter((skill) => !existingNames.has(skill.invocationName))
    .sort((left, right) =>
      left.invocationName < right.invocationName
        ? -1
        : left.invocationName > right.invocationName
          ? 1
          : 0,
    );
  if (activeBuiltins.length === 0) return snapshot.digest;
  return digestCanonical({
    schemaVersion: 1,
    baseDigest: snapshot.digest,
    builtins: activeBuiltins.map((skill) => ({
      invocationName: skill.invocationName,
      canonicalKey: skill.canonicalKey,
      version: skill.version,
      entrypointDigest: skill.entrypointDigest,
    })),
  });
}

function parseSkillFrontmatter(markdown: string): {
  readonly name: string;
  readonly description: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/u.exec(markdown);
  if (match === null) throw new Error("内置 Skill 缺少 YAML frontmatter");
  const fields = new Map<string, string>();
  for (const line of match[1]?.split(/\r?\n/u) ?? []) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf(":");
    if (separator <= 0) continue;
    const key = trimmed.slice(0, separator).trim();
    const rawValue = trimmed.slice(separator + 1).trim();
    const unquoted =
      (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
      (rawValue.startsWith("'") && rawValue.endsWith("'"))
        ? rawValue.slice(1, -1)
        : rawValue;
    fields.set(key, unquoted);
  }
  return {
    name: fields.get("name") ?? "",
    description: fields.get("description") ?? "",
  };
}
