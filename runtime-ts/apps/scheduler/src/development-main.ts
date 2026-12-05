import { loadDevelopmentEnvironment, runServiceProcessMain } from "@hoox/process-runtime";
import { selectSchedulerProcessEnvironment, startSchedulerProcess } from "./process-entry.js";

await runServiceProcessMain({
  label: "Scheduler 开发进程",
  tolerableNotReadyChecks: ["sandbox-providers"],
  waitingMessage: "Scheduler 等待沙箱配置；保存配置后自动就绪",
  start: async (onShutdownFailure) => {
    const environment = selectSchedulerProcessEnvironment(
      await loadDevelopmentEnvironment(process.env, new URL("../../../../.env", import.meta.url)),
    );
    if (environment.RUNTIME_ENV !== "development") throw new Error("DEVELOPMENT_SCHEDULER_ONLY");
    return startSchedulerProcess({ environment, onShutdownFailure });
  },
});
