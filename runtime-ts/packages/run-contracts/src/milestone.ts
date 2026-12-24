/**
 * 「【节点】」约定的唯一解析规则：在线事件与历史消息读取共用，保证两处得到相同的正文和节点。
 * 只处理对外投影；Thread Context 与回传模型的原文不经过这里。
 */
import { createHash } from "node:crypto";

export const MILESTONE_MARKER = "【节点】";
const MILESTONE_MAX_LENGTH = 300;
// 紧跟引号或括号的标记是在提及这几个字，不是在报节点。
const MENTION_PREFIXES = new Set(["“", "‘", "「", "『", '"', "'", "（", "("]);
// 工具名、脚本名、路径与密钥样式命中任意一项，整条不当节点。
const UNFIT_MILESTONE = [
  /\/(?:workspace|resources|tmp|home|Users|history|thread-files)(?![A-Za-z0-9])|[A-Za-z]:\\/u,
  /[\w-]+\.(?:py|js|mjs|cjs|ts|sh|rb|ps1)(?![A-Za-z0-9])/iu,
  /[a-z]+_[a-z_]+|(?<![A-Za-z])(?:python3?|bash|pip|npm|openpyxl|pandas|libreoffice|soffice)(?![A-Za-z])/iu,
  /sk-[A-Za-z0-9_-]{8,}|Bearer\s+\S|[A-Za-z0-9+_-]{32,}/u,
  /(?:password|passwd|token|secret|api[_-]?key|密码|口令|密钥|令牌)\s*(?:[=:：]|是|为)/iu,
  /https?:\/\/\S*\?/iu,
  /```/u,
];

export interface MilestoneScan {
  /** 去掉标记后可直接对外展示的正文；节点句子仍在其中。 */
  readonly text: string;
  /** 本次扫描中写完整的节点。 */
  readonly milestones: readonly string[];
}

/** 流式逐段扫描一条模型回复；标记可以被任意切分，未确认前的前缀暂不放出。 */
export class MilestoneScanner {
  #pending = "";
  #line = "";
  #previous = "";
  #fence: string | undefined;
  #fenceLine = false;
  #inlineCode = false;
  #node: string | undefined;
  #text = "";
  #milestones: string[] = [];

  push(delta: string): MilestoneScan {
    for (const character of delta) this.#accept(character);
    return this.#take();
  }

  /** 一段回复结束：放出暂扣的字并结束正在写的节点。 */
  finish(): MilestoneScan {
    this.#releasePending();
    this.#closeNode();
    const result = this.#take();
    this.#resetLine();
    this.#fence = undefined;
    return result;
  }

  #take(): MilestoneScan {
    const result = { text: this.#text, milestones: this.#milestones };
    this.#text = "";
    this.#milestones = [];
    return result;
  }

  #accept(character: string): void {
    if (this.#pending !== "") {
      const candidate = this.#pending + character;
      if (MILESTONE_MARKER.startsWith(candidate)) {
        this.#pending = candidate;
        if (candidate === MILESTONE_MARKER) this.#open();
        return;
      }
      this.#releasePending();
    }
    if (character === MILESTONE_MARKER[0] && this.#markerAllowed()) this.#pending = character;
    else this.#literal(character);
  }

  #releasePending(): void {
    const held = this.#pending;
    this.#pending = "";
    for (const character of held) this.#literal(character);
  }

  #markerAllowed(): boolean {
    return (
      this.#fence === undefined &&
      !this.#fenceLine &&
      !this.#inlineCode &&
      !/^\s*>/u.test(this.#line) &&
      // 缩进代码块；缩进的列表项仍按正文处理。
      !/^(?: {4}|\t)(?!\s*(?:[-*+]|\d{1,2}[.)])\s)/u.test(this.#line) &&
      !MENTION_PREFIXES.has(this.#previous)
    );
  }

  #open(): void {
    this.#pending = "";
    this.#closeNode();
    // 同一行里标记前已有文字时换行，让相邻节点和说明分开显示。
    const content = this.#line
      .replace(/^\s*(?:(?:[-*+]|\d{1,2}[.)]|#{1,6})\s+)?(?:\*\*)?/u, "")
      .trim();
    if (content !== "") this.#literal("\n");
    this.#node = "";
    this.#previous = "";
  }

  #literal(character: string): void {
    this.#text += character;
    if (character === "\n") {
      this.#closeNode();
      this.#resetLine();
      return;
    }
    if (this.#node !== undefined) this.#node += character;
    this.#line += character;
    if (!this.#fenceLine && /^ {0,3}(?:```|~~~)$/u.test(this.#line)) {
      if (this.#fence === undefined) this.#fence = character;
      else if (this.#fence === character) this.#fence = undefined;
      this.#fenceLine = true;
      this.#inlineCode = false;
    } else if (character === "`" && this.#previous !== "`" && !this.#fenceLine) {
      if (this.#fence === undefined) this.#inlineCode = !this.#inlineCode;
    }
    this.#previous = character;
  }

  #resetLine(): void {
    this.#line = "";
    this.#previous = "";
    this.#fenceLine = false;
    this.#inlineCode = false;
  }

  #closeNode(): void {
    if (this.#node === undefined) return;
    const text = this.#node
      .trim()
      .replace(/^(?:\*\*|[:：])+|\*\*$/gu, "")
      .trim();
    this.#node = undefined;
    if (isMilestoneText(text)) this.#milestones.push(text);
  }
}

function isMilestoneText(text: string): boolean {
  return (
    text.length > 0 &&
    text.length <= MILESTONE_MAX_LENGTH &&
    !UNFIT_MILESTONE.some((pattern) => pattern.test(text))
  );
}

export function scanMilestones(text: string): MilestoneScan {
  const scanner = new MilestoneScanner();
  const head = scanner.push(text);
  const tail = scanner.finish();
  return {
    text: head.text + tail.text,
    milestones: [...head.milestones, ...tail.milestones],
  };
}

/** 同一运行内相同文字得到同一标识，使事件与历史消息可以互相对应并去重。 */
export function milestoneId(runId: string, text: string): string {
  return `ms_${createHash("sha256").update(`${runId}\0${text}`).digest("hex").slice(0, 32)}`;
}
