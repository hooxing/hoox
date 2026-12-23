/** 请求字段校验提示。只处理字段名，不接触字段值。 */

function distance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1)
      current[column] = Math.min(
        (current[column - 1] as number) + 1,
        (previous[column] as number) + 1,
        (previous[column - 1] as number) + (left[row - 1] === right[column - 1] ? 0 : 1),
      );
    previous = current;
  }
  return previous[right.length] as number;
}

function closest(name: string, known: readonly string[]): string | undefined {
  const wanted = name.toLowerCase();
  let best: { candidate: string; score: number } | undefined;
  for (const candidate of known) {
    const other = candidate.toLowerCase();
    const contained =
      Math.min(wanted.length, other.length) >= 4 &&
      (wanted.includes(other) || other.includes(wanted));
    const score = distance(wanted, other);
    if ((contained || score <= 2) && (best === undefined || score < best.score))
      best = { candidate, score };
  }
  return best?.candidate;
}

/** JSON Pointer 指向对象处声明过的字段名；联合类型取各分支的并集。 */
export function declaredFields(schema: unknown, path: string): string[] {
  let nodes: Record<string, unknown>[] = [];
  const expand = (value: unknown): Record<string, unknown>[] => {
    if (typeof value !== "object" || value === null) return [];
    const node = value as Record<string, unknown>;
    const branches = [node.anyOf, node.oneOf, node.allOf].flatMap((list) =>
      Array.isArray(list) ? list.flatMap(expand) : [],
    );
    return [node, ...branches];
  };
  nodes = expand(schema);
  for (const segment of path.split("/").filter(Boolean))
    nodes = nodes.flatMap((node) =>
      expand(
        /^\d+$/u.test(segment)
          ? node.items
          : (node.properties as Record<string, unknown> | undefined)?.[segment],
      ),
    );
  return [
    ...new Set(nodes.flatMap((node) => Object.keys((node.properties as object | undefined) ?? {}))),
  ];
}

export function unknownFieldMessage(name: string, known: readonly string[]): string {
  const suggestion = closest(name, known);
  if (suggestion !== undefined) return `包含未声明的字段，是否想用 ${suggestion}`;
  const message = `包含未声明的字段${known.length ? `，可用字段：${known.join("、")}` : ""}`;
  return message.length <= 500 ? message : "包含未声明的字段";
}
