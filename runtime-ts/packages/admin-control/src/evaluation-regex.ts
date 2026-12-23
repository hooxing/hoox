import { RE2JS, RE2JSException } from "re2js";

export class EvaluationPatternError extends Error {}

export function compileEvaluationPattern(pattern: string): RE2JS {
  if (pattern.length > 256) throw new EvaluationPatternError("正则表达式最多允许 256 个字符");
  let javascriptPattern: RegExp;
  try {
    // 仅解析语法，并保留已有 JavaScript 模式的点号与空白语义。匹配始终走 RE2。
    javascriptPattern = new RegExp(pattern);
  } catch {
    throw new EvaluationPatternError("正则表达式语法无效");
  }
  try {
    return RE2JS.compile(RE2JS.translateRegExp(javascriptPattern));
  } catch (error) {
    if (!(error instanceof RE2JSException)) throw error;
    throw new EvaluationPatternError("正则语法超出 RE2 支持范围或复杂度上限");
  }
}
