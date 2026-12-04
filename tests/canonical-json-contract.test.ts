import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));
const owner = "runtime-ts/packages/domain/src/canonical-json.ts";
const orderedProjections = [
  // 配置导出为 YAML 提供根段落顺序；不是任意 JSON 值编码。
  "runtime-ts/packages/protocol/src/agent-configuration.ts:orderKeys",
  // 外部工具按 Schema 白名单递归投影，再调用公共编码。
  "runtime-ts/packages/domain/src/external-tool.ts:visit",
  // 轨迹快照按键确定引用路径，并给非 JSON 值加类型标签；最终由规范 JSON 编码。
  "runtime-ts/packages/trajectory/src/internal.ts:snapshotValue",
];
const byteProtocols = [
  // 固定字段原像继续验证已提交的命令和 Skill 快照；对象的调用方不能控制字段顺序。
  "runtime-ts/packages/artifact/src/simple-delivery.ts:publish:commandDigest",
  "runtime-ts/packages/persistence/src/pg-resource-library.ts:promotionRequestDigest",
  "runtime-ts/packages/skill/src/runtime.ts:digestRunSkillSnapshot",
  // 签名绑定线上载荷或 JWT 的传输字节，不是结构化内容指纹。
  "runtime-ts/apps/api/src/cursor.ts:encode:signature",
  "runtime-ts/packages/resource/src/cursor.ts:encode:signature",
  "runtime-ts/packages/resource/src/resource-filesystem.ts:issue",
  "runtime-ts/packages/resource/src/resource-filesystem.ts:issueHostVolume",
  "runtime-ts/packages/resource/src/resource-filesystem.ts:issueScopedHostVolume",
  "runtime-ts/packages/identity/src/production-jwt-auth.test.ts:sign:signature",
  "runtime-ts/packages/identity/src/production-jwt-auth.test.ts:signature",
  "tests/integration/postgres-cli.integration.test.ts:credential",
  "runtime-ts/packages/tool-router/src/http-external-tool.ts:invoke:bodyDigest",
  "runtime-ts/packages/tool-router/src/http-external-tool.ts:invoke:signature",
  // 文件、轨迹 Blob、固定 Tool Receipt 的摘要验证实际持久化字节。
  "runtime-ts/packages/persistence/src/pg-skill-filesystem.ts:readMarketMetadata:digest",
  "runtime-ts/packages/persistence/src/run-trajectory-store.ts:persist:sha256",
  "runtime-ts/packages/persistence/src/thread-context.ts:persist:sha256",
  "runtime-ts/packages/pi-adapter/src/rollout-recovery.ts:recoverToolObservation:receiptSha256",
  "runtime-ts/packages/skill/src/publishing-package.ts:validateSkillPublicationPackage:packageDigest",
  // 模拟以上字节协议以及历史 Skill 快照。
  "runtime-ts/apps/api/src/resource-filesystem-http.test.ts:appFixture:metadataDigest",
  "runtime-ts/packages/persistence/src/pg-memory-ingestion.test.ts:query:body_sha256",
  "runtime-ts/packages/skill/src/runtime.test.ts:legacyDigest",
];
const serializerName =
  /^(?:canonical(?:Json(?:Stringify)?|Stringify|Value|ProtocolValue|Revision|Digest)?|stable(?:Json(?:Stringify)?|Stringify|Value|Digest)|digest(?:Canonical|ProtocolValue))$/iu;
const hashName = /^(?:digest|sha(?:256|512)(?:Hex|Bytes)?|hash(?:String|Text|Bytes|Hex)?)$/iu;

const ignoredDirectories = new Set([
  ".git",
  ".agents",
  ".tmp",
  ".next",
  ".turbo",
  "node_modules",
  "dist",
  "coverage",
  "third_party",
]);

