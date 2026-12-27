import {
  externalToolPlatformHosts,
  loadDevelopmentEnvironment,
  runServiceProcessMain,
} from "@hoox/process-runtime";
import {
  selectAdminControlApiProcessEnvironment,
  startAdminControlApiProcess,
} from "./process-entry.js";

await runServiceProcessMain({
  label: "Admin Control API 开发进程",
  start: async (onShutdownFailure) => {
    const source = await loadDevelopmentEnvironment(
      process.env,
      new URL("../../../../.env", import.meta.url),
    );
    const environment = selectAdminControlApiProcessEnvironment(source);
    if (environment.RUNTIME_ENV === "production") throw new Error("DEVELOPMENT_ADMIN_CONTROL_ONLY");
    return startAdminControlApiProcess({
      environment,
      platformHosts: externalToolPlatformHosts(source),
      onShutdownFailure,
    });
  },
});
