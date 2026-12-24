import {
  describeRedactedStartupError,
  describeServiceStartupFailure,
  loadDevelopmentEnvironment,
} from "@hoox/process-runtime";
import {
  DevelopmentPreflightError,
  parseWorkerProcessEnvironment,
  probeDevelopmentWorkerDependencies,
  selectWorkerProcessEnvironment,
} from "./process-entry.js";

let loaded: Readonly<Record<string, string | undefined>> = process.env;
try {
  loaded = await loadDevelopmentEnvironment(
    process.env,
    new URL("../../../../.env", import.meta.url),
  );
  const environment = selectWorkerProcessEnvironment(loaded);
  if (environment.RUNTIME_ENV !== "development") {
    throw new Error("DEVELOPMENT_WORKER_ONLY");
  }
  const configuration = parseWorkerProcessEnvironment(environment);
  await probeDevelopmentWorkerDependencies(configuration);
  console.info("Agent Worker 开发预检通过");
} catch (error) {
  // 默认只公开配置键或失败的依赖类别，不能泄漏 Provider 响应或凭据。
  console.error(
    error instanceof DevelopmentPreflightError
      ? `Agent Worker 开发预检失败：${error.message}`
      : describeServiceStartupFailure("Agent Worker 开发预检", error),
  );
  if (process.env.HOOX_QUICKSTART_DIAGNOSTICS === "true") {
    console.error(
      describeRedactedStartupError(
        error instanceof DevelopmentPreflightError ? error.cause : error,
        loaded,
      ),
    );
  }
  process.exitCode = 1;
}
