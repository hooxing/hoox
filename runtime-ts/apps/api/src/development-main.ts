import { EnvironmentConfigurationError, loadDevelopmentEnvironment } from "@hoox/process-runtime";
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
  // 入口只输出稳定信息；仅 Quickstart 诊断模式可显示严格脱敏的稳定分类。
  console.error("API 开发进程启动失败");
  if (process.env.HOOX_QUICKSTART_DIAGNOSTICS === "true") {
    if (error instanceof EnvironmentConfigurationError) {
      console.error(error.message);
    } else if (typeof error === "object" && error !== null && "code" in error) {
      const code = error.code;
      if (typeof code === "string" && /^[0-9A-Z_:-]{1,80}$/u.test(code))
        console.error(`API 启动错误分类：${code}`);
    } else if (error instanceof Error && /^[A-Z0-9_:-]{1,80}$/u.test(error.message)) {
      console.error(`API 启动错误分类：${error.message}`);
    }
  }
  process.exitCode = 1;
}
