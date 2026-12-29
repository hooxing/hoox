import { DomainError, domainInvariant } from "./errors.js";
import { ExternalToolSchemaKeywordError, normalizeExternalToolSchema } from "./external-tool.js";

export class AgentClientToolSchemaError extends DomainError {
  readonly index: number;
  readonly schemaError: ExternalToolSchemaKeywordError | undefined;

  constructor(index: number, cause: unknown) {
    const schemaError = cause instanceof ExternalToolSchemaKeywordError ? cause : undefined;
    super(
      "INVALID_ARGUMENT",
      `content.tools.clientTools[${index}].inputSchema ${schemaError?.hint ?? "必须使用受支持的封闭对象 Schema。"}`,
    );
    this.index = index;
    this.schemaError = schemaError;
  }
}

/** Revision 内容保持 JSON 兼容；规范化边界负责拒绝凭据与请求级动态值。 */
export interface AgentRevisionContent {
  readonly displayName: string;
  readonly description: string;
  readonly avatarRef?: string;
  readonly welcomeMessage?: string;
  readonly suggestedQuestions: readonly string[];
  readonly operatorInstructions: string;
  readonly harnessPrompt?: string;
  readonly model:
    | { readonly mode: "platform_default" }
    | {
        readonly mode: "pinned";
        readonly providerKey: string;
        readonly providerRevision: number;
        readonly modelId: string;
      };
  readonly tools:
    | { readonly mode: "platform_default" }
    | {
        readonly mode: "configured";
        readonly builtinTools: readonly string[];
        readonly externalTools: readonly {
          readonly kind: "mcp" | "http";
          readonly versionId: string;
        }[];
        readonly clientTools: readonly {
          readonly name: string;
          readonly description: string;
          readonly inputSchema: Readonly<Record<string, unknown>>;
          readonly waitTimeoutMs?: number;
        }[];
        readonly toolCallingMode: "native" | "ptc";
      };
  readonly skillVersions: readonly { readonly skillId: string; readonly version: string }[];
  readonly includeTenantSkills: boolean;
  readonly sandboxTemplateId?: string;
  readonly sandboxIdleAction: "pause" | "kill";
  readonly browserEnabled?: boolean;
  readonly memory:
    | { readonly mode: "platform_default" }
    | { readonly mode: "configured"; readonly longTermEnabled: boolean };
}

const instructionDynamicValue = /\$\{[^}]+\}|\{\{[^}]+\}\}/u;
const harnessStructuralMarker =
  /<\/?(?:PLATFORM_HARNESS|OPERATOR_INSTRUCTIONS|CAPABILITY_MANIFEST|AVAILABLE_SKILLS|RUNTIME_UNTRUSTED_CONTEXT|RUNTIME_PERSONALIZATION_CONTEXT)(?=[\s/>])|\[\/?runtime_prompt(?=[\s\]])/iu;
const nonAuditCharacters =
  /\u034f|[\p{Cc}\p{Cf}\p{Cs}\u115f\u1160\u3164\uffa0]|[\ufe00-\ufe0d\u{e0100}-\u{e01ef}]/u;
const MAX_HARNESS_PROMPT_BYTES = 16 * 1024;

export function validateAgentHarnessPrompt(text: unknown): asserts text is string {
  domainInvariant(
    typeof text === "string" && text.trim().length > 0 && text === text.normalize("NFC"),
    "INVALID_ARGUMENT",
    "harnessPrompt 必须是非空 NFC 字符串",
  );
  nonempty(text, "harnessPrompt", MAX_HARNESS_PROMPT_BYTES);
  domainInvariant(
    !instructionDynamicValue.test(text),
    "INVALID_ARGUMENT",
    "harnessPrompt 不得包含模板变量",
  );
  domainInvariant(
    !harnessStructuralMarker.test(text) && !nonAuditCharacters.test(text.replaceAll("\n", "")),
    "INVALID_ARGUMENT",
    "harnessPrompt 不得包含 Runtime Prompt 分区标记、控制或不可见字符",
  );
}

