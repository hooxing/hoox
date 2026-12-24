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
  /节点提示|(?:需要|不用|不必|可以|应该|应|再|先)写(?:一?[条个])?(?:进展|重要)?节点/u,
  /不(?:提|写|说|出现|提及)[^，。]{0,4}(?:工具|脚本)名|第一句直接/u,
];

export function isSafeDisplayText(text: string): boolean {
  return !unsafePatterns.some((pattern) => pattern.test(text));
}

// 英文为主的思考里常引用中文草稿和表格公式，截出来不成句。
const cellFormula = /(?<![A-Za-z0-9])\$?[A-Z]{1,3}\$?\d{1,5}\s*=|=\s*[A-Z]{2,}\(/u;
const openingQuote = /^[（(【[]?\s*["'“‘「『]/u;
const chineseEnd = /[。！？；][”’"'）)】」』]*$/u;
// 以分号收尾的是并列分句里的一截，单独显示不成话。
const sentenceEnd = /[。！？][”’"'）)】」』]*$/u;
// 整句是一段带分句的引文：照抄的条款、正文句子，保留。省略号结尾的是截断的草稿。
const quotedClause = /^["'“‘「『][^"“”「」『』]*，[^"“”「」『』]*(?<!\.\.|…)["'”’」』][.;]?$/u;

/** 只判断带汉字的句子：公式或赋值，以及去掉引号内容后不剩汉字的引文、文件名和列举。 */
function isFragment(text: string): boolean {
  if (!/\p{Script=Han}/u.test(text)) return false;
  if (cellFormula.test(text) || (text.includes("=") && !chineseEnd.test(text))) return true;
  if (!openingQuote.test(text) || chineseEnd.test(text) || quotedClause.test(text)) return false;
  return !/\p{Script=Han}/u.test(text.replace(quoted, " "));
}

// 数据罗列、算式和推演记号：7/2、d1→d4、A＝B、✓。
const notation = /[=＝→←⇒×÷✓✔✗✘|｜]|\d\s*\/\s*\d|…|\.\.\./u;
// 提纲和清单行的编号：第八章、（一）、二、3.、①、10月:。
const labelled =
  /^(?:第[一二三四五六七八九十\d]+[章节条]|[（(]?[一二三四五六七八九十\d]{1,3}[）)、.．]|[①-⑳]|[\w-]*\d[\w-]*\s*[月日周号]?\s*[:：])/u;

// 自问和口头语：不是进展，单独看也不成话。
const aside = /[？?][”’"'）)】」』]*$|^(?:嗯|哦|啊|等等|不对|不行)/u;

/** 引号或括号不配对，说明断句把一段引文切开了。 */
function isUnbalanced(text: string): boolean {
  const count = (pattern: RegExp) => text.match(pattern)?.length ?? 0;
  return (
    count(/"/gu) % 2 === 1 ||
    count(/'/gu) % 2 === 1 ||
    count(/[（(]/gu) !== count(/[）)]/gu) ||
    count(/[“‘「『《【]/gu) !== count(/[”’」』》】]/gu)
  );
}

/** 思考里的中文只认完整陈述句：以句末标点收尾、以汉字为主，不是提纲、数据、算式、自问或半截引文。 */
function isThoughtSentence(text: string): boolean {
  if (!sentenceEnd.test(text) || isUnbalanced(text)) return false;
  if ([notation, labelled, aside].some((pattern) => pattern.test(text))) return false;
  // 标准号、日期和英文名称按一个字计。
  const visible = text.replace(/[A-Za-z0-9./-]+/gu, "a").replace(/\s/gu, "");
  const han = visible.match(/\p{Script=Han}/gu)?.length ?? 0;
  return han >= 4 && han * 2 >= visible.length;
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
// 连续这么多句都不能显示就不再往前找，避免停在很早以前的句子上。
const SENTENCE_LOOKBACK = 8;
const SENTENCE_LIMIT = 120;
// 中文句末标点直接断句；英文句点要求后面是空白，避免切开小数和文件扩展名。
const sentenceBreak = /(?<=[。！？；])|(?<=[.!?])(?=\s)|\n+/u;
const completeSentence = /[。！？；.!?][”’"'）)】」』]*$/u;

/**
 * 去掉代码块（含尚未闭合的）后取最近一个已经写完且可显示的句子；给了语言就只取该语言的。
 * 思考（thought）里多是草稿和推演，中文句子另要成句。
 */
export function latestSentence(
  text: string,
  locale?: UiLocale,
  thought = false,
): string | undefined {
  const prose = text
    .split("```")
    .filter((_, index) => index % 2 === 0)
    .join("\n");
  const tail = prose.slice(-SENTENCE_TAIL);
  const endsLine = /\n\s*$/u.test(tail);
  const parts = tail.split(sentenceBreak);
  let skipped = 0;
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = (parts[index] ?? "")
      .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/u, "")
      .replace(/\*\*/gu, "")
      .trim();
    if (part.length < 2) continue;
    // 只有最后一段可能还没写完；之前的分段都以标点或换行收住。
    if (index === parts.length - 1 && !endsLine && !completeSentence.test(part)) continue;
    if (!isSafeDisplayText(part) || internalTalk.some((pattern) => pattern.test(part))) continue;
    if (
      !isFragment(part) &&
      (locale === undefined || sentenceLanguage(part) === locale) &&
      !(thought && locale === "zh-CN" && !isThoughtSentence(part))
    )
      return part.slice(0, SENTENCE_LIMIT);
    skipped += 1;
    if (skipped === SENTENCE_LOOKBACK) break;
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

/** 滚动行的一句话。没有新句子可换的等待阶段另带起始时间和正在做的事。 */
export type TickerLine = {
  readonly text: string;
  /** 这个阶段的开始时间，用来显示已用时。 */
  readonly since?: string;
  readonly note?: string;
};

const producing = new Set<ToolAction>(["command", "create", "write", "edit", "deliver"]);

/**
 * 清单里正在做的步骤；它完成后、下一步开始前没有当前步骤。
 * 模型可能做完几步才更新一次清单：之后执行过命令或写过文件、又写了节点时，
 * 清单里的步骤多半已经过时（outdated），不再采用。只查过资料的不算。
 */
function currentTodo(turn: readonly ConversationBlock[]): {
  readonly text?: string;
  readonly outdated: boolean;
} {
  const index = turn.findLastIndex((block) => block.type === "signal" && block.signal === "todo");
  const todo = turn[index];
  if (todo?.type !== "signal") return { outdated: false };
  const since = turn.slice(index + 1);
  if (
    since.some(
      (block) => block.type === "signal" && block.signal === "todoDone" && block.text === todo.text,
    )
  )
    return { outdated: false };
  const produced = since.findIndex(
    (block) => block.type === "tool" && block.status === "completed" && producing.has(block.action),
  );
  const outdated =
    produced >= 0 && since.slice(produced + 1).some((block) => block.type === "milestone");
  return outdated ? { outdated } : { text: todo.text, outdated };
}

/** 等待时补充已经发生的事实：清单当前步骤，没有清单时是最近做完的一次操作。 */
function waitingNote(
  turn: readonly ConversationBlock[],
  t: Translate,
  locale: UiLocale,
): string | undefined {
  const showable = (text: string) =>
    isSafeDisplayText(text) &&
    !internalTalk.some((pattern) => pattern.test(text)) &&
    sentenceLanguage(text) === locale;
  const todo = currentTodo(turn);
  if (todo.text !== undefined && showable(todo.text)) return todo.text.slice(0, SENTENCE_LIMIT);
  for (let index = turn.length - 1; index >= 0; index -= 1) {
    const block = turn[index];
    // 清单没跟上时，节点之前的操作也已经被节点概括，再往前说只会更旧。
    if (block?.type === "milestone" && todo.outdated) return undefined;
    if (block?.type !== "tool" || block.status !== "completed") continue;
    if (block.action === "search" || block.action === "fetch")
      return t("tickerLastStep", t("tickerWeb"));
    if (block.titleKey === "loadSkill" || block.titleKey === "loadNamedSkill")
      return t("tickerLastStep", t("tickerSkill"));
    if (block.action === "command") {
      // 没写用途的命令说不出做了什么，继续往前找。
      if (block.title !== undefined && showable(block.title))
        return t("tickerLastStep", block.title.slice(0, SENTENCE_LIMIT));
    } else if (block.action !== "other" && fileName(block.title) !== undefined) {
      return toolSentence(block, t);
    }
  }
  return undefined;
}

/**
 * 从最新的过程往回找第一条可显示的话；没有时返回 undefined，滚动行保留上一句。
 * 思考和中间说明的句子只显示界面语言的；正在思考而没有这样的句子时说「正在思考」，
 * 并附上 turn（整段回复）里已经发生的事实，不退回更早的句子。
 */
export function tickerText(
  process: readonly ConversationBlock[],
  t: Translate,
  locale: UiLocale,
  turn: readonly ConversationBlock[] = process,
): TickerLine | undefined {
  const waiting = (text: string, startedAt: string | undefined): TickerLine => {
    const note = waitingNote(turn, t, locale);
    return {
      text,
      ...(startedAt === undefined ? {} : { since: startedAt }),
      ...(note === undefined ? {} : { note }),
    };
  };
  for (let index = process.length - 1; index >= 0; index -= 1) {
    const block = process[index];
    if (block === undefined) continue;
    if (block.type === "thinking" || block.type === "answer") {
      // 思考里正在写代码块时没有新句子可取，不让代码块之前的话一直挂着。
      const writingCode =
        block.type === "thinking" &&
        block.status === "running" &&
        block.text.split("```").length % 2 === 0;
      const sentence = writingCode
        ? undefined
        : latestSentence(block.text, locale, block.type === "thinking");
      if (sentence !== undefined) return { text: sentence };
      if (block.type === "thinking" && block.status === "running")
        return waiting(t("thinking"), block.startedAt);
    } else if (block.type === "tool") {
      const sentence = toolSentence(block, t);
      if (sentence !== undefined)
        return {
          text: sentence,
          ...(block.status === "running" && block.startedAt !== undefined
            ? { since: block.startedAt }
            : {}),
        };
    } else if (block.type === "milestone") {
      if (isSafeDisplayText(block.milestone.text)) return { text: block.milestone.text };
    } else if (block.type === "signal") {
      if (block.signal === "thinking") return waiting(t("thinking"), block.startedAt);
      if (block.signal === "preparing")
        return waiting(runPhaseLabel(preparingPhases[block.text] ?? "working", t), block.startedAt);
      if (!isSafeDisplayText(block.text)) continue;
      if (block.signal === "writing")
        return { text: t("tickerWritingText", block.text.slice(0, SENTENCE_LIMIT)) };
      return { text: block.text };
    }
  }
  return undefined;
}
