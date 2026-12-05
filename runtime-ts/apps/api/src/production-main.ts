import { runServiceProcessMain } from "@hoox/process-runtime";
import { selectApiProcessEnvironment, startApiProcess } from "./process-entry.js";

// 入口只输出稳定分类，不能把 TLS 文件、连接串、JWT 密钥或外部错误写入部署日志。
await runServiceProcessMain({
  label: "API 生产进程",
  start: async (onShutdownFailure) => {
    const environment = selectApiProcessEnvironment(process.env);
    if (environment.RUNTIME_ENV !== "production") throw new Error("PRODUCTION_API_ONLY");
    return startApiProcess({ environment, onShutdownFailure });
  },
});
