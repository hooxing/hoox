import {
  describeRedactedStartupError,
  loadDevelopmentEnvironment,
  runServiceProcessMain,
} from "@hoox/process-runtime";
import { selectApiProcessEnvironment, startApiProcess } from "./process-entry.js";

await runServiceProcessMain({
  label: "API 开发进程",
  start: async (onShutdownFailure) => {
    const environment = selectApiProcessEnvironment(
      await loadDevelopmentEnvironment(process.env, new URL("../../../../.env", import.meta.url)),
    );
    if (environment.RUNTIME_ENV !== "development") throw new Error("DEVELOPMENT_API_ONLY");
    return startApiProcess({ environment, onShutdownFailure });
  },
  // 仅 Quickstart 诊断模式输出脱敏摘要；普通开发入口保持稳定文案。
  onStartupFailure: (error) => {
    if (process.env.HOOX_QUICKSTART_DIAGNOSTICS === "true") {
      console.error(describeRedactedStartupError(error, process.env));
    }
  },
});
