/**
 * 运行时附件下载名的唯一实现：Artifact 与历史文件、上传附件共用，禁止在 API 层另写规则。
 * 从已删除的旧交付服务中独立出来，保持在线路径不依赖旧实现。
 */
export function safeDownloadName(name: string, fallbackId: string): string {
  const normalized = Array.from(name.normalize("NFKC"))
    .map((character) => {
      // 连接符影响组合 emoji 和文字连写，不按其他格式字符替换。
      if (character === "‌" || character === "‍") return character;
      return containsUnicodeControlOrFormat(character) ||
        /\p{Cs}/u.test(character) ||
        '/\\"*:<>?|'.includes(character)
        ? "_"
        : character;
    })
    .join("")
    .trim();
  const candidate = protectWindowsDeviceName(normalized);
  let safe = "";
  for (const character of candidate) {
    if (safe.length + character.length > 180) break;
    safe += character;
  }
  // 截断后去尾可能留下新的设备名，例如只剩 CON。
  return protectWindowsDeviceName(safe.replace(/[.\s]+$/u, "") || `artifact-${fallbackId}`);
}

function protectWindowsDeviceName(value: string): string {
  const baseName = value.split(".", 1)[0]?.trim().toUpperCase() ?? "";
  return /^(?:CON|CONIN\$|CONOUT\$|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/u.test(baseName)
    ? `_${value}`
    : value;
}

function containsUnicodeControlOrFormat(value: string): boolean {
  return /[\p{Cc}\p{Cf}]/u.test(value);
}
