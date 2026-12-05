import { EnvironmentConfigurationError } from "./environment.js";

/**
 * 生成四个后端入口共用的启动失败日志行。只有配置错误可以展示 CODE:KEY；
 * 其他底层异常可能携带连接串、凭据或 Provider 响应，只输出稳定的通用文案。
 */
export function describeServiceStartupFailure(label: string, error: unknown): string {
  return error instanceof EnvironmentConfigurationError
    ? `${label}启动失败：${error.message}`
    : `${label}启动失败`;
}

/**
 * 仅供显式诊断模式使用：用当前进程环境中的秘密值、数据库连接串和常见凭据字段替换后再输出。
 * 即使如此也只保留错误类型与前 500 个字符，避免把完整堆栈或 Provider 响应写入控制台。
 */
export function describeRedactedStartupError(
  error: unknown,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  if (!(error instanceof Error)) return "启动诊断：非 Error 异常，已隐藏";
  let diagnostic = error.message;
  const environmentValues = Object.values(environment).filter(
    (value): value is string => value !== undefined && value.length >= 4,
  );
  for (const value of environmentValues) {
    diagnostic = diagnostic.replaceAll(value, "[REDACTED]");
    diagnostic = diagnostic.replaceAll(encodeURIComponent(value), "[REDACTED]");
  }
  diagnostic = diagnostic.replace(/postgres(?:ql)?:\/\/[^\s'"<>]+/giu, "[REDACTED_DATABASE_URL]");
  diagnostic = diagnostic.replace(
    /(?:password|secret|token|credential|api[_-]?key)(\s*[:=]\s*)[^\s,;]+/giu,
    "$1[REDACTED]",
  );
  return `启动诊断（脱敏）：${error.name}: ${diagnostic.slice(0, 500)}`;
}
