import type { ConversationBlock, ToolAction } from "./event-view.js";
import type { Translate } from "./i18n/copy.js";
import { type RunPhase, runPhaseLabel } from "./run-phase.js";

/**
 * 滚动行与节点的显示过滤：命中任意一条就整句不显示。
 * 这是尽力而为的显示过滤，不是保密措施；展开后的内容与详细档一致。
 */
const unsafePatterns: readonly RegExp[] = [
  /sk-[A-Za-z0-9_-]{6,}/u,
  /bearer\s+\S/iu,
  /(?:password|passwd|token|secret|api[_-]?key|口令|密钥|密码)\s*[=:：]\s*\S/iu,
  /[A-Za-z0-9+/_=-]{32,}/u,
  /`/u,
  /\/(?:workspace|resources|tmp|home|Users|etc|var|opt|mnt|usr)\b/u,
  /(?:^|[^A-Za-z])[A-Za-z]:\\/u,
  /(?:^|[\s（(“"：:，,])\/[\w.-]+\/[\w./-]*/u,
  /[\w-]+\.(?:py|sh|js|mjs|cjs|ts|tsx|rb|pl|ps1|bat)\b/iu,
  /\b[a-z]+(?:_[a-z]+)+\b/u,
  /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/u,
  /\$\{?[A-Z_]{3,}/u,
  /\b(?:python3?|pip3?|npm|pnpm|bash|zsh|libreoffice|sudo)\b/iu,
  /(?:^|\s)(?:cd|ls|cat|grep|rm|mkdir|chmod|curl|wget)\s+[-./~]/u,
  /\s--[a-z][\w-]+/u,
  /&&|\|\||\s\|\s/u,
  /https?:\/\/\S*\?\S*=/iu,
];

export function isSafeDisplayText(text: string): boolean {
  return !unsafePatterns.some((pattern) => pattern.test(text));
}

const SENTENCE_TAIL = 2_000;
const SENTENCE_LIMIT = 120;
// 中文句末标点直接断句；英文句点要求后面是空白，避免切开小数和文件扩展名。
const sentenceBreak = /(?<=[。！？；])|(?<=[.!?])(?=\s)|\n+/u;
const completeSentence = /[。！？；.!?][”’"'）)】」』]*$/u;

/** 去掉代码块（含尚未闭合的）后取最近一个已经写完且可显示的句子。 */
export function latestSentence(text: string): string | undefined {
  const prose = text
    .split("```")
    .filter((_, index) => index % 2 === 0)
    .join("\n");
  const tail = prose.slice(-SENTENCE_TAIL);
  const endsLine = /\n\s*$/u.test(tail);
  const parts = tail.split(sentenceBreak);
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = (parts[index] ?? "")
      .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/u, "")
      .replace(/\*\*/gu, "")
      .trim();
    if (part.length < 2) continue;
    // 只有最后一段可能还没写完；之前的分段都以标点或换行收住。
    if (index === parts.length - 1 && !endsLine && !completeSentence.test(part)) continue;
    if (isSafeDisplayText(part)) return part.slice(0, SENTENCE_LIMIT);
  }
  return undefined;
}

function fileName(title: string | undefined): string | undefined {
  const name = title?.split(/[/\\]/u).at(-1)?.trim();
  return name !== undefined && name.length > 0 && isSafeDisplayText(name) ? name : undefined;
}

function toolSentence(
  block: Extract<ConversationBlock, { type: "tool" }>,
  t: Translate,
): string | undefined {
  const running = block.status === "running";
  const named = (action: ToolAction, name: string) => {
    if (action === "read") return t(running ? "tickerReadingFile" : "tickerReadFile", name);
    if (action === "edit") return t(running ? "tickerEditingFile" : "tickerEditedFile", name);
    if (action === "deliver")
      return t(running ? "tickerDeliveringFile" : "tickerDeliveredFile", name);
    return t(running ? "tickerWritingFile" : "tickerWroteFile", name);
  };
  if (block.action === "search" || block.action === "fetch") return t("tickerWeb");
  // 技能加载和编排类调用的标题含内部名称，只给类别说法。
  if (block.titleKey === "loadSkill" || block.titleKey === "loadNamedSkill")
    return t("tickerSkill");
  if (block.action === "command") {
    const purpose = block.title;
    return purpose !== undefined && isSafeDisplayText(purpose) ? purpose : t("tickerProcessing");
  }
  if (block.action === "other") return t("tickerProcessing");
  const name = fileName(block.title);
  if (name !== undefined) return named(block.action, name);
  return runPhaseLabel(block.action === "read" ? "research" : "writing", t);
}

const preparingPhases: Readonly<Record<string, RunPhase>> = {
  search: "web",
  read: "research",
  create: "writing",
  write: "writing",
  edit: "writing",
  deliver: "delivering",
  command: "processing",
};

/** 从最新的过程往回找第一条可显示的话；没有时返回 undefined，滚动行保留上一句。 */
export function tickerText(
  process: readonly ConversationBlock[],
  t: Translate,
): string | undefined {
  for (let index = process.length - 1; index >= 0; index -= 1) {
    const block = process[index];
    if (block === undefined) continue;
    if (block.type === "thinking" || block.type === "answer") {
      const sentence = latestSentence(block.text);
      if (sentence !== undefined) return sentence;
    } else if (block.type === "tool") {
      const sentence = toolSentence(block, t);
      if (sentence !== undefined) return sentence;
    } else if (block.type === "milestone") {
      if (isSafeDisplayText(block.milestone.text)) return block.milestone.text;
    } else if (block.type === "signal") {
      if (block.signal === "preparing")
        return runPhaseLabel(preparingPhases[block.text] ?? "working", t);
      if (!isSafeDisplayText(block.text)) continue;
      if (block.signal === "writing")
        return t("tickerWritingText", block.text.slice(0, SENTENCE_LIMIT));
      return block.text;
    }
  }
  return undefined;
}
