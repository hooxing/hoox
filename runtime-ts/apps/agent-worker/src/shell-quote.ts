/**
 * 生成 POSIX shell 单引号字面量。路径与摘要拼入 `sh -c` 命令前必须经过此函数；
 * 单引号以 `'"'"'` 闭合、转义并重开，换行等字符保持字面量，不做任何其他解释。
 */
export function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}
