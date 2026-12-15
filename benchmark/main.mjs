import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { arch, availableParallelism, cpus, platform, release, totalmem } from "node:os";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { createCiSmoke, verifyCiSmokeReport } from "./ci-smoke.mjs";
import { createPublicClient, runStep } from "./load-driver.mjs";
import { modelId } from "./mock-openai.mjs";
import { capacityIntervalMs, createPhaseObserver } from "./observations.mjs";
import { readRealModelEnvironment } from "./real-model.mjs";
import { cases, evaluationRunCount, evaluationVersion, runEvaluation } from "./real-suite.mjs";
import { createRecoveryModel, pgOutageMs, recoverySteps, runRecovery } from "./recovery-suite.mjs";
import { writeReport } from "./report.mjs";
import {
  artifact,
  loadScenarios,
  longTurnDelayMs,
  longTurns,
  scenarioVersion,
} from "./scenarios.mjs";
import { withStack } from "./stack.mjs";
import { verifyArtifact } from "./verification.mjs";

const options = {
  output: { type: "string" },
  suite: { type: "string", default: "smoke" },
  scenario: { type: "string", default: "chat" },
  steps: { type: "string", default: "1,2,5,10,20,40" },
  "arrival-rate": { type: "string" },
  lanes: { type: "string", default: "80" },
  "warmup-seconds": { type: "string" },
  "measure-seconds": { type: "string", default: "180" },
  count: { type: "string" },
  workers: { type: "string", default: "1" },
  "drain-seconds": { type: "string" },
  "runs-per-thread": { type: "string" },
  concurrency: { type: "string", default: "1" },
  "timeout-ms": { type: "string", default: "120000" },
  "first-token-ms": { type: "string", default: "100" },
  "long-turn-wait-ms": { type: "string" },
  "worker-slots": { type: "string" },
  "observe-mode": { type: "string", default: "sse" },
  "diagnose-exits": { type: "boolean" },
  "sse-disconnect-limit": { type: "string" },
  "chunk-interval-ms": { type: "string", default: "50" },
  chunks: { type: "string", default: "8" },
  faults: { type: "string", default: "" },
  "drop-after-chunks": { type: "string", default: "1" },
  "pg-bin": { type: "string" },
  minio: { type: "string" },
  mc: { type: "string" },
};

function number(value, name, minimum, maximum, integer = true) {
  const parsed = Number(value);
  if (
    value?.trim() &&
    Number.isFinite(parsed) &&
    parsed >= minimum &&
    parsed <= maximum &&
    (!integer || Number.isSafeInteger(parsed))
  )
    return parsed;
  throw new Error(`${name} 超出支持范围`);
}

function modelLongRunConfiguration(model) {
  return model.longTurnWaitMs === undefined
    ? { toolTurns: longTurns, turnDelayMs: longTurnDelayMs }
    : { toolTurns: 2, everyTurnFirstTokenMs: model.longTurnWaitMs };
}

