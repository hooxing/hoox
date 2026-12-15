import {
  describeRedactedStartupError,
  runServiceProcessMain,
} from "../runtime-ts/packages/process-runtime/dist/index.js";

const name = process.argv[2];
const entries = {
  api: ["api", "Api"],
  worker: ["agent-worker", "Worker"],
  scheduler: ["scheduler", "Scheduler"],
};
const [app, type] = entries[name];
const entry = await import(`../runtime-ts/apps/${app}/dist/process-entry.js`);

await runServiceProcessMain({
  label: `基准测试 ${name}`,
  async start(onShutdownFailure) {
    const environment = entry[`select${type}ProcessEnvironment`](process.env);
    const handle = await entry[`start${type}Process`]({ environment, onShutdownFailure });
    const readiness = await handle.readiness();
    if (readiness.status !== "ready") {
      await handle.close();
      throw new Error(`${name} 就绪检查失败 ${readiness.failedChecks.join(",")}`);
    }
    process.send?.("ready");
    return handle;
  },
  // 只需向启动脚本报告失败，运行时日志留在隔离子进程。
  onStartupFailure(error) {
    process.send?.({ error: describeRedactedStartupError(error, process.env) });
  },
});
