import {
  type AdminAgentRevisionHistory,
  AGENT_HARNESS_PROMPT_MAX_BYTES,
  AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES,
  type AgentRevisionContentDto,
} from "@hoox/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { readAdminAccessToken, subscribeAdminSession } from "./admin-session.js";
import { AdminApiError } from "./api.js";

export const HARNESS_SHORT_HINT = "这是 Agent 的基础行为说明，修改会影响所有对话";
export const HARNESS_DEFAULT_DISPLAY_LABEL = "使用平台默认";
export const DEFAULT_DIFF_VISIBLE_LINES = 120;
export const MAX_DIFF_EXPANDED_LINES = 400;
const DIFF_CONTEXT_LINES = 3;

export function isNotFoundError(error: unknown): boolean {
  return error instanceof AdminApiError && error.status === 404;
}

const instructionDynamicValue = /\$\{[^}]+\}|\{\{[^}]+\}\}/u;
const harnessStructuralMarker =
  /<\/?(?:PLATFORM_HARNESS|OPERATOR_INSTRUCTIONS|CAPABILITY_MANIFEST|AVAILABLE_SKILLS|RUNTIME_UNTRUSTED_CONTEXT|RUNTIME_PERSONALIZATION_CONTEXT)(?=[\s/>])|\[\/?runtime_prompt(?=[\s\]])/iu;
const nonAuditCharacters =
  /\u034f|[\p{Cc}\p{Cf}\p{Cs}\u115f\u1160\u3164\uffa0]|[\ufe00-\ufe0d\u{e0100}-\u{e01ef}]/u;

export const agentSessionKey = (session: string, ...parts: unknown[]) => [
  "admin-agent-session",
  session,
  ...parts,
];

/**
 * 为 Agent 管理页面提供会话世代标识：登录会话令牌或 API 实例变化时立即旋转世代，
 * 避免不同会话共享 React Query 缓存、草稿正文或编辑器状态。
 */
export function useAgentSessionIdentity(...identities: readonly unknown[]): {
  readonly session: string;
  readonly sessionToken: string | undefined;
} {
  const token = useSyncExternalStore(subscribeAdminSession, readAdminAccessToken);
  const ref = useRef<{
    readonly token: string | undefined;
    readonly identities: readonly unknown[];
    readonly session: string;
  } | null>(null);
  const changed =
    !ref.current ||
    token !== ref.current.token ||
    identities.length !== ref.current.identities.length ||
    identities.some((item, index) => item !== ref.current?.identities[index]);
  if (changed) {
    ref.current = {
      token,
      identities: [...identities],
      session: crypto.randomUUID(),
    };
  }
  return { session: ref.current?.session ?? "", sessionToken: token };
}

/**
 * 取消并清除指定会话世代下的全部 Agent / 门槛 / 评测批次查询缓存与变更记录。
 */
