import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const admin = "runtime-ts/apps/admin-web";
const web = "runtime-ts/apps/web";
const chat = "runtime-ts/packages/chat-ui";
const theme = "runtime-ts/packages/ui-theme";
const catalogs = new Set([
  `${admin}/src/i18n/zh-CN.ts`,
  `${admin}/src/i18n/en.ts`,
  `${web}/src/i18n/zh-CN.ts`,
  `${web}/src/i18n/en.ts`,
  `${chat}/src/chat-copy.ts`,
]);
// 展示入口的双语示例内容就地维护，不进产品翻译目录。
const landingCopyRoots = [
  `${web}/src/landing/`,
  `${admin}/src/landing-preview/`,
  `${admin}/src/demo-admin/`,
];
const han = /\p{Script=Han}/u;
const violations = [];

function check(path) {
  const name = relative(root, path).split("\\").join("/");
  if (
    catalogs.has(name) ||
    landingCopyRoots.some((directory) => name.startsWith(directory)) ||
    /\.(?:test|spec)\.[^.]+$/u.test(name) ||
    name.includes("/src/testing/")
  )
    return;
  const input = readFileSync(path, "utf8");
  if (/\.[cm]?[jt]sx?$/u.test(name)) {
    const source = ts.createSourceFile(path, input, ts.ScriptTarget.Latest, true);
    function visit(node) {
      if (
        (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node)) &&
        han.test(node.text)
      ) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        violations.push(`${name}:${line + 1}`);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  } else if (/\.(?:html|css)$/u.test(name)) {
    const comments = name.endsWith(".html") ? /<!--[\s\S]*?-->/gu : /\/\*[\s\S]*?\*\//gu;
    for (const [index, line] of input
      .replace(comments, (comment) => comment.replace(/[^\n]/gu, " "))
      .split("\n")
      .entries()) {
      if (han.test(line)) violations.push(`${name}:${index + 1}`);
    }
  }
}

for (const folder of [`${web}/src`, `${chat}/src`, `${admin}/src`]) {
  for (const entry of readdirSync(join(root, folder), { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) check(join(entry.parentPath, entry.name));
  }
}
for (const file of [
  `${admin}/index.html`,
  `${web}/workspace.html`,
  `${chat}/styles.css`,
  `${theme}/src/locale.tsx`,
])
  check(join(root, file));

if (violations.length) {
  process.exitCode = 1;
  console.error("Move hard-coded Chinese UI copy into the translation catalogs:");
  for (const violation of violations) console.error(violation);
}
