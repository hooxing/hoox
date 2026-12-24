import { IncrementalMarkdownParser, type PositionedBlock } from "@hoox/vendor-deepseek-markdown";
import type { Link, PhrasingContent, Root, RootContent, Text } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { remarkCjkEmphasis } from "./remark-cjk-emphasis.js";

// GFM autolink literal 只截断空白与部分 ASCII 标点，遇到中文/全角标点时会吞入后续文字。
const CJK_PUNCTUATION_PATTERN =
  /[\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65\u2014\u2018\u2019\u201c\u201d\u2026]/u;
const BARE_URL_CANDIDATE_PATTERN = /(?:https?:\/\/|www\.)[^\s<]+/giu;
const VALID_AUTOLINK_HOST_PATTERN = /^(?:https?:\/\/|www\.)[^\s/?#:]*\.[^\s/?#:]+/iu;
const TRAILING_ASCII_PUNCT_PATTERN = /[?!.,:*_~]$/u;

function countChar(value: string, target: string): number {
  let count = 0;
  for (const ch of value) {
    if (ch === target) count += 1;
  }
  return count;
}

function splitSingleBareUrl(raw: string): { readonly urlText?: string; readonly rest: string } {
  const cjkMatch = CJK_PUNCTUATION_PATTERN.exec(raw);
  const cut = cjkMatch === null ? raw.length : cjkMatch.index;
  let candidate = raw.slice(0, cut);
  let rest = raw.slice(cut);

  while (candidate.length > 0) {
    if (TRAILING_ASCII_PUNCT_PATTERN.test(candidate)) {
      rest = `${candidate.slice(-1)}${rest}`;
      candidate = candidate.slice(0, -1);
      continue;
    }
    if (candidate.endsWith(")") && countChar(candidate, ")") > countChar(candidate, "(")) {
      rest = `)${rest}`;
      candidate = candidate.slice(0, -1);
      continue;
    }
    if (candidate.endsWith("]") && countChar(candidate, "]") > countChar(candidate, "[")) {
      rest = `]${rest}`;
      candidate = candidate.slice(0, -1);
      continue;
    }
    break;
  }

  if (!VALID_AUTOLINK_HOST_PATTERN.test(candidate)) {
    return { rest: raw };
  }
  return { urlText: candidate, rest };
}

function makeAutolinkNode(urlText: string): Link {
  const url = /^www\./iu.test(urlText) ? `http://${urlText}` : urlText;
  const label: Text = { type: "text", value: urlText };
  return { type: "link", title: null, url, children: [label] };
}

function splitBareAutolinkText(raw: string): readonly PhrasingContent[] | undefined {
  if (!CJK_PUNCTUATION_PATTERN.test(raw)) return undefined;
  const output: PhrasingContent[] = [];
  let cursor = 0;

  while (cursor < raw.length) {
    BARE_URL_CANDIDATE_PATTERN.lastIndex = cursor;
    const match = BARE_URL_CANDIDATE_PATTERN.exec(raw);
    if (match === null) {
      output.push({ type: "text", value: raw.slice(cursor) });
      break;
    }
    if (match.index > cursor) {
      output.push({ type: "text", value: raw.slice(cursor, match.index) });
    }
    const { urlText, rest } = splitSingleBareUrl(match[0]);
    if (urlText === undefined) {
      // 无有效域名时退回纯文本，跳过触发截断的前缀避免死循环。
      const cjkIndex = match[0].search(CJK_PUNCTUATION_PATTERN);
      const advance = cjkIndex < 0 ? match[0].length : cjkIndex + 1;
      output.push({ type: "text", value: raw.slice(match.index, match.index + advance) });
      cursor = match.index + advance;
      continue;
    }
    output.push(makeAutolinkNode(urlText));
    cursor = match.index + match[0].length - rest.length;
  }

  // 合并相邻纯文本节点，保持 AST 整洁。
  const merged: PhrasingContent[] = [];
  for (const node of output) {
    const prev = merged.at(-1);
    if (node.type === "text" && prev?.type === "text") {
      prev.value += node.value;
    } else {
      merged.push(node);
    }
  }
  return merged;
}

function isBareGfmAutolink(node: Link): string | undefined {
  if (node.title !== null && node.title !== undefined) return undefined;
  if (node.children.length !== 1) return undefined;
  const child = node.children[0];
  if (child?.type !== "text") return undefined;
  const raw = child.value;
  if (!/^(?:https?:\/\/|www\.)/iu.test(raw)) return undefined;
  const expectedUrl = /^www\./iu.test(raw) ? `http://${raw}` : raw;
  if (node.url !== expectedUrl) return undefined;
  // 显式 `[url](url)` 与 `<url>` 由 parser 生成且带起止定界符偏移；
  // `mdast-util-gfm-autolink-literal` 在中文标点后合成的裸链接无 position，需一并处理。
  const linkStart = node.position?.start.offset;
  const linkEnd = node.position?.end.offset;
  const childStart = child.position?.start.offset;
  const childEnd = child.position?.end.offset;
  if (
    linkStart !== undefined &&
    linkEnd !== undefined &&
    childStart !== undefined &&
    childEnd !== undefined &&
    (linkStart !== childStart || linkEnd !== childEnd)
  ) {
    return undefined;
  }
  return raw;
}

function visitAndTrimAutolinks(node: { readonly type: string; children?: unknown[] }): void {
  if (!Array.isArray(node.children)) return;
  const nextChildren: unknown[] = [];
  let changed = false;
  for (const rawChild of node.children) {
    const child = rawChild as { readonly type: string; children?: unknown[] };
    if (child.type === "link") {
      const bareText = isBareGfmAutolink(child as Link);
      if (bareText !== undefined) {
        const replacement = splitBareAutolinkText(bareText);
        if (replacement !== undefined) {
          nextChildren.push(...replacement);
          changed = true;
          continue;
        }
      }
      nextChildren.push(child);
      continue;
    }
    visitAndTrimAutolinks(child);
    nextChildren.push(child);
  }
  if (changed) {
    node.children = nextChildren;
  }
}

/** 裁剪 GFM 裸 URL 自动链接末尾误吞的中文/全角标点及后续文本，并保留后续独立裸 URL。 */
export function remarkTrimCjkAutolinks() {
  return (tree: Root) => {
    visitAndTrimAutolinks(tree);
  };
}

// CommonMark 的定界规则会让紧贴中文标点的 ** 失效；流式与整段渲染必须用同一套扩展。
const grammar = unified().use(remarkParse).use(remarkGfm).use(remarkCjkEmphasis);
export function parseMarkdown(text: string): Root {
  const tree = grammar.parse(text);
  visitAndTrimAutolinks(tree);
  return tree;
}

function hasGlobalReferences(node: {
  readonly type: string;
  readonly children?: readonly unknown[];
}): boolean {
  if (
    [
      "definition",
      "footnoteDefinition",
      "footnoteReference",
      "linkReference",
      "imageReference",
    ].includes(node.type)
  )
    return true;
  return node.children?.some((child) => hasGlobalReferences(child as RootContent)) ?? false;
}

export class MarkdownStream {
  private readonly parser = new IncrementalMarkdownParser(parseMarkdown);
  private globalReferences = false;
  private previous = "";
  private checkedFrozen = 0;

  update(text: string, streaming: boolean): readonly PositionedBlock[] | undefined {
    if (!text.startsWith(this.previous)) {
      this.globalReferences = false;
      this.checkedFrozen = 0;
    }
    this.previous = text;
    if (!streaming) {
      const root = parseMarkdown(text);
      return hasGlobalReferences(root)
        ? undefined
        : root.children.map((node, index) => ({ node, key: node.position?.start.offset ?? index }));
    }
    if (this.globalReferences) return undefined;
    const frame = this.parser.update(text);
    this.globalReferences = [...frame.frozen.slice(this.checkedFrozen), ...frame.tail].some(
      (block) => hasGlobalReferences(block.node),
    );
    this.checkedFrozen = frame.frozen.length;
    return this.globalReferences ? undefined : [...frame.frozen, ...frame.tail];
  }
}
