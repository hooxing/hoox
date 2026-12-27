import {
  externalToolPlatformHosts,
  loadDevelopmentEnvironment,
  runServiceProcessMain,
} from "@hoox/process-runtime";
import { selectWorkerProcessEnvironment, startWorkerProcess } from "./process-entry.js";

// 入口只输出稳定信息，避免把模型 key、Provider body 或连接串写入控制台。
await runServiceProcessMain({
  label: "Agent Worker 开发进程",
  tolerableNotReadyChecks: ["model-runtime", "sandbox"],
  waitingMessage: "Agent Worker 等待模型或沙箱配置；配置完成后会自动开始领取任务",
  start: async (onShutdownFailure) => {
    const source = await loadDevelopmentEnvironment(
      process.env,
      new URL("../../../../.env", import.meta.url),
    );
    const environment = selectWorkerProcessEnvironment(source);
    if (environment.RUNTIME_ENV !== "development") throw new Error("DEVELOPMENT_WORKER_ONLY");
    return startWorkerProcess({
      environment,
      platformHosts: externalToolPlatformHosts(source),
      onShutdownFailure,
    });
  },
});
