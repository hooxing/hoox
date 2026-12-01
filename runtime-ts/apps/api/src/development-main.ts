import { loadDevelopmentEnvironment } from "@hoox/process-runtime";
import { selectApiProcessEnvironment, startApiProcess } from "./process-entry.js";

try {
  const environment = selectApiProcessEnvironment(
    await loadDevelopmentEnvironment(process.env, new URL("../../../../.env", import.meta.url)),
  );
  const running = await startApiProcess({
    environment,
    onShutdownFailure: () => {
      console.error("API 开发进程关闭失败");
    },
  });
  if ((await running.readiness()).status !== "ready") {
    await running.close();
    throw new Error("API_NOT_READY");
  }
  console.info("API 开发进程已启动");
} catch (error) {
  // 入口只输出稳定信息；仅 Quickstart 诊断模式可显示严格脱敏的错误摘要。
  console.error("API 开发进程启动失败");
  if (process.env.HOOX_QUICKSTART_DIAGNOSTICS === "true" && error instanceof Error) {
    let diagnostic = error.message;
    const environmentValues = Object.values(process.env).filter(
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
    console.error(`API 启动诊断（脱敏）：${error.name}: ${diagnostic.slice(0, 500)}`);
  }
  process.exitCode = 1;
}
