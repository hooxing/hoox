/**
 * Runtime 追加到最新 user turn 的附件事实段的唯一定义：标题、段定位与 `文件地址` 行解析。
 * 写入端（Resource 追加事实）与所有读取端（模型投影、资源引用恢复、历史剥离、Worker 探测）都必须经过这里，
 * 不得再写该标题的正则或字面量。
 */

/** 现行标题；只由写入端生成。 */
export const ATTACHMENT_FACT_HEADING = "用户在本轮提供的文件";
/** 旧标题只读不写：历史 user turn 仍用它，读取时必须与现行标题一样定位最后一个段。 */
export const LEGACY_ATTACHMENT_FACT_HEADING = "用户在本轮上传的文件";
export const ATTACHMENT_FACT_MARKER = `\n\n# ${ATTACHMENT_FACT_HEADING}\n`;
export const LEGACY_ATTACHMENT_FACT_MARKER = `\n\n# ${LEGACY_ATTACHMENT_FACT_HEADING}\n`;

const FILE_ADDRESS_PATTERN = /^\/resources\/([^/]+)\/([^/]+)\/[^/]+$/u;

export interface AttachmentFileAddress {
  /** 完整路径，即 `文件地址` 原值。 */
  readonly path: string;
  readonly resourceId: string;
  readonly versionId: string;
}

export interface AttachmentFactSection {
  /** 段标题起点（含前导空行）。 */
  readonly start: number;
  /** 第一条事实行的起点。 */
  readonly factsStart: number;
  /** 严格策略下段的结束位置（不含）；宽松策略读到文本末尾，此值等于文本长度。 */
  readonly end: number;
  /** 按出现顺序排列的合法 `文件地址`；去重由调用方按各自的身份规则决定。 */
  readonly facts: readonly AttachmentFileAddress[];
}

/**
 * 严格：段必须紧接在 `at` 处开始，段内每一行都必须是合法事实，任一行非法则返回 `undefined`（调用方保留原文）。
 *   用于模型可见投影：不能把部分可信的事实当作完整的文件清单发给模型。
 * 宽松：取文本中最后一个段（现行或旧标题），忽略空行、坏 JSON 与不合法地址，读到文本末尾。
 *   用于恢复资源引用与历史剥离：旧数据或被改写的行不应让整个引用失效。
 *   `listItemsOnly` 为真时只接受以 `- ` 精确开头的列表项（Worker 探测的 fail-closed 门槛），
 *   非列表行不进入 `facts`；其余规则与宽松策略相同。
 */
export type AttachmentFactParseStrategy =
  | { readonly kind: "strict"; readonly at: number }
  | { readonly kind: "lenient"; readonly listItemsOnly?: boolean };

export function parseAttachmentFactSection(
  prompt: string,
  strategy: AttachmentFactParseStrategy,
): AttachmentFactSection | undefined {
  return strategy.kind === "strict"
    ? parseStrictSection(prompt, strategy.at)
    : parseLenientSection(prompt, strategy.listItemsOnly === true);
}

/** 解析单个事实 JSON 的 `文件地址`；非对象、缺字段或路径形状不符都返回 `undefined`。 */
export function parseAttachmentFileAddress(path: string): AttachmentFileAddress | undefined {
  const match = FILE_ADDRESS_PATTERN.exec(path);
  if (match === null) return undefined;
  const resourceId = match[1];
  const versionId = match[2];
  if (resourceId === undefined || versionId === undefined) return undefined;
  return { path, resourceId, versionId };
}

function parseStrictSection(prompt: string, at: number): AttachmentFactSection | undefined {
  const marker = [ATTACHMENT_FACT_MARKER, LEGACY_ATTACHMENT_FACT_MARKER].find((candidate) =>
    prompt.startsWith(candidate, at),
  );
  if (marker === undefined) return undefined;
  const factsStart = at + marker.length;
  // 与旧实现一致：至少一行，且每行以 `- ` 开头、内容非空；遇到第一个非事实行即结束段。
  const lines = /(?:- [^\n]+(?:\n|$))+/uy;
  lines.lastIndex = factsStart;
  const block = lines.exec(prompt)?.[0];
  if (block === undefined) return undefined;
  const facts: AttachmentFileAddress[] = [];
  for (const line of block.trimEnd().split("\n")) {
    const address = addressOfFactLine(line.slice(2));
    if (address === undefined) return undefined;
    facts.push(address);
  }
  return Object.freeze({
    start: at,
    factsStart,
    end: factsStart + block.length,
    facts: Object.freeze(facts),
  });
}

function parseLenientSection(
  prompt: string,
  listItemsOnly: boolean,
): AttachmentFactSection | undefined {
  const currentIndex = prompt.lastIndexOf(ATTACHMENT_FACT_MARKER);
  const legacyIndex = prompt.lastIndexOf(LEGACY_ATTACHMENT_FACT_MARKER);
  if (currentIndex < 0 && legacyIndex < 0) return undefined;
  const start = currentIndex >= legacyIndex ? currentIndex : legacyIndex;
  const marker =
    currentIndex >= legacyIndex ? ATTACHMENT_FACT_MARKER : LEGACY_ATTACHMENT_FACT_MARKER;
  const factsStart = start + marker.length;
  const facts: AttachmentFileAddress[] = [];
  for (const line of prompt.slice(factsStart).split(/\r?\n/u)) {
    if (listItemsOnly) {
      // 不去除首尾空白：与只接受 `- ` 精确前缀的 Worker 旧门槛逐字节等价。
      if (!line.startsWith("- ")) continue;
      const address = addressOfFactLine(line.slice(2));
      if (address !== undefined) facts.push(address);
      continue;
    }
    const encoded = line.replace(/^\s*-\s*/u, "").trim();
    if (encoded.length === 0) continue;
    const address = addressOfFactLine(encoded);
    if (address !== undefined) facts.push(address);
  }
  return Object.freeze({
    start,
    factsStart,
    end: prompt.length,
    facts: Object.freeze(facts),
  });
}

/** 返回 `undefined` 表示该行不是合法事实：严格策略据此整体拒绝，宽松策略据此跳过该行。 */
function addressOfFactLine(json: string): AttachmentFileAddress | undefined {
  let fact: unknown;
  try {
    fact = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof fact !== "object" || fact === null) return undefined;
  const path = (fact as { readonly 文件地址?: unknown }).文件地址;
  return typeof path === "string" ? parseAttachmentFileAddress(path) : undefined;
}
