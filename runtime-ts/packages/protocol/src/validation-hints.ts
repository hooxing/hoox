/** 请求字段校验提示。只处理字段名，不接触字段值。 */

/** 提示的措辞。服务端使用默认中文，命令行按界面语言传入自己的措辞。 */
export interface FieldWording {
  readonly invalidValue: string;
  readonly missing: string;
  readonly allowedValues: (values: readonly string[]) => string;
  readonly undeclared: (suggestion: string | undefined, known: readonly string[]) => string;
  readonly assertionNotObject: string;
  readonly assertionKinds: (kinds: readonly string[]) => string;
  readonly minimumScore: string;
  readonly unknownOperation: (alias: string | undefined) => string;
  readonly updateFieldsInChanges: string;
}

export const zhFieldWording: FieldWording = {
  invalidValue: "字段值无效",
  missing: "缺少必填项",
  allowedValues: (values) => `字段值无效，可用取值：${values.join("、")}`,
  undeclared: (suggestion, known) =>
    suggestion === undefined
      ? `包含未声明的字段${known.length ? `，可用字段：${known.join("、")}` : ""}`
      : `包含未声明的字段，是否想用 ${suggestion}`,
  assertionNotObject: "断言须为 JSON 对象",
  assertionKinds: (kinds) => `可用断言类型：${kinds.join("、")}`,
  minimumScore: "model_score 的 minimumScore 须为 0–1 的数字",
  unknownOperation: (alias) =>
    `字段值无效，${alias ? `是否想用 ${alias}；` : ""}可用取值：add、update、retire`,
  updateFieldsInChanges: "包含未声明的字段，update 要改的字段放在 changes 里",
};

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

function branches(value: unknown): Record<string, unknown>[] {
  if (typeof value !== "object" || value === null) return [];
  const node = value as Record<string, unknown>;
  const nested = [node.anyOf, node.oneOf, node.allOf].flatMap((list) =>
    Array.isArray(list) ? list.flatMap(branches) : [],
  );
  return [node, ...nested];
}

/** JSON Pointer 指向处的全部 Schema 节点；联合类型展开各分支。 */
function nodesAt(schema: unknown, path: string): Record<string, unknown>[] {
  let nodes = branches(schema);
  for (const segment of path.split("/").filter(Boolean))
    nodes = nodes.flatMap((node) =>
      branches(
        /^\d+$/u.test(segment)
          ? node.items
          : (node.properties as Record<string, unknown> | undefined)?.[segment],
      ),
    );
  return nodes;
}

export function declaredFields(schema: unknown, path: string): string[] {
  return [
    ...new Set(
      nodesAt(schema, path).flatMap((node) =>
        Object.keys((node.properties as object | undefined) ?? {}),
      ),
    ),
  ];
}

/** 字段只接受固定取值时给出清单；还接受其他值的字段返回 undefined。 */
export function allowedValuesMessage(
  schema: unknown,
  path: string,
  wording: FieldWording = zhFieldWording,
): string | undefined {
  const leaves = nodesAt(schema, path).filter((node) => !node.anyOf && !node.oneOf && !node.allOf);
  const values = leaves.map((node) =>
    Array.isArray(node.enum) ? node.enum : "const" in node ? [node.const] : undefined,
  );
  if (!leaves.length || values.includes(undefined)) return undefined;
  const message = wording.allowedValues([...new Set(values.flat().map(String))]);
  return message.length <= 500 ? message : undefined;
}

export function unknownFieldMessage(
  name: string,
  known: readonly string[],
  wording: FieldWording = zhFieldWording,
): string {
  const message = wording.undeclared(closest(name, known), known);
  return message.length <= 500 ? message : wording.undeclared(undefined, []);
}
