import type { Milestone } from "./api.js";
import type { ConversationBlock } from "./event-view.js";
import { isSafeDisplayText } from "./ticker-text.js";

/** 时间轴上的一行：节点行带 milestone，其余是收着过程的滚动行。 */
export type TimelineRow = {
  /** 节点到达时沿用当前滚动行的 key，展开状态与焦点随之保留。 */
  readonly key: string;
  readonly milestone?: Milestone;
  readonly process: readonly ConversationBlock[];
};

export type TimelineItem =
  | { readonly type: "rows"; readonly key: string; readonly rows: readonly TimelineRow[] }
  | {
      readonly type: "answer";
      readonly block: Extract<ConversationBlock, { type: "answer" }>;
    };

export type TimelineOptions = {
  readonly level: "milestones" | "result";
  /** 当前段仍在运行：末尾的正文还可能只是中间说明。 */
  readonly live: boolean;
  /** 被追加输入切开的前半段：还不是回复，做过事就整段收进过程。 */
  readonly partial?: boolean;
  /** 持久消息标明这段做过事；重新执行后读不到早先的过程事件，只能靠它判断。 */
  readonly worked?: boolean;
};

/** 模型写在中间的长内容直接显示，避免正经内容被收进一行。 */
export function isSubstantialText(text: string): boolean {
  return (
    text.length > 300 ||
    /^#{1,6}\s/mu.test(text) ||
    /^\s*\|?\s*:?-{3,}:?\s*\|[\s:|-]*$/mu.test(text)
  );
}

/** 还没有任何工具或节点时，超过这个长度的正文按直接回答处理。 */
const DIRECT_ANSWER_LENGTH = 120;

/** 展开面板里能看到的内容与详细档一致，不含只供滚动行使用的提示。 */
export function panelBlocks(process: readonly ConversationBlock[]): readonly ConversationBlock[] {
  return process.filter((block) => block.type !== "signal" && block.type !== "finalization");
}

function withoutLines(text: string, lines: ReadonlySet<string>): string {
  if (lines.size === 0) return text;
  const source = text.split("\n");
  const kept = source.filter((line) => !lines.has(line.trim()));
  return kept.length === source.length ? text : kept.join("\n").trim();
}

/**
 * 清单每完成一步补一个节点；这一步里模型自己写过节点时不补。
 * 只看之前的内容，已经显示的节点不会因为后来的事件消失。
 */
function withTodoMilestones(blocks: readonly ConversationBlock[]): readonly ConversationBlock[] {
  let reported = false;
  let adding = false;
  return blocks.map((block, index) => {
    if (block.type === "milestone") reported = true;
    if (block.type !== "signal" || block.signal !== "todoDone") return block;
    const previous = blocks[index - 1];
    // 同一次清单更新里完成的几步一起判断。
    if (previous?.type !== "signal" || previous.signal !== "todoDone") {
      adding = !reported;
      reported = false;
    }
    return adding && isSafeDisplayText(block.text)
      ? { id: block.id, type: "milestone", milestone: { id: block.id, text: block.text } }
      : block;
  });
}

/**
 * 把按时间排列的对话块收成时间轴。最终回复、长内容与停止说明始终单独列出；
 * 其余过程按节点分段。
 */
export function buildTimeline(
  blocks: readonly ConversationBlock[],
  { level, live, partial = false, worked = false }: TimelineOptions,
): readonly TimelineItem[] {
  const source = level === "milestones" ? withTodoMilestones(blocks) : blocks;

  const nodeLines = new Set(
    source.flatMap((block) => (block.type === "milestone" ? [block.milestone.text] : [])),
  );
  const marker = source.findLastIndex(
    (block) =>
      block.type === "finalization" &&
      (block.status === "committed" || (block.status === "started" && live)),
  );
  // 节点事件在它的正文行之后到达，判断“后面还有没有过程”时不能算进这类节点。
  const isProcess = (block: ConversationBlock, answer: string) =>
    block.type === "thinking" ||
    block.type === "tool" ||
    (block.type === "signal" && (block.signal === "preparing" || block.signal === "writing")) ||
    (block.type === "milestone" && !answer.includes(block.milestone.text));

  const folded =
    partial &&
    (worked || source.some((block) => block.type === "tool" || block.type === "milestone"));
  let acted = false;
  const visible = new Set<number>();
  source.forEach((block, index) => {
    if (block.type === "tool" || block.type === "milestone") acted = true;
    if (block.type !== "answer") return;
    // 最终答复标志之前的正文都是过程，即使后面没有别的调用。
    const trailing =
      !(index < marker) && !source.slice(index + 1).some((next) => isProcess(next, block.text));
    if (
      block.noticeCode !== undefined ||
      block.id.startsWith("runtime-terminal-fallback-") ||
      (marker >= 0 && index > marker) ||
      isSubstantialText(block.text) ||
      (!folded && trailing && (!live || (!acted && block.text.length > DIRECT_ANSWER_LENGTH)))
    ) {
      visible.add(index);
    }
  });

  // 结束后一定要有回复：最终正文后面还跟着交付等调用时，把最后一段正文提到末尾。
  let promoted: number | undefined;
  if (!live && !folded) {
    const lastAnswer = source.findLastIndex((block) => block.type === "answer");
    if (lastAnswer >= 0 && ![...visible].some((index) => index >= lastAnswer)) {
      promoted = lastAnswer;
    }
  }

  const finalTexts = new Set(
    source.flatMap((block, index) =>
      block.type === "answer" && (visible.has(index) || index === promoted)
        ? [block.text.trim()]
        : [],
    ),
  );

  const items: TimelineItem[] = [];
  let rows: TimelineRow[] = [];
  let pending: ConversationBlock[] = [];
  const flushFold = () => {
    const [first] = pending;
    if (first !== undefined && (live || panelBlocks(pending).length > 0)) {
      rows.push({ key: first.id, process: pending });
    }
    pending = [];
  };
  const flushRows = () => {
    const [first] = rows;
    if (first !== undefined) items.push({ type: "rows", key: `rows-${first.key}`, rows });
    rows = [];
  };
  const answerItem = (block: Extract<ConversationBlock, { type: "answer" }>) => {
    // 只写了节点就结束时保留原文，否则最终回复会是空的。
    const stripped = withoutLines(block.text, nodeLines);
    items.push({
      type: "answer",
      block: stripped.length > 0 && stripped !== block.text ? { ...block, text: stripped } : block,
    });
  };

  source.forEach((block, index) => {
    if (block.type === "finalization" || index === promoted) return;
    if (block.type === "answer") {
      if (visible.has(index)) {
        flushFold();
        flushRows();
        answerItem(block);
        return;
      }
      const stripped = withoutLines(block.text, nodeLines);
      if (stripped.length > 0) pending.push({ ...block, text: stripped });
      return;
    }
    if (block.type === "milestone") {
      // 节点就是最终回复本身时，不再重复成一行。
      if (finalTexts.has(block.milestone.text)) return;
      if (level === "result") {
        pending.push(block);
        return;
      }
      // 正在组织的工具调用属于节点之后，留在新的一行里继续提示。
      const last = pending.at(-1);
      const preparing = last?.type === "signal" && last.signal === "preparing" ? last : undefined;
      if (preparing) pending.pop();
      rows.push({
        key: pending[0]?.id ?? block.id,
        milestone: block.milestone,
        process: pending,
      });
      pending = preparing ? [preparing] : [];
      return;
    }
    pending.push(block);
  });
  flushFold();
  flushRows();
  const final = promoted === undefined ? undefined : source[promoted];
  if (final?.type === "answer") answerItem(final);
  return items;
}