export function usePurgeAgentSession(session: string) {
  const queryClient = useQueryClient();
  const purge = useCallback(() => {
    const key = agentSessionKey(session);
    void queryClient.cancelQueries({ queryKey: key });
    queryClient.removeQueries({ queryKey: key });
    const mutations = queryClient.getMutationCache();
    for (const mutation of mutations.findAll({ mutationKey: key })) {
      mutations.remove(mutation);
    }
  }, [queryClient, session]);

  useLayoutEffect(() => purge, [purge]);
  return purge;
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function validateOperatorInstructionsInput(text: string): string | undefined {
  if (utf8ByteLength(text) > AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES) {
    return "Agent 指令超出字节上限。";
  }
  if (instructionDynamicValue.test(text)) {
    return "Agent 指令不得包含模板变量。";
  }
  return undefined;
}

/**
 * 独立记录 Harness 是「跟随平台默认（省略字段）」还是「显式自定义」，
 * 避免与默认文本逐字相同的已固定值在保存其他字段时被静默降级为跟随默认。
 */
export interface HarnessDraftState {
  readonly mode: "default" | "custom";
  readonly text: string;
}

export function createHarnessDraftState(
  contentHarnessPrompt: string | undefined,
  defaultHarnessPrompt: string,
): HarnessDraftState {
  if (contentHarnessPrompt !== undefined) {
    return { mode: "custom", text: contentHarnessPrompt };
  }
  return { mode: "default", text: defaultHarnessPrompt };
}

export function updateHarnessDraftText(nextText: string): HarnessDraftState {
  if (!nextText.trim()) {
    return { mode: "default", text: nextText };
  }
  return { mode: "custom", text: nextText };
}

export function resetHarnessDraftState(defaultHarnessPrompt: string): HarnessDraftState {
  return { mode: "default", text: defaultHarnessPrompt };
}

/**
 * 仅当处于「跟随默认」模式或正文为空白时返回 undefined（保存时省略 harnessPrompt 键）；
 * 显式自定义（含与默认逐字相同）时原样保留，不静默改成跟随默认。
 */
export function resolveHarnessPromptForSave(state: HarnessDraftState): string | undefined {
  if (state.mode === "default" || !state.text.trim()) return undefined;
  return state.text;
}

/**
 * 校验自定义 Harness 正文；处于默认模式或留空时回落平台默认（保存时省略字段），不作为错误拦截。
 */
export function validateHarnessPromptInput(state: HarnessDraftState): string | undefined {
  const effective = resolveHarnessPromptForSave(state);
  if (effective === undefined) return undefined;
  if (utf8ByteLength(effective) > AGENT_HARNESS_PROMPT_MAX_BYTES) {
    return "基础运行规则（Harness Prompt）超出 16 KiB UTF-8 字节上限。";
  }
  if (effective !== effective.normalize("NFC")) {
    return "基础运行规则（Harness Prompt）必须是 NFC 规范化文本。";
  }
  if (instructionDynamicValue.test(effective)) {
    return "基础运行规则（Harness Prompt）不得包含模板变量。";
  }
  if (harnessStructuralMarker.test(effective)) {
    return "基础运行规则（Harness Prompt）不得包含 Runtime Prompt 外层分区标记。";
  }
  if (nonAuditCharacters.test(effective.replaceAll("\n", ""))) {
    return "基础运行规则（Harness Prompt）不得包含控制字符或不可见字符。";
  }
  return undefined;
}

export interface AgentQuestionDraftItem {
  readonly id: string;
  readonly text: string;
}

/**
 * 跨「配置」与「工具与 Skill」标签页共享的完整草稿工作区，包含所有未提交原始输入，
 * 避免跨标签保存时遗漏建议问题或客户端工具 Schema 原始文本。
 */
export interface AgentDraftWorkspace {
  readonly content: AgentRevisionContentDto;
  readonly harness: HarnessDraftState;
  readonly questionItems: readonly AgentQuestionDraftItem[];
  readonly questionsText: string;
  readonly clientToolSchemaDrafts: readonly string[];
  readonly clientToolRowIds: readonly string[];
  readonly versionNotes: string;
}

export function createAgentDraftWorkspace(
  content: AgentRevisionContentDto,
  defaultHarnessPrompt: string,
): AgentDraftWorkspace {
  const clientTools = content.tools.mode === "configured" ? content.tools.clientTools : [];
  return {
    content,
    harness: createHarnessDraftState(content.harnessPrompt, defaultHarnessPrompt),
    questionItems: content.suggestedQuestions.map((text) => ({ id: crypto.randomUUID(), text })),
    questionsText: content.suggestedQuestions.join("\n"),
    clientToolSchemaDrafts: clientTools.map((tool) => JSON.stringify(tool.inputSchema, null, 2)),
    clientToolRowIds: clientTools.map(() => crypto.randomUUID()),
    versionNotes: "",
  };
}

export function isAgentDraftWorkspaceDirty(
  workspace: AgentDraftWorkspace,
  initial: AgentDraftWorkspace,
): boolean {
  if (workspace.versionNotes !== initial.versionNotes) return true;
  if (workspace.harness.mode !== initial.harness.mode) return true;
  if (workspace.harness.text !== initial.harness.text) return true;
  if (workspace.questionsText !== initial.questionsText) return true;
  if (workspace.questionItems.length !== initial.questionItems.length) return true;
  if (
    workspace.questionItems.some((item, index) => item.text !== initial.questionItems[index]?.text)
  ) {
    return true;
  }
  if (workspace.clientToolSchemaDrafts.length !== initial.clientToolSchemaDrafts.length) {
    return true;
  }
  if (
    workspace.clientToolSchemaDrafts.some(
      (draft, index) => draft !== initial.clientToolSchemaDrafts[index],
    )
  ) {
    return true;
  }
  return JSON.stringify(workspace.content) !== JSON.stringify(initial.content);
}

export type RevisionSummaryItem = AdminAgentRevisionHistory["items"][number];

export type GroupedHistoryEntry =
  | { readonly kind: "item"; readonly item: RevisionSummaryItem }
  | {
      readonly kind: "draft-group";
      readonly key: string;
      readonly items: readonly RevisionSummaryItem[];
    }
  | {
      readonly kind: "superseded-group";
      readonly key: string;
      readonly items: readonly RevisionSummaryItem[];
    };

export function isSupersededDraft(
  item: Pick<RevisionSummaryItem, "status" | "revision">,
  currentPublishedRevision: number | undefined,
): boolean {
  return (
    item.status === "draft" &&
    currentPublishedRevision !== undefined &&
    item.revision < currentPublishedRevision
  );
}

/**
 * 将版本历史中早于当前线上版本的未发布草稿自动收进「已被取代」分组，
 * 并将其余连续出现的多个草稿折叠为「中间草稿」分组（保留每段最新一版）。
 */
export function groupConsecutiveDrafts(
  items: readonly RevisionSummaryItem[],
  currentPublishedRevision?: number | undefined,
): readonly GroupedHistoryEntry[] {
  const result: GroupedHistoryEntry[] = [];
  let index = 0;
  while (index < items.length) {
    const current = items[index];
    if (!current) break;
    if (isSupersededDraft(current, currentPublishedRevision)) {
      let end = index + 1;
      while (end < items.length) {
        const nextItem = items[end];
        if (!nextItem || !isSupersededDraft(nextItem, currentPublishedRevision)) break;
        end += 1;
      }
      const superseded = items.slice(index, end);
      result.push({
        kind: "superseded-group",
        key: `superseded-${current.id}`,
        items: superseded,
      });
      index = end;
      continue;
    }
    if (current.status !== "draft") {
      result.push({ kind: "item", item: current });
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < items.length) {
      const nextItem = items[end];
      if (nextItem?.status !== "draft" || isSupersededDraft(nextItem, currentPublishedRevision)) {
        break;
      }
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

export type BoundedDiffRow =
  | DiffLine
  | {
      readonly key: string;
      readonly kind: "fold";
      readonly omittedLines: number;
    };

export interface BoundedDiffResult {
  readonly rows: readonly BoundedDiffRow[];
  readonly totalDiffLines: number;
  readonly truncatedLines: number;
  readonly foldedContextLines: number;
  readonly fallbackUsed: boolean;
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

  // 先剥离共同前后缀，缩小 DP 矩阵规模并确保公共上下文始终识别为 ctx 供折叠使用。
  let prefix = 0;
  const minLen = Math.min(baseLines.length, targetLines.length);
  while (prefix < minLen && baseLines[prefix] === targetLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    baseLines[baseLines.length - 1 - suffix] === targetLines[targetLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midBase = baseLines.slice(prefix, baseLines.length - suffix);
  const midTarget = targetLines.slice(prefix, targetLines.length - suffix);
  const lines: DiffLine[] = [];

  for (let idx = 0; idx < prefix; idx += 1) {
    lines.push(makeLine("ctx", targetLines[idx] ?? "", idx + 1));
  }

  if (midBase.length * midTarget.length > 200_000) {
    for (let idx = 0; idx < midBase.length; idx += 1) {
      lines.push(makeLine("del", midBase[idx] ?? "", prefix + idx + 1));
    }
    for (let idx = 0; idx < midTarget.length; idx += 1) {
      lines.push(makeLine("add", midTarget[idx] ?? "", prefix + idx + 1));
    }
  } else {
    const rows = midBase.length + 1;
    const cols = midTarget.length + 1;
    const dp = new Int32Array(rows * cols);
    for (let i = midBase.length - 1; i >= 0; i -= 1) {
      for (let j = midTarget.length - 1; j >= 0; j -= 1) {
        const idx = i * cols + j;
        if (midBase[i] === midTarget[j]) {
          dp[idx] = (dp[(i + 1) * cols + (j + 1)] ?? 0) + 1;
        } else {
          const down = dp[(i + 1) * cols + j] ?? 0;
          const right = dp[i * cols + (j + 1)] ?? 0;
          dp[idx] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < midBase.length && j < midTarget.length) {
      if (midBase[i] === midTarget[j]) {
        lines.push(makeLine("ctx", midTarget[j] ?? "", prefix + j + 1));
        i += 1;
        j += 1;
      } else if ((dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + (j + 1)] ?? 0)) {
        lines.push(makeLine("del", midBase[i] ?? "", prefix + i + 1));
        i += 1;
      } else {
        lines.push(makeLine("add", midTarget[j] ?? "", prefix + j + 1));
        j += 1;
      }
    }
    while (i < midBase.length) {
      lines.push(makeLine("del", midBase[i] ?? "", prefix + i + 1));
      i += 1;
    }
    while (j < midTarget.length) {
      lines.push(makeLine("add", midTarget[j] ?? "", prefix + j + 1));
      j += 1;
    }
  }

  for (let idx = targetLines.length - suffix; idx < targetLines.length; idx += 1) {
    lines.push(makeLine("ctx", targetLines[idx] ?? "", idx + 1));
  }
  return lines;
}

/**
 * 对差异结果折叠长段未变更上下文并限制最大 DOM 渲染行数，避免超大文本差异拖慢页面。
 */
export function computeBoundedLineDiff(
  baseText: string,
  targetText: string,
  maxVisibleLines = DEFAULT_DIFF_VISIBLE_LINES,
): BoundedDiffResult {
  const baseLineCount = baseText.split("\n").length;
  const targetLineCount = targetText.split("\n").length;
  const fallbackUsed = baseLineCount * targetLineCount > 200_000;
  const raw = computeLineDiff(baseText, targetText);
  const folded: BoundedDiffRow[] = [];
  let foldedContextLines = 0;
  let index = 0;

  while (index < raw.length) {
    const entry = raw[index];
    if (!entry) break;
    if (entry.kind !== "ctx") {
      folded.push(entry);
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < raw.length && raw[end]?.kind === "ctx") {
      end += 1;
    }
    const runLength = end - index;
    const isLeading = index === 0;
    const isTrailing = end === raw.length;
    const keepThreshold =
      isLeading || isTrailing ? DIFF_CONTEXT_LINES + 1 : DIFF_CONTEXT_LINES * 2 + 1;
    if (runLength <= keepThreshold) {
      for (let cursor = index; cursor < end; cursor += 1) {
        const line = raw[cursor];
        if (line) folded.push(line);
      }
    } else {
      const leadCount = isLeading ? 0 : DIFF_CONTEXT_LINES;
      const tailCount = isTrailing ? 0 : DIFF_CONTEXT_LINES;
      for (let cursor = index; cursor < index + leadCount; cursor += 1) {
        const line = raw[cursor];
        if (line) folded.push(line);
      }
      const omitted = runLength - leadCount - tailCount;
      foldedContextLines += omitted;
      folded.push({
        key: `fold-${index}-${end}`,
        kind: "fold",
        omittedLines: omitted,
      });
      for (let cursor = end - tailCount; cursor < end; cursor += 1) {
        const line = raw[cursor];
        if (line) folded.push(line);
      }
    }
    index = end;
  }

  const cap = Math.max(1, Math.min(maxVisibleLines, MAX_DIFF_EXPANDED_LINES));
  const renderedRows = folded.length > cap ? folded.slice(0, cap) : folded;
  const truncatedLines = folded.length > cap ? folded.length - cap : 0;

  return {
    rows: renderedRows,
    totalDiffLines: raw.length,
    truncatedLines,
    foldedContextLines,
    fallbackUsed,
  };
}

export function formatAgentTimestamp(value: string | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString("zh-CN", { hour12: false });
}