function configuration() {
  const { values } = parseArgs({ options });
  if (!values.output) throw new Error("需要指定新的结果目录 --output");
  if (
    !["smoke", "ci-smoke", "load", "real", "recovery"].includes(values.suite) ||
    !loadScenarios.includes(values.scenario)
  )
    throw new Error("套件或场景无效");
  const native = [values["pg-bin"], values.minio, values.mc].some(Boolean);
  if (native && values.suite === "ci-smoke") throw new Error("CI 冒烟使用已准备的回环服务");
  if (native && !(values["pg-bin"] && values.minio && values.mc))
    throw new Error("原生启动需要 --pg-bin、--minio 和 --mc");
  const model = {
    ...(values["long-turn-wait-ms"]
      ? { longTurnWaitMs: number(values["long-turn-wait-ms"], "long-turn-wait-ms", 1, 120_000) }
      : {}),
    firstTokenMs: number(values["first-token-ms"], "first-token-ms", 0, 60_000),
    chunkIntervalMs: number(values["chunk-interval-ms"], "chunk-interval-ms", 0, 60_000),
    chunks: number(values.chunks, "chunks", 1, 10_000),
    faults: values.faults === "" ? [] : values.faults.split(","),
    dropAfterChunks: number(values["drop-after-chunks"], "drop-after-chunks", 1, 10_000),
  };
  if (model.faults.some((fault) => !["ok", "429", "503", "drop"].includes(fault)))
    throw new Error("故障序列只接受 ok、429、503、drop");
  if (values.suite !== "load" && model.faults.some((fault) => fault !== "ok"))
    throw new Error("故障注入使用 load 套件");
  const timeoutMs = number(values["timeout-ms"], "timeout-ms", 1, 86_400_000);
  const workerCount = number(values.workers, "workers", 1, 16);
  const drainMs = values["drain-seconds"]
    ? 1000 * number(values["drain-seconds"], "drain-seconds", 1, 3600)
    : 0;
  const runsPerThread = values["runs-per-thread"]
    ? number(values["runs-per-thread"], "runs-per-thread", 1, 10_000)
    : null;
  if (values.suite !== "load" && (workerCount > 1 || drainMs || runsPerThread))
    throw new Error("多 Worker、撤压观测和 Thread 轮换使用 load 套件");
  if (runsPerThread && values.scenario === "fifo")
    throw new Error("FIFO 单批场景不支持 Thread 轮换");
  if (!["sse", "poll"].includes(values["observe-mode"]))
    throw new Error("observe-mode 只接受 sse 或 poll");
  if (values["observe-mode"] === "poll" && values.suite !== "load")
    throw new Error("无订阅轮询对照仅用于 load 套件");
  const step = {
    ...(values["observe-mode"] === "sse" ? {} : { observeMode: values["observe-mode"] }),
    ...(values["sse-disconnect-limit"]
      ? {
          sseDisconnectLimit: number(
            values["sse-disconnect-limit"],
            "sse-disconnect-limit",
            1,
            100,
          ),
        }
      : {}),
    ...(model.longTurnWaitMs === undefined ? {} : { longToolTurns: 2 }),
    timeoutMs,
    warmupMs: 0,
    durationMs: 0,
    arrivalRate: null,
    mode: "closed",
    lanes: 1,
    count: 1,
  };
  const realModel = values.suite === "real" ? readRealModelEnvironment() : null;
  const recovery = values.suite === "recovery" ? createRecoveryModel() : null;
  const ciSmoke = values.suite === "ci-smoke" ? createCiSmoke(step, model.chunks) : null;
  if (recovery) model.script = recovery.script;
  if (ciSmoke) model.script = ciSmoke.script;
  let steps;
  if (ciSmoke) {
    steps = ciSmoke.steps;
  } else if (realModel) {
    const lanes = number(values.concurrency, "concurrency", 1, 2);
    steps = [{ ...step, id: "real", scenario: "evaluation", count: evaluationRunCount, lanes }];
  } else if (recovery) {
    steps = recoverySteps(step);
  } else if (values.suite === "smoke") {
    steps = [
      { ...step, id: "single", scenario: "chat" },
      { ...step, id: "fifo", scenario: "fifo", count: 3 },
      { ...step, id: "tool", scenario: "tool" },
      { ...step, id: "sandbox", scenario: "sandbox", count: 2 },
    ];
  } else {
    const durationMs = 1000 * number(values["measure-seconds"], "measure-seconds", 1, 86_400);
    const warmupMs =
      1000 *
      number(
        values["warmup-seconds"] ?? (values.count || values.scenario === "fifo" ? "0" : "60"),
        "warmup-seconds",
        0,
        86_400,
      );
    const count = values.count ? number(values.count, "count", 1, 1_000_000) : null;
    const load = { ...step, scenario: values.scenario, durationMs, warmupMs, count, runsPerThread };
    if (values.scenario === "fifo") {
      if (values["arrival-rate"] || warmupMs !== 0)
        throw new Error("FIFO 场景按回执顺序提交一个并发批次");
      steps = [{ ...load, id: "fifo", count: number(values.count ?? "3", "FIFO count", 2, 40) }];
    } else if (values["arrival-rate"]) {
      const arrivalRate = number(values["arrival-rate"], "arrival-rate", 0.01, 10_000, false);
      steps = [
        {
          ...load,
          id: "arrival",
          mode: "arrival",
          arrivalRate,
          lanes: number(values.lanes, "lanes", 1, 500),
        },
      ];
    } else {
      const lanes = values.steps.split(",").map((value) => number(value, "steps", 1, 500));
      if (new Set(lanes).size !== lanes.length) throw new Error("并发档位必须唯一");
      steps = lanes.map((lanes) => ({ ...load, id: `c${lanes}`, lanes }));
    }
  }
  if (
    values.suite === "load" &&
    values.scenario === "mixed" &&
    steps.some((step) => step.mode !== "closed" || step.lanes < 11 || step.count !== null)
  )
    throw new Error("混合负载使用至少 11 槽的定时闭环档");
  if (drainMs && steps.length !== 1) throw new Error("撤压观测使用单个档位");
  return {
    output: resolve(values.output),
    suite: values.suite,
    model,
    realModel,
    recovery,
    ciSmoke,
    leaseMs: recovery ? 9_000 : 30_000,
    workerSlots: values["worker-slots"]
      ? number(values["worker-slots"], "worker-slots", 1, 200)
      : recovery
        ? 1
        : realModel
          ? steps[0].lanes
          : ciSmoke
            ? 2
            : 20,
    workerCount,
    diagnoseExits: values["diagnose-exits"],
    drainMs,
    steps,
    native: native ? { pgBin: values["pg-bin"], minio: values.minio, mc: values.mc } : null,
  };
}

