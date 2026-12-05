import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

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
