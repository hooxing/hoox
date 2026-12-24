// 服务端匹配与前端定位共用的切词规则。本文件不带依赖，供浏览器单独引入。
export const maxThreadSearchTerms = 5;

/** 与数据库 "C" 排序规则下的 lower() 一致：只折叠 ASCII 字母，长度与偏移不变。 */
export function foldSearchText(value: string): string {
  return value.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());
}

/** 按空白（含全角空格）切词，忽略大小写去重，按输入顺序取前几个。 */
export function splitThreadSearchTerms(query: string): string[] {
  const terms = new Map<string, string>();
  for (const term of query.split(/\s+/u)) {
    const key = foldSearchText(term);
    if (term !== "" && !terms.has(key)) terms.set(key, term);
  }
  return [...terms.values()].slice(0, maxThreadSearchTerms);
}
