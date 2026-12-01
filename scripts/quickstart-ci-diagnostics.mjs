import { readdir, readFile } from "node:fs/promises";

const envText = await readFile(".env", "utf8").catch(() => "");
const secretValues = envText
  .split(/\r?\n/u)
  .map((line) => line.match(/^[A-Z][A-Z0-9_]*=(.*)$/u)?.[1])
  .filter((value) => value && value.length >= 4)
  .flatMap((value) => [value, encodeURIComponent(value)]);
const directory = ".tmp/development-runtime";
const names = await readdir(directory).catch(() => []);
for (const name of names.filter((entry) => entry.endsWith(".log")).sort()) {
  let content = await readFile(`${directory}/${name}`, "utf8");
  for (const value of secretValues) content = content.replaceAll(value, "[REDACTED]");
  content = content.replace(/postgres(?:ql)?:\/\/[^\s'"<>]+/giu, "[REDACTED_DATABASE_URL]");
  const lines = content.trimEnd().split(/\r?\n/u).slice(-100);
  console.log(`--- ${name}（末尾最多 100 行，环境变量与数据库 URL 已脱敏）---`);
  console.log(lines.join("\n"));
}
