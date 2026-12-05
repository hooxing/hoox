import { resourceInvariant } from "./errors.js";

/**
 * 目录搜索查询的规范化。持久化目录（PgResourceCatalog）与上传写入都依赖同一规则，
 * 因此保留在独立模块中，不随已删除的旧 Resource 服务一并移除。
 */
export function normalizeSearchQuery(value: string, maxBytes = 256): string {
  resourceInvariant(typeof value === "string", "INVALID_REQUEST", "Resource 查询格式无效");
  resourceInvariant(
    !containsForbiddenUnicode(value),
    "INVALID_REQUEST",
    "Resource 查询包含非法字符",
  );
  const normalized = value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
  resourceInvariant(
    !containsControl(normalized) && Buffer.byteLength(normalized, "utf8") <= maxBytes,
    "INVALID_REQUEST",
    "Resource 查询超过限制或包含非法字符",
  );
  return normalized;
}

function containsControl(value: string): boolean {
  return /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
}

function containsForbiddenUnicode(value: string): boolean {
  // 查询允许会被折叠的 TAB/CR/LF；其他控制、格式控制和未配对 surrogate 均拒绝。
  if (/[\p{Cf}\p{Cs}]/u.test(value)) return true;
  return Array.from(value).some((character) => {
    const point = character.codePointAt(0);
    return (
      point !== undefined &&
      ((point >= 0 && point <= 31 && point !== 9 && point !== 10 && point !== 13) || point === 127)
    );
  });
}
