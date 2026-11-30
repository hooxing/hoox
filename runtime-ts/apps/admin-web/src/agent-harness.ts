import {
  AGENT_HARNESS_PROMPT_MAX_BYTES,
  AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES,
  type AdminAgentRevisionHistory,
} from "@hoox/protocol";

export const HARNESS_SHORT_HINT = "这是 Agent 的基础行为说明，修改会影响所有对话";
export const HARNESS_DEFAULT_DISPLAY_LABEL = "使用平台默认";

const instructionDynamicValue = /\$\{[^}]+\}|\{\{[^}]+\}\}/u;
const harnessStructuralMarker =
  /<\/?(?:PLATFORM_HARNESS|OPERATOR_INSTRUCTIONS|CAPABILITY_MANIFEST|AVAILABLE_SKILLS|RUNTIME_UNTRUSTED_CONTEXT|RUNTIME_PERSONALIZATION_CONTEXT)(?=[\s/>])|\[\/?runtime_prompt(?=[\s\]])/iu;
const nonAuditCharacters =
  /\u034f|[\p{Cc}\p{Cf}\p{Cs}\u115f\u1160\u3164\uffa0]|[\ufe00-\ufe0d\u{e0100}-\u{e01ef}]/u;

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function validateOperatorInstructionsInput(text: string): string | undefined {
  if (utf8ByteLength(text) > AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES) {
    return "Operator 指令超出字节上限。";
  }
  if (instructionDynamicValue.test(text)) {
    return "Operator 指令不得包含模板变量。";
  }
  return undefined;
}

/**
 * 校验自定义 Harness 正文；空白文本表示回落平台默认（保存时省略字段），不作为错误拦截。
 */
export function validateHarnessPromptInput(
  draftText: string,
  defaultHarnessPrompt: string,
): string | undefined {
  const effective = resolveHarnessPromptForSave(draftText, defaultHarnessPrompt);
  if (effective === undefined) return undefined;
  if (utf8ByteLength(effective) > AGENT_HARNESS_PROMPT_MAX_BYTES) {
    return "Harness 基础系统 Prompt 超出 16 KiB UTF-8 字节上限。";
  }
  if (effective !== effective.normalize("NFC")) {
    return "Harness 基础系统 Prompt 必须是 NFC 规范化文本。";
  }
  if (instructionDynamicValue.test(effective)) {
    return "Harness 基础系统 Prompt 不得包含模板变量。";
  }
  if (harnessStructuralMarker.test(effective)) {
    return "Harness 基础系统 Prompt 不得包含 Runtime Prompt 外层分区标记。";
  }
  if (nonAuditCharacters.test(effective.replaceAll("\n", ""))) {
    return "Harness 基础系统 Prompt 不得包含控制字符或不可见字符。";
  }
  return undefined;
}

/**
 * 留空、纯空白或与平台默认完全一致时返回 undefined，确保请求体省略 harnessPrompt 键而非保存默认文本副本。
 */
export function resolveHarnessPromptForSave(
  draftText: string,
  defaultHarnessPrompt: string,
): string | undefined {
  if (!draftText.trim()) return undefined;
  if (defaultHarnessPrompt !== "" && draftText === defaultHarnessPrompt) return undefined;
  return draftText;
}

export type RevisionSummaryItem = AdminAgentRevisionHistory["items"][number];

export type GroupedHistoryEntry =
  | { readonly kind: "item"; readonly item: RevisionSummaryItem }
  | {
      readonly kind: "draft-group";
      readonly key: string;
      readonly items: readonly RevisionSummaryItem[];
    };

/**
 * 将版本历史中连续出现的多个草稿折叠：保留每段连续草稿的最新一版，其余中间草稿收进可展开分组。
 */
export function groupConsecutiveDrafts(
  items: readonly RevisionSummaryItem[],
): readonly GroupedHistoryEntry[] {
  const result: GroupedHistoryEntry[] = [];
  let index = 0;
  while (index < items.length) {
    const current = items[index];
    if (!current) break;
    if (current.status !== "draft") {
      result.push({ kind: "item", item: current });
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < items.length && items[end]?.status === "draft") {
      end += 1;
    }
    result.push({ kind: "item", item: current });
    if (end - index > 1) {
      const hidden = items.slice(index + 1, end);
      const firstHidden = hidden[0];
      if (firstHidden) {
        result.push({ kind: "draft-group", key: firstHidden.id, items: hidden });
      }
    }
    index = end;
  }
  return result;
}

export interface DiffLine {
  readonly key: string;
  readonly kind: "ctx" | "add" | "del";
  readonly text: string;
  readonly lineNumber: number;
}

/**
 * 计算两段多行文本的行级差异（base -> target），用于指令与 Harness Prompt 对比展示。
 */
export function computeLineDiff(baseText: string, targetText: string): readonly DiffLine[] {
  const baseLines = baseText.split("\n");
  const targetLines = targetText.split("\n");
  let seq = 0;
  const makeLine = (kind: DiffLine["kind"], text: string, lineNumber: number): DiffLine => {
    seq += 1;
    return { key: `${kind}-${lineNumber}-${seq}`, kind, text, lineNumber };
  };
  if (baseLines.length * targetLines.length > 200_000) {
    const fallback: DiffLine[] = [];
    for (let idx = 0; idx < baseLines.length; idx += 1) {
      fallback.push(makeLine("del", baseLines[idx] ?? "", idx + 1));
    }
    for (let idx = 0; idx < targetLines.length; idx += 1) {
      fallback.push(makeLine("add", targetLines[idx] ?? "", idx + 1));
    }
    return fallback;
  }

  const rows = baseLines.length + 1;
  const cols = targetLines.length + 1;
  const dp = new Int32Array(rows * cols);
  for (let i = baseLines.length - 1; i >= 0; i -= 1) {
    for (let j = targetLines.length - 1; j >= 0; j -= 1) {
      const idx = i * cols + j;
      if (baseLines[i] === targetLines[j]) {
        dp[idx] = (dp[(i + 1) * cols + (j + 1)] ?? 0) + 1;
      } else {
        const down = dp[(i + 1) * cols + j] ?? 0;
        const right = dp[i * cols + (j + 1)] ?? 0;
        dp[idx] = down >= right ? down : right;
      }
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < baseLines.length && j < targetLines.length) {
    if (baseLines[i] === targetLines[j]) {
      lines.push(makeLine("ctx", targetLines[j] ?? "", j + 1));
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + (j + 1)] ?? 0)) {
      lines.push(makeLine("del", baseLines[i] ?? "", i + 1));
      i += 1;
    } else {
      lines.push(makeLine("add", targetLines[j] ?? "", j + 1));
      j += 1;
    }
  }
  while (i < baseLines.length) {
    lines.push(makeLine("del", baseLines[i] ?? "", i + 1));
    i += 1;
  }
  while (j < targetLines.length) {
    lines.push(makeLine("add", targetLines[j] ?? "", j + 1));
    j += 1;
  }
  return lines;
}

export function formatAgentTimestamp(value: string | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString("zh-CN", { hour12: false });
}
