import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** 唯一允许声明色号的设计令牌文件（其余源码必须通过 CSS 变量或主题配置引用）。 */
export const TOKEN_SPEC_FILES = new Set(["src/styles/tokens.css", "src/styles/theme-tokens.ts"]);

const ALLOWED_EXTENSIONS = new Set([".css", ".ts", ".tsx"]);
const COLOR_LITERAL_RE =
  /(?<![a-zA-Z0-9_-])#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\s*\(/giu;
const EXTERNAL_FONT_RE =
  /https?:\/\/(?:fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net|cdn\.jsdelivr\.net|unpkg\.com)|@import\s+(?:url\(\s*)?["']https?:\/\//iu;

function normalizeRelative(root, target) {
  return relative(root, target).replaceAll("\\", "/");
}

function listSourceFiles(directory) {
  const results = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "testing" || entry.name === "node_modules" || entry.name === "dist") {
        continue;
      }
      results.push(...listSourceFiles(fullPath));
      continue;
    }
    if (
      entry.isFile() &&
      ALLOWED_EXTENSIONS.has(extname(entry.name)) &&
      !/\.test\.tsx?$/u.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
    ) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

/** 去除注释内容但保留换行数量，确保报错行号与源文件逐行一致。 */
function stripCommentsPreservingLines(source, extension) {
  let cleaned = source.replace(/\/\*[\s\S]*?\*\//gu, (block) => block.replace(/[^\n]/gu, " "));
  if (extension !== ".css") {
    cleaned = cleaned.replace(/(^|[^:\\])\/\/[^\n]*/gmu, (_match, prefix) => prefix);
  }
  return cleaned;
}

export function findHardcodedColors(source, extension) {
  const cleaned = stripCommentsPreservingLines(source, extension);
  const findings = [];
  for (const match of cleaned.matchAll(COLOR_LITERAL_RE)) {
    const token = match[0];
    const index = match.index ?? 0;
    if (token.startsWith("#")) {
      const hex = token.slice(1);
      if (![3, 4, 6, 8].includes(hex.length)) continue;
      // 跳过 CSS ID 选择器（如 #root { 或 #identity-mail-settings.is-highlighted）。
      if (extension === ".css") {
        const after = cleaned.slice(index + token.length, index + token.length + 24);
        if (/^\s*[{.#[:>+~]/u.test(after)) continue;
      }
    }
    const line = cleaned.slice(0, index).split("\n").length;
    findings.push({ line, literal: token });
  }
  return findings;
}

export function checkAdminDesignColors(
  adminWebRoot = resolve(dirname(fileURLToPath(import.meta.url)), ".."),
) {
  const issues = [];
  const allowlistPath = join(adminWebRoot, "src", "styles", "color-allowlist.json");
  const allowlistRaw = JSON.parse(readFileSync(allowlistPath, "utf8"));
  const allowlist = new Set(Array.isArray(allowlistRaw.files) ? allowlistRaw.files : []);

  const srcDir = join(adminWebRoot, "src");
  const files = listSourceFiles(srcDir);
  const seenFiles = new Set();

  for (const fullPath of files) {
    const rel = normalizeRelative(adminWebRoot, fullPath);
    seenFiles.add(rel);
    const content = readFileSync(fullPath, "utf8");
    const ext = extname(fullPath);

    if (ext === ".css" && EXTERNAL_FONT_RE.test(content)) {
      issues.push(`${rel} 禁止引用外网字体或外部样式表，请使用本地随包打包字体`);
    }

    if (TOKEN_SPEC_FILES.has(rel)) {
      if (allowlist.has(rel)) {
        issues.push(`${rel} 是设计令牌规范文件，不应写入 color-allowlist.json`);
      }
      continue;
    }

    const findings = findHardcodedColors(content, ext);
    if (findings.length > 0) {
      if (!allowlist.has(rel)) {
        const sample = findings
          .slice(0, 5)
          .map((item) => `L${item.line}:${item.literal}`)
          .join(", ");
        issues.push(
          `${rel} 包含 ${findings.length} 处硬编码颜色值（${sample}）；请改用 DESIGN.md 中的 CSS 变量`,
        );
      }
    } else if (allowlist.has(rel)) {
      issues.push(
        `${rel} 已不包含硬编码颜色值，请从 src/styles/color-allowlist.json 中删除该豁免条目`,
      );
    }
  }

  for (const entry of allowlist) {
    if (!seenFiles.has(entry)) {
      issues.push(`src/styles/color-allowlist.json 中的豁免文件不存在或未纳入扫描：${entry}`);
    }
  }

  const indexHtmlPath = join(adminWebRoot, "index.html");
  if (existsSync(indexHtmlPath)) {
    const html = readFileSync(indexHtmlPath, "utf8");
    if (EXTERNAL_FONT_RE.test(html)) {
      issues.push("index.html 禁止从外网 CDN 加载字体或样式表");
    }
  }

  return issues;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const issues = checkAdminDesignColors();
  if (issues.length > 0) {
    console.error(`管理后台设计颜色检查失败：\n${issues.map((item) => `  - ${item}`).join("\n")}`);
    process.exit(1);
  }
  console.info("管理后台设计颜色检查通过（规范文件以外无新增硬编码颜色，豁免清单无陈旧项）");
}
