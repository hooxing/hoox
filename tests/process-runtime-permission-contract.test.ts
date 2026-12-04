import { glob, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const runtimeRoot = fileURLToPath(new URL("../runtime-ts/", import.meta.url));
const developmentIdentityKey = /^DEV_AUTH_(?:ENABLED|USER_[AB]_(?:TENANT_)?ID)$/u;

async function locationsOf(matches: (node: ts.Node) => boolean): Promise<readonly string[]> {
  const results: string[] = [];
  for await (const path of glob(["apps/*/src/**/*.ts", "packages/*/src/**/*.ts"], {
    cwd: runtimeRoot,
    exclude: ["**/*.test.ts", "**/*.d.ts"],
  })) {
    const source = ts.createSourceFile(
      path,
      await readFile(join(runtimeRoot, path), "utf8"),
      ts.ScriptTarget.Latest,
    );
    const visit = (node: ts.Node): void => {
      if (matches(node)) results.push(path.replaceAll("\\", "/"));
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return results.sort();
}

function isRawHeadersName(name: ts.Node): boolean {
  return (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && name.text === "rawHeaders";
}

it("生产开发身份的禁止键表只有一个，应用的配置字段声明不算键表副本", async () => {
  expect(
    await locationsOf(
      (node) =>
        ts.isArrayLiteralExpression(node) &&
        node.elements.some(
          (entry) => ts.isStringLiteralLike(entry) && developmentIdentityKey.test(entry.text),
        ),
    ),
  ).toEqual(["packages/process-runtime/src/development-identity-environment.ts"]);
});

it("单头取值只由共享读取器读取原始头，保留语义不同的两处边界", async () => {
  expect(
    await locationsOf(
      (node) =>
        (ts.isPropertyAccessExpression(node) && isRawHeadersName(node.name)) ||
        (ts.isElementAccessExpression(node) &&
          ts.isStringLiteralLike(node.argumentExpression) &&
          isRawHeadersName(node.argumentExpression)) ||
        (ts.isBindingElement(node) && isRawHeadersName(node.propertyName ?? node.name)),
    ),
  ).toEqual([
    ...Array<string>(3).fill("apps/api/src/resource-filesystem-http.ts"),
    ...Array<string>(6).fill("apps/api/src/routes/auth.ts"),
    "packages/process-runtime/src/http-headers.ts",
  ]);
});
