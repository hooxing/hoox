// 两个 Web 打包后只剩静态文件，依赖自带的许可证不再随 node_modules 分发；镜像构建时汇总到一处。
// 用法：node scripts/collect-web-licenses.mjs <输出目录>
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const output = resolve(process.argv[2] ?? "");
if (process.argv[2] === undefined) throw new Error("缺少输出目录参数");

const listed = JSON.parse(
  execFileSync(
    "pnpm",
    [
      "licenses",
      "list",
      "--prod",
      "--json",
      "--filter",
      "@hoox/web...",
      "--filter",
      "@hoox/admin-web...",
    ],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  ),
);

mkdirSync(output, { recursive: true });
const index = [];
for (const entry of Object.values(listed).flat()) {
  for (const path of entry.paths) {
    const { version } = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
    const id = `${entry.name}@${version}`;
    const texts = readdirSync(path, { withFileTypes: true }).filter(
      (file) => file.isFile() && /^(licen[sc]e|copying|notice)/iu.test(file.name),
    );
    if (texts.length > 0) {
      const directory = join(output, id.replace("/", "+"));
      mkdirSync(directory, { recursive: true });
      for (const file of texts) copyFileSync(join(path, file.name), join(directory, file.name));
    }
    index.push(
      `${id}  ${entry.license}${texts.length > 0 ? "" : `  （包内无许可证文件：${entry.homepage ?? "见 npm"}）`}`,
    );
  }
}
if (index.length === 0) throw new Error("没有列出任何 Web 依赖");
writeFileSync(join(output, "INDEX.txt"), `${[...new Set(index)].sort().join("\n")}\n`);
console.log(`已汇总 ${new Set(index).size} 个 Web 依赖的许可证`);
