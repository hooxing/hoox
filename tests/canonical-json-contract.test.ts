import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));
const owner = "runtime-ts/packages/domain/src/canonical-json.ts";
const orderedProjections = new Set([
  // 配置导出为 YAML 提供根段落顺序；不是任意 JSON 值编码。
  "runtime-ts/packages/protocol/src/agent-configuration.ts:orderKeys",
  // 外部工具按 Schema 白名单递归投影，再调用公共编码。
  "runtime-ts/packages/domain/src/external-tool.ts:visit",
  // 轨迹快照按键确定引用路径，并给非 JSON 值加类型标签；最终由规范 JSON 编码。
  "runtime-ts/packages/trajectory/src/internal.ts:snapshotValue",
]);
const serializerName =
  /^(?:canonical(?:Json(?:Stringify)?|Stringify|Value|ProtocolValue|Revision|Digest)?|stable(?:Json(?:Stringify)?|Stringify|Value|Digest)|digest(?:Canonical|ProtocolValue))$/iu;

function* sources(directory: string): Iterable<string> {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory() && !["node_modules", "dist", "coverage"].includes(entry.name)) {
      yield* sources(path);
    } else if (entry.isFile() && /\.[cm]?tsx?$/u.test(entry.name)) {
      yield path;
    }
  }
}

function duplicateSerializers(text: string, file = "source.ts"): string[] {
  // 没有候选名称或键排序的文件不需要解析 AST。
  if (
    !/\b(?:canonical|stable|digest(?:Canonical|ProtocolValue))/iu.test(text) &&
    !(/\bObject\.(?:keys|entries)\s*\(/u.test(text) && /\.sort\s*\(/u.test(text))
  ) {
    return [];
  }
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const duplicates: string[] = [];
  function visit(node: ts.Node) {
    if (
      (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      const name = node.name.text;
      const body = ts.isFunctionDeclaration(node) ? node.body : node.initializer;
      if (body && (ts.isBlock(body) || ts.isArrowFunction(body) || ts.isFunctionExpression(body))) {
        if (serializerName.test(name)) {
          duplicates.push(name);
          return;
        }
        const implementation = body.getText(source);
        // 也识别改名后递归重建并排序 JSON 对象的实现；显式领域载荷投影不受影响。
        const recursivelySortsJson =
          new RegExp(`(?<!\\.)\\b${name.replace(/\$/gu, "\\$")}\\s*\\(`, "u").test(
            implementation,
          ) &&
          (/\bObject\.(?:keys|entries)\([^\n]*\)\s*\.sort\s*\(/u.test(implementation) ||
            (/\bJSON\.stringify\s*\(/u.test(implementation) &&
              /\bObject\.(?:keys|entries)\s*\(/u.test(implementation) &&
              /\.sort\s*\(/u.test(implementation)));
        if (recursivelySortsJson) duplicates.push(name);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return duplicates;
}

it("仅有 domain 负责规范 JSON 序列化和摘要", () => {
  const files = ["runtime-ts/packages", "runtime-ts/apps", "tests"].flatMap((directory) => [
    ...sources(directory),
  ]);
  expect(files).toContain(owner);
  expect(
    files
      .filter((file) => file !== owner)
      .flatMap((file) =>
        duplicateSerializers(readFileSync(join(root, file), "utf8"), file)
          .map((name) => `${file}:${name}`)
          .filter((entry) => !orderedProjections.has(entry)),
      ),
  ).toEqual([]);
}, 20_000);

it("拒绝改名的递归排序器和易复发的专用摘要入口", () => {
  expect(
    duplicateSerializers(`
    const order = (value) => Object.fromEntries(Object.entries(value).sort().map(([k, v]) => [k, order(v)]));
    function digestProtocolValue(value) { return hash(value); }
    function normalizeRequired(value) { return value.required.sort(); }
  `),
  ).toEqual(["order", "digestProtocolValue"]);
});