async function main() {
  const config = configuration();
  const git = (args) =>
    execFileSync("git", args, { encoding: "utf8", cwd: new URL("..", import.meta.url) }).trim();
  const revision = {
    sha: git(["rev-parse", "HEAD"]),
    dirty: git(["status", "--porcelain", "--untracked-files=normal"]) !== "",
  };
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  await mkdir(config.output);
  try {
    await withStack(config, async (stack) => {
      console.log("隔离运行时已就绪");
      const manifest = {
        schemaVersion: 1,
        benchmarkVersion: 1,
        revision,
        scenarioVersion,
        seed: 0,
        suite: config.suite,
        environment: {
          cpu: cpus()[0]?.model ?? null,
          logicalCpus: cpus().length,
          availableCpus: availableParallelism(),
          memoryBytes: totalmem(),
          os: platform(),
          osRelease: release(),
          arch: arch(),
          node: process.version,
          pg: stack.versions.pg,
          minio: stack.versions.minio,
          images: stack.versions.images,
          topology: stack.topology,
          containerLimits: stack.containerLimits,
        },
        configuration: {
          freshDatabase: true,
          migrationVersion: stack.versions.migration,
          processes: { api: 1, worker: config.workerCount, scheduler: 1, driverAndMocks: 1 },
          worker: {
            maxConcurrentRuns: config.workerSlots,
            userMaxConcurrentRunsPerTenant: 2,
            pollMs: 100,
            leaseMs: config.leaseMs,
          },
          databasePools: {
            apiRuntime: 10,
            apiTeamCoordinator: 10,
            workerRuntime: 10,
            workerCoordinator: 2,
            schedulerRuntime: 10,
            schedulerBlob: 2,
            schedulerDirectory: 2,
            benchmarkObserver: 1,
            ...(config.recovery ? { recoveryAttemptObserver: 1 } : {}),
          },
          historyTitleGeneration: false,
          memory: false,
          compaction: false,
          telemetrySampleRate: 0,
          observations: {
            capacityIntervalMs,
            postgresCommitTimestamps: stack.postgresCommitTimestamps,
            ...(config.drainMs ? { resourceIntervalMs: 15_000, drainMs: config.drainMs } : {}),
          },
          model: config.realModel
            ? {
                protocol: "openai-completions",
                id: config.realModel.id,
                provider: config.realModel.provider,
                pricing: config.realModel.pricing,
              }
            : { protocol: "openai-completions", id: modelId, ...config.model },
          ...(config.steps.some(({ scenario }) =>
            ["long", "long-context", "mixed"].includes(scenario),
          )
            ? { longRun: modelLongRunConfiguration(config.model) }
            : {}),
          ...(config.realModel
            ? {
                evaluation: {
                  version: evaluationVersion,
                  cases: cases.map((item) => item.id),
                  scoring: "deterministic",
                  agentRevision: "deployment-default",
                  contextWindow: 32_768,
                  maxOutputTokens: 1_024,
                },
              }
            : {}),
          ...(config.recovery ? { recovery: { pgOutageMs } } : {}),
          sandbox: {
            provider: "cube-stand-in",
            template: "benchmark-fixed",
            region: null,
            quota: null,
          },
        },
        measurement: {
          startedAt: new Date().toISOString(),
          endedAt: null,
          interrupted: false,
          driverAndMocksCpuMicros: null,
        },
        steps: config.steps,
      };
      const client = createPublicClient(stack.api);
      const observePhase = createPhaseObserver(
        stack,
        manifest.configuration.observations.resourceIntervalMs,
      );
      const results = [];
      let runFailure = false;
      const cpuStart = process.cpuUsage();
      try {
        for (const step of config.steps) {
          if (controller.signal.aborted) break;
          console.log(`运行 ${step.id}`);
          if (!config.realModel && !config.recovery && !config.ciSmoke) {
            const result = await runStep(
              client,
              step,
              controller.signal,
              observePhase,
              (client, path, user, signal) => verifyArtifact(client, path, user, signal, artifact),
            );
            results.push(result);
            if (config.drainMs && !controller.signal.aborted) {
              console.log(`撤压观测 ${config.drainMs / 1000} 秒`);
              result.drain = await observePhase({ active: 0 }, async () => {
                const startedAt = new Date().toISOString();
                const start = performance.now();
                await sleep(config.drainMs, undefined, { signal: controller.signal }).catch(
                  (error) => {
                    if (!controller.signal.aborted) throw error;
                  },
                );
                const elapsedMs = performance.now() - start;
                return {
                  startedAt,
                  elapsedMs,
                  windowMs: Math.min(elapsedMs, config.drainMs),
                  samples: [],
                };
              });
            }
            continue;
          }
          const streams = { active: 0 };
          let result;
          const measure = await observePhase(streams, async () => {
            if (config.ciSmoke) {
              result = await config.ciSmoke.run(client, step, controller.signal, streams);
            } else if (config.realModel) {
              result = await runEvaluation(
                client,
                stack,
                step,
                controller.signal,
                config.realModel.pricing,
                streams,
              );
            } else {
              result = await runRecovery(
                client,
                stack,
                step,
                controller.signal,
                config.recovery,
                streams,
              );
            }
            return result.measure;
          });
          results.push({ ...result, measure });
        }
      } catch {
        runFailure = true;
        console.error(
          `档位 ${config.steps[results.length]?.id ?? results.at(-1)?.step.id} 准备或执行失败`,
        );
      } finally {
        manifest.measurement.endedAt = new Date().toISOString();
        manifest.measurement.interrupted = controller.signal.aborted || runFailure;
        manifest.measurement.driverAndMocksCpuMicros = process.cpuUsage(cpuStart);
        const summary = await writeReport(
          config.output,
          manifest,
          results,
          stack.modelStats,
          stack.sandboxStats,
        );
        if (
          manifest.measurement.interrupted ||
          summary.steps.some((step) => step.assertions.passed === false)
        )
          process.exitCode = 1;
        console.log(`结果已写入 ${config.output}`);
        if (config.ciSmoke) await verifyCiSmokeReport(config.output, config.steps);
      }
    });
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
