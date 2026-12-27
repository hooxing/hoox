import { externalToolPlatformHosts, runServiceProcessMain } from "@hoox/process-runtime";
import {
  selectAdminControlApiProcessEnvironment,
  startAdminControlApiProcess,
} from "./process-entry.js";

// 入口只输出稳定分类，配置错误仅含 CODE:KEY，不能把后台凭据或连接串写入部署日志。
await runServiceProcessMain({
  label: "Admin Control API 生产进程",
  start: async (onShutdownFailure) => {
    const environment = selectAdminControlApiProcessEnvironment(process.env);
    if (environment.RUNTIME_ENV !== "production") throw new Error("PRODUCTION_ADMIN_CONTROL_ONLY");
    return startAdminControlApiProcess({
      environment,
      platformHosts: externalToolPlatformHosts(process.env),
      onShutdownFailure,
    });
  },
});
