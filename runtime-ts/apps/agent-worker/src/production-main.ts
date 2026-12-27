import { externalToolPlatformHosts, runServiceProcessMain } from "@hoox/process-runtime";
import { selectWorkerProcessEnvironment, startWorkerProcess } from "./process-entry.js";

// 入口只输出稳定类别，不能把配置、连接串或外部错误写入部署日志。
await runServiceProcessMain({
  label: "Agent Worker 生产进程",
  tolerableNotReadyChecks: ["model-runtime", "sandbox"],
  waitingMessage: "Agent Worker 等待模型或沙箱配置；配置完成后会自动开始领取任务",
  start: async (onShutdownFailure) => {
    const environment = selectWorkerProcessEnvironment(process.env);
    if (environment.RUNTIME_ENV !== "production") throw new Error("PRODUCTION_WORKER_ONLY");
    return startWorkerProcess({
      environment,
      platformHosts: externalToolPlatformHosts(process.env),
      onShutdownFailure,
    });
  },
});
