import type { UiLocale } from "@hoox/ui-theme/locale";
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
  /【节点】/u,
];

// 只用于思考和中间说明：技能内部名，以及复述系统指令的话。文件名和节点不受限。
const internalTalk: readonly RegExp[] = [
  /(?<![\w.-])[a-z]+(?:-[a-z]+){2,}(?![\w-])/u,
  /\b(?:operator|harness|system prompt)\b/iu,
  /\brules?\s*\d|\b(?:rules?|instructions?|skill) (?:says?|states?|requires?)\b/iu,
  /系统提示|规则\s*\d|(?:规则|指令|技能)(?:里|中)?说(?!明)/u,
  // 复述节点与开头约定。
  /根据规则[：:，,]|节点行(?:$|[：:。，；！？.!?])|节点不写|节点[：:]\s*写一条|已加载[^，。]{0,6}开头/u,
];

export function isSafeDisplayText(text: string): boolean {
  return !unsafePatterns.some((pattern) => pattern.test(text));
}

// 英文为主的思考里常引用中文草稿和表格公式，截出来不成句。
const cellFormula = /(?<![A-Za-z0-9])\$?[A-Z]{1,3}\$?\d{1,5}\s*=|=\s*[A-Z]{2,}\(/u;
const openingQuote = /^[（(【[]?\s*["'“‘「『]/u;
const chineseEnd = /[。！？；][”’"'）)】」』]*$/u;
// 整句是一段带分句的引文：照抄的条款、正文句子，保留。省略号结尾的是截断的草稿。
const quotedClause = /^["'“‘「『][^"“”「」『』]*，[^"“”「」『』]*(?<!\.\.|…)["'”’」』][.;]?$/u;

/** 只判断带汉字的句子：公式或赋值，以及去掉引号内容后不剩汉字的引文、文件名和列举。 */
function isFragment(text: string): boolean {
  if (!/\p{Script=Han}/u.test(text)) return false;
  if (cellFormula.test(text) || (text.includes("=") && !chineseEnd.test(text))) return true;
  if (!openingQuote.test(text) || chineseEnd.test(text) || quotedClause.test(text)) return false;
  return !/\p{Script=Han}/u.test(text.replace(quoted, " "));
}

// 成对引号和书名号里常是照抄的名称，不代表这句话用什么语言写。
// 直引号要求内侧不挨空白：断句会把上一句的收尾引号留在句首，不能让它和下一个引号配成对。
const quoted = /“[^”]*”|‘[^’]*’|"(?!\s)[^"]*(?<!\s)"|「[^」]*」|『[^』]*』|《[^》]*》/gu;

// 计量单位和办公软件名按名称看待，不算英文行文。
const units = new Set(["mm", "cm", "km", "m", "pt", "px", "dpi", "kg", "g", "ms"]);
const officeNames = new Set(["Word", "Excel"]);
// 独立的英文词：带数字的代号（22pt、v2）和扩展名（.docx）不算。
const englishWord = /(?<![A-Za-z0-9.])[A-Za-z]+(?:['’-][A-Za-z]+)*(?![A-Za-z0-9])/u;
const lowercaseStart = /^[a-z]/u;
// 只有首字母大写的词；全大写缩写和混合大小写的名称不算。
const capitalizedWord = /^(?:[A-Z][a-z]+|[A-Z][a-z]*(?:['’-][a-z]+)+)$/u;
// 句首不排除带数字的写法，“Line1:”这类标签同样算英文开头。
const openingToken = /\p{Script=Han}|(?<![A-Za-z0-9.])[A-Za-z]+(?:['’-][A-Za-z]+)*/u;

/** 中文句子里出现小写的英文词，或整句以英文词开头，多半是夹着术语的英文推理。 */
function readsAsEnglish(text: string): boolean {
  const words = text.match(new RegExp(englishWord.source, "gu")) ?? [];
  if (words.some((word) => lowercaseStart.test(word) && !units.has(word))) return true;
  const opening = openingToken.exec(text)?.[0] ?? "";
  return capitalizedWord.test(opening) && !officeNames.has(opening);
}

/** 宁可少显示也不混语言：中文句要过上面的检查且汉字占多数，英文句不能带汉字。 */
function sentenceLanguage(text: string): UiLocale | undefined {
  const bare = text.replace(quoted, " ");
  const framed = /[\p{Script=Han}A-Za-z]/u.test(bare) ? bare : text;
  const han = framed.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = framed.match(/[A-Za-z][A-Za-z'’-]*/gu)?.length ?? 0;
  if (han === 0) return words === 0 ? undefined : "en";
  // 一个英文词大致抵两个汉字。
  return han >= words * 2 && !readsAsEnglish(framed) ? "zh-CN" : undefined;
}

const SENTENCE_TAIL = 2_000;
// 连续这么多句都不是界面语言就不再往前找，避免停在很早以前的句子上。
const LANGUAGE_LOOKBACK = 8;
const SENTENCE_LIMIT = 120;
// 中文句末标点直接断句；英文句点要求后面是空白，避免切开小数和文件扩展名。
const sentenceBreak = /(?<=[。！？；])|(?<=[.!?])(?=\s)|\n+/u;
const completeSentence = /[。！？；.!?][”’"'）)】」』]*$/u;

/** 去掉代码块（含尚未闭合的）后取最近一个已经写完且可显示的句子；给了语言就只取该语言的。 */
export function latestSentence(text: string, locale?: UiLocale): string | undefined {
  const prose = text
    .split("```")
    .filter((_, index) => index % 2 === 0)
    .join("\n");
  const tail = prose.slice(-SENTENCE_TAIL);
  const endsLine = /\n\s*$/u.test(tail);
  const parts = tail.split(sentenceBreak);
  let otherLanguage = 0;
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = (parts[index] ?? "")
      .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/u, "")
      .replace(/\*\*/gu, "")
      .trim();
    if (part.length < 2) continue;
    // 只有最后一段可能还没写完；之前的分段都以标点或换行收住。
    if (index === parts.length - 1 && !endsLine && !completeSentence.test(part)) continue;
    if (!isSafeDisplayText(part) || internalTalk.some((pattern) => pattern.test(part))) continue;
    if (isFragment(part)) continue;
    if (locale === undefined || sentenceLanguage(part) === locale)
      return part.slice(0, SENTENCE_LIMIT);
    otherLanguage += 1;
    if (otherLanguage === LANGUAGE_LOOKBACK) break;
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

/**
 * 从最新的过程往回找第一条可显示的话；没有时返回 undefined，滚动行保留上一句。
 * 思考和中间说明的句子只显示界面语言的；正在思考而没有这样的句子时说「正在思考」，不退回更早的步骤。
 */
export function tickerText(
  process: readonly ConversationBlock[],
  t: Translate,
  locale: UiLocale,
): string | undefined {
  for (let index = process.length - 1; index >= 0; index -= 1) {
    const block = process[index];
    if (block === undefined) continue;
    if (block.type === "thinking" || block.type === "answer") {
      // 思考里正在写代码块时没有新句子可取，不让代码块之前的话一直挂着。
      const writingCode =
        block.type === "thinking" &&
        block.status === "running" &&
        block.text.split("```").length % 2 === 0;
      if (writingCode) return t("thinking");
      const sentence = latestSentence(block.text, locale);
      if (sentence !== undefined) return sentence;
      if (block.type === "thinking" && block.status === "running") return t("thinking");
    } else if (block.type === "tool") {
      const sentence = toolSentence(block, t);
      if (sentence !== undefined) return sentence;
    } else if (block.type === "milestone") {
      if (isSafeDisplayText(block.milestone.text)) return block.milestone.text;
    } else if (block.type === "signal") {
      if (block.signal === "thinking") return t("thinking");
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
