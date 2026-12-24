/**
 * 模型组织工具参数时的滚动行内容：只放出以句末标点收尾的纯中文句子。
 * 这是尽力而为的显示过滤，不是保密措施；一句里有任何英文、符号或敏感词就整句丢弃。
 */
const PREVIEW_INTERVAL_MS = 1_200;
const MIN_LENGTH = 6;
const MAX_LENGTH = 160;
const SAFE_SENTENCE = /^[\p{Script=Han}0-9 \u3000，。！？；：、（）《》【】「」『』“”‘’·—…％]+$/u;
const SENSITIVE_LINE =
  /password|passwd|pwd|token|secret|api[_-]?key|bearer|authorization|密码|口令|密钥|访问密匙|令牌|凭据|验证码/iu;
// 句末标点、换行、源码里的转义换行，以及字符串字面量的起始引号。
const BOUNDARY = /[。！？]|\n|\\[nrt]|(?<=(?:^|[([{=,:+])[ \t]*)(?:"{1,3}|'{1,3})/gmu;

type Cursor = { offset: number; lineStart: number; fenced: boolean };

export class ToolArgumentPreview {
  readonly #cursors = new Map<string, Cursor>();
  #lastPreviewAt = Number.NEGATIVE_INFINITY;
  #lastText: string | undefined;

  resetMessage(): void {
    this.#cursors.clear();
  }

  update(
    contentIndex: number,
    name: string,
    args: Readonly<Record<string, unknown>>,
    now = performance.now(),
  ): string | undefined {
    let latest: string | undefined;
    for (const [index, field] of bodyFields(name, args).entries()) {
      if (typeof field !== "string") continue;
      const key = `${contentIndex}/${index}`;
      const cursor = this.#cursors.get(key) ?? { offset: 0, lineStart: 0, fenced: false };
      this.#cursors.set(key, cursor);
      latest = scanSentences(field, cursor) ?? latest;
    }
    if (
      latest === undefined ||
      latest === this.#lastText ||
      now - this.#lastPreviewAt < PREVIEW_INTERVAL_MS
    )
      return undefined;
    this.#lastPreviewAt = now;
    this.#lastText = latest;
    return latest;
  }
}

/** 只读会写进文件的正文；其他工具的参数可能带收件人、查询条件等，不预览。 */
function bodyFields(name: string, args: Readonly<Record<string, unknown>>): readonly unknown[] {
  if (name === "write") return [args.content];
  if (name === "exec_command") return [args.cmd];
  if (name !== "edit" || !Array.isArray(args.edits)) return [];
  return args.edits.map((edit: unknown) =>
    edit !== null && typeof edit === "object" && "newText" in edit ? edit.newText : undefined,
  );
}

/** 游标只向前走，未写完的尾句留到下一次增量。 */
function scanSentences(text: string, cursor: Cursor): string | undefined {
  let latest: string | undefined;
  const boundaries = new RegExp(BOUNDARY);
  boundaries.lastIndex = cursor.offset;
  for (let match = boundaries.exec(text); match !== null; match = boundaries.exec(text)) {
    const start = cursor.offset;
    cursor.offset = boundaries.lastIndex;
    if (/^[。！？]$/u.test(match[0])) {
      const sentence = text
        .slice(start, cursor.offset)
        .replace(/^\s*(?:(?:#{1,6}|[-*+>]|\d{1,2}[.)、])[ \t]+)?/u, "")
        .replaceAll("**", "")
        .trim();
      if (
        !cursor.fenced &&
        sentence.length >= MIN_LENGTH &&
        sentence.length <= MAX_LENGTH &&
        /\p{Script=Han}/u.test(sentence) &&
        SAFE_SENTENCE.test(sentence) &&
        !/\d{8}/u.test(sentence) &&
        !SENSITIVE_LINE.test(text.slice(cursor.lineStart, cursor.offset))
      )
        latest = sentence;
    } else if (match[0] === "\n") {
      if (/^ {0,3}(?:```|~~~)/u.test(text.slice(cursor.lineStart, match.index)))
        cursor.fenced = !cursor.fenced;
      cursor.lineStart = cursor.offset;
    }
  }
  return latest;
}
