import { subscribe } from "node:diagnostics_channel";
import { monitorEventLoopDelay } from "node:perf_hooks";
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
process.on("uncaughtExceptionMonitor", (error) => {
  const safeCodes = new Set([
    "ERR_STREAM_PREMATURE_CLOSE",
    "ERR_HTTP_HEADERS_SENT",
    "ECONNRESET",
    "EPIPE",
    "ERR_INVALID_STATE",
    "ERR_STREAM_DESTROYED",
  ]);
  process.send?.(
    { fatalErrorName: safeCodes.has(error.code) ? error.code : "uncaught_exception" },
    () => {},
  );
});
const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();
const observations = [];
function flush() {
  if (observations.length > 0 && process.connected)
    process.send({ observations: observations.splice(0) }, () => {});
}
function record(observation) {
  observations.push(observation);
  if (observations.length >= 256) flush();
}
subscribe("hoox.postgres.pool", (observation) => record({ kind: "pool", ...observation }));
subscribe("hoox.postgres.query", (observation) => record({ kind: "pg_query", ...observation }));
if (name === "worker") {
  subscribe("hoox.worker.observation", record);
  subscribe("hoox.postgres.run-claim", (observation) =>
    record({ kind: "claim_failure", ...observation }),
  );
}
if (name === "api") {
  const { ApiService } = await import("../runtime-ts/apps/api/dist/service.js");
  const wrapSseAuth = (methodName, phase, shouldRecord) => {
    const original = ApiService.prototype[methodName];
    if (typeof original !== "function") return;
    ApiService.prototype[methodName] = async function (...args) {
      if (!shouldRecord(args)) return original.apply(this, args);
      const atMs = Date.now();
      const start = performance.now();
      try {
        const result = await original.apply(this, args);
        record({
          kind: "sse_auth",
          phase,
          atMs,
          durationMs: performance.now() - start,
          outcome: "ok",
        });
        return result;
      } catch (error) {
        record({
          kind: "sse_auth",
          phase,
          atMs,
          durationMs: performance.now() - start,
          outcome: "failed",
        });
        throw error;
      }
    };
  };
  wrapSseAuth("authenticate", "authenticate", (args) => args[3]?.requiredScope === "runs:read");
  wrapSseAuth("authenticateRunEventPage", "run_event_page", () => true);
  wrapSseAuth("tryAuthenticateExistingRunEventEndUser", "run_event_fast_path", () => true);
}
setInterval(flush, 50).unref();
process.on("message", (message) => {
  if (!Number.isSafeInteger(message?.checkpoint)) return;
  flush();
  if (!process.connected) return;
  const memory = message.resources
    ? {
        ...process.memoryUsage(),
        cpuMicros: process.cpuUsage(),
        loopP99Ms: loopDelay.percentile(99) / 1e6,
        loopMaxMs: loopDelay.max / 1e6,
      }
    : null;
  if (memory) loopDelay.reset();
  process.send({ checkpoint: message.checkpoint, ...(memory ? { memory } : {}) }, () => {});
});
process.channel?.unref();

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
