import { runServiceProcessMain } from "@hoox/process-runtime";
import { selectSchedulerProcessEnvironment, startSchedulerProcess } from "./process-entry.js";

// 只输出稳定分类（配置错误仅含 CODE:KEY），不能把数据库、Cube 或 S3 凭据写入日志。
await runServiceProcessMain({
  label: "Scheduler 生产进程",
  tolerableNotReadyChecks: ["sandbox-providers"],
  waitingMessage: "Scheduler 等待沙箱配置；保存配置后自动就绪",
  start: async (onShutdownFailure) => {
    const environment = selectSchedulerProcessEnvironment(process.env);
    if (environment.RUNTIME_ENV !== "production") throw new Error("PRODUCTION_SCHEDULER_ONLY");
    return startSchedulerProcess({ environment, onShutdownFailure });
  },
});
