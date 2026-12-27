/** agent-browser 为页面文本添加随机边界。只接受同一对边界内完整的预期文本。 */
export function browserSmokeResultMatches(stdout: string): boolean {
  return /^RESULT_TEXT=--- AGENT_BROWSER_PAGE_CONTENT nonce=([a-f0-9]{32}) origin=[^\r\n]+ ---\r?\nDONE:hoox-ok\r?\n--- END_AGENT_BROWSER_PAGE_CONTENT nonce=\1 ---$/mu.test(
    stdout,
  );
}