function* sources(directory = ""): Iterable<string> {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = directory === "" ? entry.name : `${directory}/${entry.name}`;
    if (
      entry.isDirectory() &&
      !ignoredDirectories.has(entry.name) &&
      path !== "runtime-ts/vendor"
    ) {
      yield* sources(path);
    } else if (entry.isFile() && /\.[cm]?[jt]sx?$/u.test(entry.name)) {
      yield path;
    }
  }
}

function memberName(node: ts.Node | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
    return node.argumentExpression.text;
  return undefined;
}

function scopeName(node: ts.Node): string | undefined {
  if (!ts.isFunctionLike(node)) return undefined;
  return (
    memberName(node.name) ??
    (ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent)
      ? memberName(node.parent.name)
      : undefined)
  );
}

function hashSite(node: ts.CallExpression): string {
  let binding: string | undefined;
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (
      binding === undefined &&
      (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent))
    )
      binding = memberName(parent.name);
    const scope = scopeName(parent);
    if (scope !== undefined) return binding === undefined ? scope : `${scope}:${binding}`;
  }
  return binding ?? "<module>";
}

function duplicateSerializers(text: string, file = "source.ts"): string[] {
  // 候选框定后才解析 AST；普通 JSON 传输和不含排序的无关文件无需完整扫描。
  const checkHash =
    /\bstringify\b/u.test(text) &&
    /\b(?:createHash|createHmac|digest\w*|sha256\w*|sha512\w*|hash\w*)\b/iu.test(text);
  if (
    !checkHash &&
    !/\b(?:canonical|stable|digest(?:Canonical|ProtocolValue))/iu.test(text) &&
    !(/\bObject\.(?:keys|entries)\s*\(/u.test(text) && /\.sort\s*\(/u.test(text))
  )
    return [];

  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const violations: string[] = [];
  const calls: ts.CallExpression[] = [];
  const bindings = new Map<ts.Node, Map<string, ts.Expression[]>>();
  const stringifiers = new Set<ts.Node>();
  const hashHelpers = new Set<string>();
  const hashFactories = new Set(["createHash", "createHmac"]);

  function nearestScope(node: ts.Node): ts.Node {
    for (let parent = node.parent; parent !== undefined; parent = parent.parent)
      if (ts.isFunctionLike(parent)) return parent;
    return source;
  }
  function bind(node: ts.Node, name: string, value: ts.Expression) {
    const scope = nearestScope(node);
    let local = bindings.get(scope);
    if (local === undefined) {
      local = new Map();
      bindings.set(scope, local);
    }
    const values = local.get(name);
    if (values === undefined) local.set(name, [value]);
    else values.push(value);
  }
  function related(
    node: ts.Node,
    matches: (candidate: ts.Node) => boolean,
    seen = new Set<ts.Node>(),
  ): boolean {
    if (seen.has(node)) return false;
    seen.add(node);
    if (matches(node)) return true;
    if (ts.isIdentifier(node)) {
      for (let scope = nearestScope(node); ; ) {
        const values = bindings.get(scope)?.get(node.text);
        if (values !== undefined) return values.some((value) => related(value, matches, seen));
        if (scope === source) break;
        scope = nearestScope(scope);
      }
    }
    return ts.forEachChild(node, (child) => related(child, matches, seen) || undefined) === true;
  }
  function isStringify(node: ts.Node): boolean {
    return (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "JSON" &&
      memberName(node) === "stringify"
    );
  }
  function returnsStringify(node: ts.Node): boolean {
    if (ts.isCallExpression(node) && related(node.expression, isStringify)) return true;
    const name = ts.isCallExpression(node) ? memberName(node.expression) : undefined;
    return name !== undefined && [...stringifiers].some((fn) => scopeName(fn) === name);
  }

  function visit(node: ts.Node) {
    const name = scopeName(node);
    if (name !== undefined && ts.isFunctionLike(node) && "body" in node && node.body) {
      const implementation = (node.body as ts.Node).getText(source);
      const recursivelySortsJson =
        new RegExp(`(?<![.\\w$])${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\s*\\(`, "u").test(
          implementation,
        ) &&
        (/\bObject\.(?:keys|entries)\([^\n]*\)\s*\.sort\s*\(/u.test(implementation) ||
          (/\bJSON\.stringify\s*\(/u.test(implementation) &&
            /\bObject\.(?:keys|entries)\s*\(/u.test(implementation) &&
            /\.sort\s*\(/u.test(implementation)));
      if (serializerName.test(name) || recursivelySortsJson) violations.push(name);
    }
    if (checkHash) {
      if (
        ts.isImportSpecifier(node) &&
        node.propertyName &&
        hashFactories.has(node.propertyName.text)
      )
        hashFactories.add(node.name.text);
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
        bind(node, node.name.text, node.initializer);
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(node.left)
      )
        bind(node, node.left.text, node.right);
      if (ts.isCallExpression(node)) calls.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);

  for (const call of calls) {
    const scope = nearestScope(call);
    const name = scopeName(scope);
    if (name === undefined) continue;
    if (related(call.expression, isStringify)) {
      if (ts.isReturnStatement(call.parent) || ts.isArrowFunction(call.parent))
        stringifiers.add(scope);
    }
    if (hashFactories.has(memberName(call.expression) ?? "")) hashHelpers.add(name);
  }
  for (const call of calls) {
    const name = memberName(call.expression);
    const receiver =
      ts.isPropertyAccessExpression(call.expression) ||
      ts.isElementAccessExpression(call.expression)
        ? call.expression.expression
        : undefined;
    const hashUpdate =
      name === "update" &&
      receiver !== undefined &&
      related(
        receiver,
        (node) => ts.isCallExpression(node) && hashFactories.has(memberName(node.expression) ?? ""),
      );
    if (
      (hashUpdate || (name !== undefined && (hashHelpers.has(name) || hashName.test(name)))) &&
      call.arguments.some((argument) => related(argument, returnsStringify))
    ) {
      violations.push(hashSite(call));
    }
  }
  return violations;
}

it("仅有 domain 负责规范 JSON 序列化和摘要", () => {
  const files = [...sources()];
  expect(files).toContain(owner);
  const found = files
    .filter((file) => file !== owner)
    .flatMap((file) =>
      duplicateSerializers(readFileSync(join(root, file), "utf8"), file).map(
        (name) => `${file}:${name}`,
      ),
    );
  // 以多重集合比较；旧特例内新增一次独立编码也会让测试失败。
  expect(found.sort()).toEqual([...orderedProjections, ...byteProtocols].sort());
}, 20_000);

it("拒绝改名的排序器、声明式摘要和直接或经中间变量的 JSON 哈希", () => {
  expect(
    duplicateSerializers(
      `
    const order = (value) => Object.fromEntries(Object.entries(value).sort().map(([k, v]) => [k, order(v)]));
    function digestProtocolValue(value) { return hash(value); }
    function normalizeRequired(value) { return value.required.sort(); }
    import { createHash as checksum } from "node:crypto";
    const raw = checksum("sha256").update(JSON.stringify(value)).digest("hex");
    const worker = { save(value) {
      const serialized = JSON.stringify(value);
      const bytes = Buffer.from(serialized);
      const writer = createHash("sha256");
      writer.update(bytes);
    } };
    class Command {
      digestRequest(value) {
        let text;
        text = JSON.stringify(value);
        return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      }
    }
    const encode = (value) => JSON.stringify(value);
    const makeIdentity = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const wrapped = makeIdentity(encode(value));
    function store(value, bytes) {
      const log = JSON.stringify(value);
      return { log, checksum: createHash("sha256").update(bytes).digest("hex") };
    }
  `,
      "scripts/example.mjs",
    ),
  ).toEqual(["order", "digestProtocolValue", "raw", "save", "digestRequest", "wrapped"]);
});