function exactKeys(value: unknown, allowed: readonly string[], field: string): void {
  domainInvariant(
    typeof value === "object" && value !== null && !Array.isArray(value),
    "INVALID_ARGUMENT",
    `${field} 格式无效`,
  );
  domainInvariant(
    Object.keys(value).every((key) => allowed.includes(key)),
    "INVALID_ARGUMENT",
    `${field} 含有未声明字段`,
  );
}
function nonempty(value: string, field: string, maxBytes: number): void {
  domainInvariant(
    value.trim().length > 0 && Buffer.byteLength(value, "utf8") <= maxBytes,
    "INVALID_ARGUMENT",
    `${field} 长度无效`,
  );
}
export function validateAgentRevisionContent(
  value: AgentRevisionContent,
  options?: { readonly trimPrompts: boolean },
): AgentRevisionContent {
  exactKeys(
    value,
    [
      "displayName",
      "description",
      "avatarRef",
      "welcomeMessage",
      "suggestedQuestions",
      "operatorInstructions",
      "harnessPrompt",
      "model",
      "tools",
      "skillVersions",
      "includeTenantSkills",
      "sandboxTemplateId",
      "sandboxIdleAction",
      "browserEnabled",
      "memory",
    ],
    "AgentRevision",
  );
  if (options?.trimPrompts) {
    value = {
      ...value,
      operatorInstructions:
        typeof value.operatorInstructions === "string"
          ? value.operatorInstructions.trim()
          : value.operatorInstructions,
      ...(typeof value.harnessPrompt === "string"
        ? { harnessPrompt: value.harnessPrompt.trim() }
        : {}),
    };
  }
  domainInvariant(
    value.model.mode === "platform_default" || value.model.mode === "pinned",
    "INVALID_ARGUMENT",
    "Agent 模型模式无效",
  );
  exactKeys(
    value.model,
    value.model.mode === "platform_default"
      ? ["mode"]
      : ["mode", "providerKey", "providerRevision", "modelId"],
    "AgentRevision model",
  );
  domainInvariant(
    value.memory.mode === "platform_default" || value.memory.mode === "configured",
    "INVALID_ARGUMENT",
    "Agent 记忆模式无效",
  );
  exactKeys(
    value.memory,
    value.memory.mode === "platform_default" ? ["mode"] : ["mode", "longTermEnabled"],
    "AgentRevision memory",
  );
  domainInvariant(
    value.tools.mode === "platform_default" || value.tools.mode === "configured",
    "INVALID_ARGUMENT",
    "Agent 工具模式无效",
  );
  exactKeys(
    value.tools,
    value.tools.mode === "platform_default"
      ? ["mode"]
      : ["mode", "builtinTools", "externalTools", "clientTools", "toolCallingMode"],
    "AgentRevision tools",
  );
  domainInvariant(
    value.browserEnabled === undefined || typeof value.browserEnabled === "boolean",
    "INVALID_ARGUMENT",
    "browserEnabled 必须是布尔值",
  );
  if (value.browserEnabled === true && value.tools.mode === "configured") {
    domainInvariant(
      value.tools.builtinTools.includes("exec_command") &&
        value.tools.builtinTools.includes("skill"),
      "INVALID_ARGUMENT",
      "启用沙箱浏览器能力时，内置工具必须包含 exec_command 和 skill",
    );
  }
  const clientTools: Extract<
    AgentRevisionContent["tools"],
    { mode: "configured" }
  >["clientTools"][number][] = [];
  if (value.tools.mode === "configured") {
    for (const item of value.tools.externalTools)
      exactKeys(item, ["kind", "versionId"], "AgentRevision external tool");
    const clientNames = new Set<string>();
    for (const [index, item] of value.tools.clientTools.entries()) {
      exactKeys(
        item,
        ["name", "description", "inputSchema", "waitTimeoutMs"],
        "AgentRevision client tool",
      );
      domainInvariant(
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(item.name) &&
          !clientNames.has(item.name) &&
          item.description.trim().length > 0 &&
          Buffer.byteLength(item.description, "utf8") <= 2048 &&
          Buffer.byteLength(JSON.stringify(item.inputSchema), "utf8") <= 16_384 &&
          (item.waitTimeoutMs === undefined ||
            (Number.isSafeInteger(item.waitTimeoutMs) &&
              item.waitTimeoutMs >= 1_000 &&
              item.waitTimeoutMs <= 86_400_000)),
        "INVALID_ARGUMENT",
        "客户端工具定义无效（名称须唯一；等待时限须为 1000 至 86400000 毫秒）",
      );
      try {
        clientTools.push(
          Object.freeze({
            ...item,
            inputSchema: normalizeExternalToolSchema(item.inputSchema).schema,
          }),
        );
      } catch (error) {
        throw new AgentClientToolSchemaError(index, error);
      }
      clientNames.add(item.name);
    }
    domainInvariant(
      value.tools.toolCallingMode !== "ptc" || value.tools.clientTools.length === 0,
      "INVALID_ARGUMENT",
      "首版不支持 PTC 模式与客户端工具同时启用；请改用 native 工具调用或移除客户端工具",
    );
  }
  for (const item of value.skillVersions)
    exactKeys(item, ["skillId", "version"], "AgentRevision Skill");
  nonempty(value.displayName, "displayName", 200);
  nonempty(value.description, "description", 2048);
  nonempty(value.operatorInstructions, "operatorInstructions", 32768);
  if (value.harnessPrompt !== undefined) validateAgentHarnessPrompt(value.harnessPrompt);
  domainInvariant(
    !instructionDynamicValue.test(value.operatorInstructions),
    "INVALID_ARGUMENT",
    "Operator 指令不得包含模板变量",
  );
  domainInvariant(
    value.suggestedQuestions.length <= 12 &&
      (value.tools.mode === "platform_default" || value.tools.builtinTools.length <= 64),
    "INVALID_ARGUMENT",
    "Agent 能力数量超出限制",
  );
  domainInvariant(
    value.suggestedQuestions.every(
      (item) => item.trim().length > 0 && new TextEncoder().encode(item).byteLength <= 500,
    ) &&
      (value.tools.mode === "platform_default" ||
        (value.tools.builtinTools.every((item) => /^[a-z][a-z0-9_]{0,99}$/u.test(item)) &&
          value.tools.externalTools.length <= 64 &&
          value.tools.clientTools.length <= 64)) &&
      value.skillVersions.length <= 64,
    "INVALID_ARGUMENT",
    "Agent Revision 子项格式或数量无效",
  );
  domainInvariant(
    new TextEncoder().encode(JSON.stringify(value)).byteLength <= 65_536,
    "INVALID_ARGUMENT",
    "Agent Revision 总大小超出限制",
  );
  domainInvariant(
    value.model.mode === "platform_default" ||
      (/^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/u.test(value.model.providerKey) &&
        Number.isSafeInteger(value.model.providerRevision) &&
        value.model.providerRevision > 0 &&
        value.model.modelId.trim().length > 0 &&
        Buffer.byteLength(value.model.modelId, "utf8") <= 200),
    "INVALID_ARGUMENT",
    "模型引用无效",
  );
  const normalized: AgentRevisionContent = Object.freeze({
    ...value,
    suggestedQuestions: Object.freeze([...value.suggestedQuestions]),
    tools:
      value.tools.mode === "platform_default"
        ? Object.freeze({ mode: "platform_default" })
        : Object.freeze({
            ...value.tools,
            builtinTools: Object.freeze([...value.tools.builtinTools]),
            externalTools: Object.freeze(
              value.tools.externalTools.map((item) => Object.freeze({ ...item })),
            ),
            clientTools: Object.freeze(clientTools),
          }),
    skillVersions: Object.freeze(value.skillVersions.map((item) => Object.freeze({ ...item }))),
  });
  domainInvariant(
    Buffer.byteLength(JSON.stringify(normalized)) <= 65_536,
    "INVALID_ARGUMENT",
    "Agent Revision 总大小超出限制",
  );
  return normalized;
}
/** 仅用于持久化读取；调用方必须先核对未投影的原始内容摘要。 */
export function decodeStoredAgentRevisionContent(
  value: AgentRevisionContent & { readonly replyLanguage?: unknown },
): AgentRevisionContent {
  const { replyLanguage: _obsolete, ...content } = value;
  return validateAgentRevisionContent(content);
}

export function validateAgentVersionNotes(value: string | undefined): void {
  domainInvariant(
    value === undefined || (typeof value === "string" && Array.from(value).length <= 2000),
    "INVALID_ARGUMENT",
    "版本说明不得超过 2000 字符",
  );
}
