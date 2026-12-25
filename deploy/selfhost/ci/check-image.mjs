// 在运行镜像内核对公开发布前的底线：没有仓库历史、环境文件、私钥、源码映射、本机路径和内网地址，
// 许可证与第三方声明齐全。用法：docker run --rm --network none --user 0 --entrypoint node \
//   -v "$PWD/deploy/selfhost/ci/check-image.mjs:/check-image.mjs:ro" <镜像> /check-image.mjs
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] ?? "/opt/hoox";
const problems = [];
const report = (reason, path) => problems.push(`${reason}：${path}`);

const forbiddenContent = [
  ["私钥", /-----BEGIN [A-Z ]*PRIVATE KEY-----\s+[A-Za-z0-9+/]{40}/u],
  ["本机或构建机路径", /\/Users\/[A-Za-z0-9._-]+\/|\/home\/(?:runner|ubuntu)\//u],
  [
    "内网地址",
    /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?![\d./])/u,
  ],
];
const textFile = /\.(?:[cm]?js|json|css|html|sql|md|txt|ya?ml|sh|ts|toml|env|conf|pem|key)$/u;

/** 第三方依赖只查文件名，不查内容：它们的示例与文档里常有占位密钥和地址。 */
function walk(directory, thirdParty) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.name === ".git") report("仓库历史", path);
    else if (/^\.env(?:\..+)?$/u.test(entry.name) && entry.name !== ".env.example")
      report("环境文件", path);
    if (entry.isDirectory()) {
      walk(path, thirdParty || entry.name === "node_modules" || entry.name === "vendor");
      continue;
    }
    if (!entry.isFile() || thirdParty) continue;
    if (entry.name.endsWith(".map")) report("源码映射", path);
    if (/\.test\.(?:js|d\.ts|tsx?)$/u.test(entry.name)) report("测试文件", path);
    if (!textFile.test(entry.name) || statSync(path).size > 16 * 1024 * 1024) continue;
    const text = readFileSync(path, "utf8");
    if (text.includes("sourceMappingURL=data:")) report("内联源码映射", path);
    for (const [reason, pattern] of forbiddenContent) {
      const match = pattern.exec(text);
      if (match) report(`${reason}（${match[0].slice(0, 40)}）`, path);
    }
  }
}

walk(root, false);

for (const required of [
  "LICENSE",
  "NOTICE",
  "THIRD_PARTY_NOTICES.md",
  "licenses/third-party/pi/LICENSE",
  "licenses/web-dependencies/INDEX.txt",
  "runtime-ts/vendor/cubesandbox-sdk/LICENSE",
  "runtime-ts/vendor/deepseek-markdown/LICENSE",
  "runtime-ts/vendor/deepseek-v4-tokenizer/LICENSE",
  "runtime-ts/vendor/fluent-emoji-animals/LICENSE",
  "runtime-ts/vendor/lobe-provider-icons/LICENSE",
])
  if (!existsSync(join(root, required))) report("缺少许可证或声明", required);

if (problems.length > 0) {
  console.error(problems.slice(0, 40).join("\n"));
  console.error(`共 ${problems.length} 项`);
  process.exit(1);
}
console.log("镜像内容检查通过。");
