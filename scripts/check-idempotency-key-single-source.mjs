import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// 幂等键格式的静态护栏（纯文本匹配）。局限：
// - 只识别本文件 forbidden 常量对应的字面量写法（不在注释中重复该模式）；等价变体（字符类顺序或转义不同、
//   `{7, 127}`、把数字或模式拆成常量与字符串拼接）不会被拦截。
// - 不解析 AST，不理解导入关系；字面量位于白名单以外的任何路径都会失败。
// - 不覆盖 SQL CHECK 与迁移文件（按仓库约束不可修改，属于例外）。
// 真正防漂移依靠 protocol 的契约测试（Schema pattern 与执行常量相等，并比较样例结果）。
const roots = ["runtime-ts", "scripts"];
const forbidden =
  /\^\[A-Za-z0-9\]\[A-Za-z0-9\._:-\]\{7,127\}\$|\^\[A-Za-z0-9\]\[A-Za-z0-9._:-\]\{7,127\}\$/;
const allowed = new Set([
  "runtime-ts/packages/process-runtime/src/http-headers.ts",
  "runtime-ts/packages/protocol/src/admin-evaluation-redesign.ts",
]);
const violations = [];

async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await walk(path);
    else if (entry.isFile() && /\.(?:ts|tsx|js|mjs)$/.test(entry.name)) {
      const text = await readFile(path, "utf8");
      if (!allowed.has(path) && forbidden.test(text)) violations.push(path);
    }
  }
}

for (const root of roots) await walk(root);
if (violations.length > 0) {
  console.error(
    `幂等键格式只能由 process-runtime 定义（protocol Schema 为契约例外）：\n${violations.join("\n")}`,
  );
  process.exitCode = 1;
}
