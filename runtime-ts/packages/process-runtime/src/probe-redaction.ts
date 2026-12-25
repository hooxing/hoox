function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function truncateCodePoints(value: string, maxCodePoints: number): string {
  const codePoints = Array.from(value);
  if (codePoints.length <= maxCodePoints) return value;
  return `${codePoints.slice(0, Math.max(1, maxCodePoints - 1)).join("")}…`;
}

/** 清理探针失败信息中的控制字符、凭据原文/常见编码及令牌片段，避免在接口或审计中回显密钥。 */
export function redactProbeMessage(text: string, secret?: string, maxCodePoints = 240): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 明确剥离上游返回的不可见控制字符。
  let cleaned = text.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim();
  if (cleaned === "") return "";
  if (secret !== undefined && secret.length > 0) {
    const candidates = new Set<string>();
    const trimmed = secret.trim();
    if (secret.length >= 4) candidates.add(secret);
    if (trimmed.length >= 4) candidates.add(trimmed);
    if (trimmed.length >= 8) {
      const reversed = Array.from(trimmed).reverse().join("");
      candidates.add(reversed);
      candidates.add(encodeURIComponent(trimmed));
      const utf8 = Buffer.from(trimmed, "utf8");
      candidates.add(utf8.toString("base64"));
      candidates.add(utf8.toString("base64url"));
      candidates.add(utf8.toString("hex"));
    }
    const ordered = [...candidates]
      .filter((item) => item.length >= 4)
      .sort((left, right) => right.length - left.length);
    for (const candidate of ordered) {
      if (candidate.length >= 8) {
        cleaned = cleaned.replace(new RegExp(escapeRegExp(candidate), "giu"), "[已隐藏]");
      } else {
        cleaned = cleaned.replaceAll(candidate, "[已隐藏]");
      }
    }
  }
  cleaned = cleaned
    .replace(/\b(Bearer|Token)\s+\S+/giu, "$1 [已隐藏]")
    .replace(/\b(?:sk|rk|pk)[._-][A-Za-z0-9.*_-]{6,}\b/giu, "[已隐藏]")
    .replace(/\b(?:gh[pousr]|xox[baprs]|hf)[_-][A-Za-z0-9.*_-]{8,}\b/giu, "[已隐藏]")
    .replace(/\bAIza[A-Za-z0-9_-]{16,}\b/gu, "[已隐藏]")
    .replace(
      /\b(api[_-]?key|access[_-]?token|secret)\s*([:=])\s*["']?[^\s"',;)}]+["']?/giu,
      "$1$2[已隐藏]",
    )
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/giu, "$1[已隐藏]@")
    .replace(/\s+/gu, " ")
    .trim();
  return truncateCodePoints(cleaned, maxCodePoints);
}

/** 隐藏网址、IP、主机名、文件路径和邮箱；须在密钥脱敏之后调用，避免把密钥切断而漏掉。 */
export function redactNetworkLocations(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>，。；）]+/giu, "[已隐藏]")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu, "[已隐藏]")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/gu, "[已隐藏]")
    .replace(
      /(?<![\w:])\[?(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}\]?(?::\d{1,5})?(?![\w:])/giu,
      "[已隐藏]",
    )
    .replace(/\b(?:[a-z0-9_-]+\.)+[a-z]{2,}(?::\d{1,5})?\b/giu, "[已隐藏]")
    .replace(/\b(?:localhost|[a-z0-9]+(?:-[a-z0-9]+)+):\d{2,5}\b/giu, "[已隐藏]")
    .replace(/(?<![\w/])(?:\/[\w.@-]+){2,}\/?/gu, "[已隐藏]");
}
