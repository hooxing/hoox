import { createWriteStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { timingFields } from "./load-driver.mjs";

export function distribution(values) {
  const sorted = values
    .filter((value) => Number.isFinite(value))
    .sort((left, right) => left - right);
  const at = (fraction) => sorted[Math.ceil(fraction * sorted.length) - 1] ?? null;
  return {
    sampleCount: sorted.length,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    p99Exploratory: sorted.length < 1_000,
  };
}

const databaseFields = {
  threadQueue: "Thread 排队",
  dispatchToFirstClaim: "Dispatch → 首次领取",
  latestReadyToFirstClaim: "最近一次就绪 → 首次领取",
  firstReadyToLatestReady: "首次就绪 → 重投就绪",
  firstClaimToFirstEventCommit: "首次领取 → 首事件提交",
  firstPersistedEventToClient: "首事件提交 → 客户端",
  firstPersistedTextToClient: "首正文提交 → 客户端",
  runCreatedToTerminal: "PG 创建 → 终态",
  betweenAttempts: "Attempt 间等待",
};
const capacityFields = [
  "threadQueueDepth",
  "oldestThreadQueuedMs",
  "readyDispatchDepth",
  "oldestReadyDispatchMs",
  "delayedDispatchDepth",
  "runningRuns",
  "activeThreads",
  "sseConnections",
  "workerSlotsUsed",
  "workerSlotLimit",
  "clockDifferenceBoundMs",
];

function summarizeObservations(measure) {
  const { samples, capacity } = measure;
  const models = samples.flatMap((sample) => sample.modelCalls ?? []);
  const stages = new Map();
  for (const sample of samples) {
    const attributed = new Map();
    for (const { group, phase, durationMs, sandboxSource } of sample.stages ?? []) {
      const name = [group, phase, sandboxSource].filter(Boolean).join(".");
      attributed.set(name, (attributed.get(name) ?? 0) + durationMs);
    }
    for (const [name, durationMs] of attributed) {
      if (!stages.has(name)) stages.set(name, []);
      stages.get(name).push(durationMs);
    }
  }
  return {
    databaseTimingsMs: Object.fromEntries(
      Object.keys(databaseFields).map((key) => [
        key,
        distribution(samples.flatMap((sample) => sample.databaseTimingsMs?.[key] ?? [])),
      ]),
    ),
    systemTimingsMs: Object.fromEntries(
      ["toFirstText", "toTerminal", "toTerminalExcludingToolAndSandbox"].map((key) => [
        key,
        distribution(samples.map((sample) => sample.systemTimingsMs?.[key])),
      ]),
    ),
    upstreamTimingsMs: {
      inference: distribution(models.map((model) => model.durationMs)),
      firstText: distribution(models.map((model) => model.firstTextMs)),
    },
    stageTimingsMs: Object.fromEntries(
      [...stages].map(([key, values]) => [key, distribution(values)]),
    ),
    capacity: capacity
      ? {
          sampleCount: capacity.samples.length,
          samplingFailures: capacity.samplingFailures,
          unflushedProcesses: capacity.unflushedProcesses,
          failedDatabaseReads: capacity.failedDatabaseReads,
          peakWorkerSlots: capacity.peakSlots,
          gauges: Object.fromEntries(
            capacityFields.map((key) => {
              const values = capacity.samples.map((sample) => sample[key]);
              return [
                key,
                {
                  ...distribution(values),
                  max: values.reduce(
                    (max, value) => (Number.isFinite(value) ? Math.max(max ?? value, value) : max),
                    null,
                  ),
                },
              ];
            }),
          ),
          samples: capacity.samples,
          postgresPools: Object.fromEntries(
            Object.entries(capacity.pools).map(([name, pool]) => [
              name,
              {
                acquireMs: distribution(pool.durationMs),
                queuedAcquireMs: distribution(pool.queuedDurationMs),
                peakWaiters: pool.peakWaiters,
                failedAcquisitions: pool.failed,
              },
            ]),
          ),
        }
      : null,
    saturation: {
      http429: samples.filter((sample) => sample.httpStatus === 429).length,
      provider429: models.filter((model) => model.saturation === "provider_429").length,
      providerQuota: models.filter((model) => model.saturation === "provider_quota").length,
      upstreamMock429: measure.mock429 ?? null,
      sandboxErrors: samples.reduce((count, sample) => count + (sample.sandboxErrors ?? 0), 0),
      sandboxTerminalErrors: samples.reduce(
        (count, sample) => count + (sample.sandboxTerminalErrors ?? 0),
        0,
      ),
      sandboxToolErrors: samples.reduce(
        (count, sample) => count + (sample.sandboxToolErrors ?? 0),
        0,
      ),
      providerCalls: models.length,
      runsWithRepeatedDispatch: samples.filter((sample) => sample.dispatchAttempts > 1).length,
      claimFailures: Object.fromEntries(
        ["serialization_failure", "deadlock", "commit_unknown", "unavailable"].map((reason) => [
          reason,
          samples.reduce(
            (total, sample) =>
              total + (sample.claimFailures ?? []).filter((failure) => failure === reason).length,
            0,
          ),
        ]),
      ),
    },
  };
}

function fifoPassed(samples) {
  return (
    samples.length > 1 &&
    new Set(samples.map((sample) => sample.run)).size === samples.length &&
    samples.every((sample, index) => {
      if (sample.result !== "succeeded" || !sample.firstExecutionEventAt || !sample.terminalAt)
        return false;
      if (index === 0) return true;
      const prior = samples[index - 1];
      const receiptAt = Date.parse(sample.startedAt) + sample.timingsMs.postReceiptMs;
      return (
        sample.thread === prior.thread &&
        sample.initialRunStatus === "queued" &&
        receiptAt <= Date.parse(prior.terminalAt) &&
        Date.parse(prior.terminalAt) <= Date.parse(sample.firstExecutionEventAt)
      );
    })
  );
}

function cacheRate(usages) {
  const reported = usages.filter(
    ({ totalInput, cacheRead }) => totalInput > 0 && cacheRead !== null,
  );
  const totalInput = reported.reduce((sum, usage) => sum + usage.totalInput, 0);
  return {
    sampleCount: reported.length,
    rate: totalInput
      ? reported.reduce((sum, usage) => sum + usage.cacheRead, 0) / totalInput
      : null,
  };
}

function evaluationSummary(samples, plannedCases) {
  const groups = {};
  for (const prefix of ["cold", "warm"]) {
    const rows = samples.filter((sample) => sample.evaluation.prefix === prefix);
    const passedCases = new Set(rows.map((sample) => sample.evaluation.caseId));
    for (const sample of rows)
      if (!sample.evaluation.passed) passedCases.delete(sample.evaluation.caseId);
    const firstCalls = rows
      .filter((sample) => sample.evaluation.turn === 1)
      .map((sample) => sample.evaluation.firstCallUsage);
    const firstCallCache = cacheRate(firstCalls);
    const allCallsCache = cacheRate(rows.map((sample) => sample.usage));
    groups[prefix] = {
      plannedCases,
      passedCases: passedCases.size,
      passRate: plannedCases ? passedCases.size / plannedCases : null,
      firstCallCacheHitRate: firstCallCache.rate,
      firstCallCacheSamples: firstCallCache.sampleCount,
      historyPrefixChecks: rows.reduce(
        (sum, { evaluation }) => sum + evaluation.historyPrefixChecks,
        0,
      ),
      historyPrefixFailedRuns: rows.filter(({ evaluation }) => !evaluation.historyPrefixStable)
        .length,
      cacheHitRate: allCallsCache.rate,
      cacheHitRunSamples: allCallsCache.sampleCount,
      totalInput: distribution(rows.map((sample) => sample.usage.totalInput)),
      output: distribution(rows.map((sample) => sample.usage.output)),
      cacheRead: distribution(rows.map((sample) => sample.usage.cacheRead)),
      cacheWrite: distribution(rows.map((sample) => sample.usage.cacheWrite)),
      cost: distribution(rows.map((sample) => sample.usage.cost)),
      deliveryMs: distribution(rows.map((sample) => sample.evaluation.deliveryMs)),
    };
  }
  return groups;
}

export function summarize(results, model, sandbox, smoke, postgresCommitTimestamps = true) {
  const steps = results.map(({ step, warmup, measure, recovery, drain }) => {
    const samples = measure.samples;
    const results = {
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      client_timeout: 0,
      client_cancelled: 0,
      http_error: 0,
      unobserved: 0,
    };
    for (const sample of samples) results[sample.result]++;
    const acceptedCount = samples.filter((sample) => sample.accepted).length;
    const terminalCount = results.succeeded + results.failed + results.cancelled;
    const withinWindow = (sample, ms) =>
      ms !== null && sample.startedOffsetMs + ms <= measure.windowMs;
    const attemptsInWindow = samples.filter((sample) => withinWindow(sample, 0)).length;
    const acceptedInWindow = samples.filter(
      (sample) => sample.accepted && withinWindow(sample, sample.timingsMs.postReceiptMs),
    ).length;
    const successfulInWindow = samples.filter(
      (sample) =>
        sample.result === "succeeded" && withinWindow(sample, sample.timingsMs.terminalMs),
    ).length;
    const windowSeconds = measure.windowMs / 1000;
    const fifo =
      step.scenario === "fifo" ? samples.length === step.count && fifoPassed(samples) : null;
    const toolSamples = samples.filter((sample) => typeof sample.toolSucceeded === "boolean");
    const tool = toolSamples.length
      ? toolSamples.every((sample) => sample.toolSucceeded) &&
        (!smoke ||
          step.scenario !== "sandbox" ||
          (sandbox.commandsExecuted === step.count &&
            sandbox.created === 1 &&
            sandbox.resumed === 1))
      : null;
    const deliverySamples = samples.filter(({ scenario }) => scenario === "sandbox-artifact");
    const deliveryPassed = deliverySamples.length
      ? deliverySamples.every(({ delivery }) => Boolean(delivery?.sha256))
      : null;
    const longSamples = samples.filter(({ scenario }) => scenario === "long");
    const longPassed = longSamples.length
      ? longSamples.every(
          ({ result, sseReconnects }) => result === "succeeded" && sseReconnects > 0,
        )
      : null;
    const workloadEntries =
      step.scenario === "mixed"
        ? Object.entries(Object.groupBy(samples, ({ scenario }) => scenario))
        : [];
    const hotTenant =
      step.scenario === "mixed" ? samples.filter(({ actor }) => actor.endsWith("-hot")) : [];
    const smokePassed = smoke
      ? samples.length === step.count &&
        samples.every(
          (sample) =>
            sample.result === "succeeded" &&
            timingFields.every((key) => sample.timingsMs[key] !== null),
        )
      : null;
    const ciSmokeChecks =
      measure.tenantIsolation === undefined
        ? {}
        : {
            reply: samples.every((sample) => sample.smoke.reply),
            eventDedupe: samples.every((sample) => sample.smoke.eventDedupe),
            tenantIsolation: measure.tenantIsolation,
            ...(measure.historyPrefixStable === undefined
              ? {}
              : {
                  historyPrefixStable: measure.historyPrefixStable,
                  artifactPassed: measure.artifactPassed,
                }),
          };
    const evaluation =
      step.scenario === "evaluation"
        ? samples.length === step.count && samples.every((sample) => sample.evaluation.passed)
        : null;
    const observationsPassed =
      smoke && measure.capacity
        ? measure.capacity.samples.length > 0 &&
          measure.capacity.unflushedProcesses === 0 &&
          measure.capacity.failedDatabaseReads === 0 &&
          samples.every(
            (sample) =>
              (!postgresCommitTimestamps ||
                (sample.databaseTimingsMs?.firstPersistedEventToClient != null &&
                  sample.databaseTimingsMs?.firstPersistedTextToClient != null)) &&
              sample.systemTimingsMs?.toFirstText != null &&
              sample.systemTimingsMs?.toTerminal != null,
          )
        : null;
    return {
      id: step.id,
      scenario: step.scenario,
      mode: step.mode,
      window: {
        startedAt: measure.startedAt,
        durationMs: measure.windowMs,
        elapsedMs: measure.elapsedMs,
        warmupSamples: warmup?.samples.length ?? 0,
      },
      scheduledCount: measure.scheduledCount,
      sampleCount: samples.length,
      acceptedCount,
      terminalCount,
      results,
      denominators: { submitted: samples.length, accepted: acceptedCount },
      rates: {
        timeout: samples.length ? results.client_timeout / samples.length : null,
        successOfAccepted: acceptedCount ? results.succeeded / acceptedCount : null,
        offeredPerSecond: windowSeconds ? attemptsInWindow / windowSeconds : null,
        acceptedPerSecond: windowSeconds ? acceptedInWindow / windowSeconds : null,
        completedPerMinute: windowSeconds ? (successfulInWindow * 60) / windowSeconds : null,
        arrivalDeviationPerSecond:
          windowSeconds && step.arrivalRate !== null
            ? attemptsInWindow / windowSeconds - step.arrivalRate
            : null,
      },
      timingsMs: Object.fromEntries(
        timingFields.map((key) => [
          key,
          distribution(samples.map((sample) => sample.timingsMs[key])),
        ]),
      ),
      clientQueueMs: distribution(samples.map((sample) => sample.clientQueueMs)),
      ...summarizeObservations(measure),
      ...(step.scenario === "mixed"
        ? {
            workloads: Object.fromEntries(
              workloadEntries.map(([scenario, rows]) => [
                scenario,
                {
                  sampleCount: rows.length,
                  succeeded: rows.filter((sample) => sample.result === "succeeded").length,
                  completedPerMinute: windowSeconds
                    ? (rows.filter(
                        (sample) =>
                          sample.result === "succeeded" &&
                          withinWindow(sample, sample.timingsMs.terminalMs),
                      ).length *
                        60) /
                      windowSeconds
                    : null,
                  timingsMs: Object.fromEntries(
                    timingFields.map((key) => [
                      key,
                      distribution(rows.map((sample) => sample.timingsMs[key])),
                    ]),
                  ),
                },
              ]),
            ),
            hotTenant: {
              submitted: hotTenant.length,
              queued: hotTenant.filter(({ initialRunStatus }) => initialRunStatus === "queued")
                .length,
            },
          }
        : {}),
      ...(deliverySamples.length
        ? { deliveryMs: distribution(deliverySamples.map(({ delivery }) => delivery?.latencyMs)) }
        : {}),
      ...(longSamples.length
        ? {
            longRuns: longSamples.map(
              ({ completedToolTurns, sseReconnects, observedAttempts }) => ({
                completedToolTurns,
                sseReconnects,
                observedAttempts,
              }),
            ),
          }
        : {}),
      ...(measure.resources
        ? {
            resources: {
              idle: warmup?.resources?.[0] ?? measure.resources[0] ?? null,
              measure: measure.resources,
              failures: measure.resourceFailures,
            },
          }
        : {}),
      ...(drain
        ? {
            drain: {
              startedAt: drain.startedAt,
              elapsedMs: drain.elapsedMs,
              capacity: summarizeObservations(drain).capacity,
              resources: drain.resources,
              resourceFailures: drain.resourceFailures,
            },
          }
        : {}),
      assertions: {
        fifo: recovery?.fifo ?? fifo,
        tool,
        observations: observationsPassed,
        ...(deliveryPassed === null ? {} : { delivery: deliveryPassed }),
        ...(longPassed === null ? {} : { long: longPassed }),
        ...ciSmokeChecks,
        passed:
          recovery?.passed ??
          evaluation ??
          ([
            fifo,
            tool,
            smokePassed,
            observationsPassed,
            deliveryPassed,
            longPassed,
            ...Object.values(ciSmokeChecks),
          ].includes(false)
            ? false
            : (fifo ?? tool ?? smokePassed)),
      },
    };
  });
  return {
    schemaVersion: 1,
    steps,
    capacityKnee: null,
    evaluationDelta: null,
    upstream: { ...model },
    sandbox: { ...sandbox },
  };
}

const rounded = (value) => (value === null ? "—" : value.toFixed(1));
const formatDistribution = ({ p50, p95, p99, sampleCount, p99Exploratory }) =>
  `${rounded(p50)} / ${rounded(p95)} / ${rounded(p99)}${p99Exploratory && p99 !== null ? "*" : ""} (${sampleCount})`;

export async function writeReport(directory, manifest, results, model, sandbox) {
  const summary = summarize(
    results,
    model,
    sandbox,
    manifest.suite === "smoke" || manifest.suite === "ci-smoke",
    manifest.configuration.observations?.postgresCommitTimestamps,
  );
  const samples = results.flatMap(({ warmup, measure }) => [
    ...(warmup?.samples ?? []),
    ...measure.samples,
  ]);
  const extras = [];
  if (manifest.suite === "real") {
    summary.evaluation = evaluationSummary(samples, manifest.configuration.evaluation.cases.length);
    extras.push(
      "| 前缀 | 通过用例 | 首次模型调用 KV 命中率（样本数） | 总输入 Token P50 | 输出 Token P50 | 单 Run 费用 P95 |",
      "| --- | --- | --- | --- | --- | --- |",
      ...Object.entries(summary.evaluation).map(([prefix, group]) => {
        const rate = group.firstCallCacheHitRate;
        const cost = group.cost.p95;
        return `| ${prefix} | ${group.passedCases}/${group.plannedCases} | ${rate === null ? "—" : `${rounded(100 * rate)}%`} (${group.firstCallCacheSamples}) | ${rounded(group.totalInput.p50)} | ${rounded(group.output.p50)} | ${cost === null ? "—" : `${cost.toFixed(6)} ${manifest.configuration.model.pricing.currency}`} |`;
      }),
    );
  }
  if (manifest.suite === "recovery") {
    summary.recovery = results.map((result) => result.recovery);
    extras.push(
      "| 故障 | 就绪至首个持久化进展 (ms) | Attempt 数 | 无人值守后继 | 交付 |",
      "| --- | --- | --- | --- | --- |",
      ...summary.recovery.map(
        (row) =>
          `| ${row.fault} | ${rounded(row.recoveryMs)} | ${row.attempts.length} | ${row.fifo ? "通过" : "失败"} | ${row.artifactSha256 ? "通过" : "失败"} |`,
      ),
    );
  }
  const rows = summary.steps.map(
    (step) =>
      `| ${step.id} / ${step.scenario} | ${step.results.succeeded}/${step.acceptedCount}/${step.sampleCount} | ${step.results.client_timeout} / ${step.results.unobserved} | ${timingFields.map((key) => formatDistribution(step.timingsMs[key])).join(" | ")} | ${rounded(step.rates.completedPerMinute)} | ${step.assertions.passed === null ? "—" : step.assertions.passed ? "通过" : "失败"} |`,
  );
  const report = [
    "# Hoox Benchmark",
    "",
    `- 版本 \`${manifest.revision.sha.slice(0, 12)}\`${manifest.revision.dirty ? "（含未提交改动）" : ""} · ${manifest.environment.os}/${manifest.environment.arch} · ${manifest.environment.availableCpus} CPU · ${manifest.environment.topology}`,
    `- 窗口 ${manifest.measurement.startedAt} 至 ${manifest.measurement.endedAt}${manifest.measurement.interrupted ? "（中断）" : ""}`,
    manifest.suite === "real"
      ? `- 真实模型 ${manifest.configuration.model.id} 收到 ${model.requests} 次请求。沙箱替身完成 ${sandbox.commandsExecuted} 次固定命令。`
      : `- 模拟首分片 ${manifest.configuration.model.firstTokenMs} ms，每 ${manifest.configuration.model.chunkIntervalMs} ms 一段，共 ${manifest.configuration.model.chunks} 段。模型收到 ${model.requests} 次请求，最大定时写入偏差 ${rounded(model.maxWriteDelayMs)} ms。沙箱完成 ${sandbox.commandsExecuted} 次固定命令。`,
    "",
    "| 档位 | 成功/受理/提交 | 超时 / 未观察 | POST | 首 SSE 帧 | 首持久事件 | 首字 | 终态 | 完成/分钟 | 断言 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "延迟列为 P50 / P95 / P99（样本数），单位 ms。* 表示 P99 样本少于 1,000。吞吐只统计测量窗口内成功的任务，延迟包含排空期间收到的样本。错误结果及各档窗口见 summary.json。",
    "",
    ...extras,
    "",
    "## 分段延迟",
    "",
    "| 档位 | 阶段 | P50 / P95 / P99（样本数） |",
    "| --- | --- | --- |",
    ...summary.steps.flatMap((step) =>
      [
        ...Object.entries(databaseFields).map(([key, title]) => [
          title,
          step.databaseTimingsMs[key],
        ]),
        ["上游首正文", step.upstreamTimingsMs.firstText],
        ["上游完整调用", step.upstreamTimingsMs.inference],
        ["首字前系统开销", step.systemTimingsMs.toFirstText],
        ["终态前系统开销", step.systemTimingsMs.toTerminal],
        [
          "终态前系统开销（扣除工具执行与沙箱创建/连接）",
          step.systemTimingsMs.toTerminalExcludingToolAndSandbox,
        ],
        ...Object.entries(step.stageTimingsMs).filter(([key]) =>
          /^(startup\.total|execution\.(runtime_persist|sandbox_prepare\..+|tool_execute))$/u.test(
            key,
          ),
        ),
      ]
        .filter(([, values]) => values.sampleCount > 0)
        .map(([title, values]) => `| ${step.id} | ${title} | ${formatDistribution(values)} |`),
    ),
    "",
    "| 档位 | 多次 Dispatch 的 Run | 领取序列化失败 | 领取死锁 | 领取提交未知 | 其他领取失败 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...summary.steps
      .filter((step) => step.capacity)
      .map(
        ({ id, saturation }) =>
          `| ${id} | ${saturation.runsWithRepeatedDispatch} | ${saturation.claimFailures.serialization_failure} | ${saturation.claimFailures.deadlock} | ${saturation.claimFailures.commit_unknown} | ${saturation.claimFailures.unavailable} |`,
      ),
    "",
    "## 容量与饱和",
    "",
    "| 档位 | Thread 队深 / 最老 ms | Dispatch 就绪队深 / 最老 ms / 延迟队深 | Worker 已用 / 上限 | 执行中 Run / 活跃 Thread / SSE | HTTP 429 / 模型 429 / 配额 / 沙箱错误 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...summary.steps
      .filter((step) => step.capacity)
      .map(({ id, capacity, saturation }) => {
        const peak = (...keys) => keys.map((key) => capacity.gauges[key].max ?? "—").join(" / ");
        return `| ${id} | ${peak("threadQueueDepth")} / ${rounded(capacity.gauges.oldestThreadQueuedMs.max)} | ${peak("readyDispatchDepth")} / ${rounded(capacity.gauges.oldestReadyDispatchMs.max)} / ${peak("delayedDispatchDepth")} | ${capacity.peakWorkerSlots ?? "—"} / ${peak("workerSlotLimit")} | ${peak("runningRuns", "activeThreads", "sseConnections")} | ${saturation.http429} / ${saturation.provider429} / ${saturation.providerQuota} / ${saturation.sandboxErrors} |`;
      }),
    "",
    "| 档位 | PG 池 | 取连接 P95 ms（样本数） | 排队取连接 P95 ms（样本数） | 等待者峰值 | 取连接失败 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...summary.steps.flatMap((step) =>
      Object.entries(step.capacity?.postgresPools ?? {}).map(
        ([name, pool]) =>
          `| ${step.id} | ${name} | ${rounded(pool.acquireMs.p95)} (${pool.acquireMs.sampleCount}) | ${rounded(pool.queuedAcquireMs.p95)} (${pool.queuedAcquireMs.sampleCount}) | ${pool.peakWaiters} | ${pool.failedAcquisitions} |`,
      ),
    ),
    "",
    "容量表为测量与排空期间峰值。队列和连接数按间隔采样，Worker 槽位峰值和 PG 等待者峰值通过状态变化记录。时钟误差上界、采样失败、沙箱细分阶段及模拟上游实际 429 次数见 summary.json。",
    "",
  ].join("\n");
  const files = {
    "manifest.json": `${JSON.stringify(manifest, null, 2)}\n`,
    "summary.json": `${JSON.stringify(summary, null, 2)}\n`,
    "report.md": report,
  };
  function* lines() {
    for (const sample of samples) yield `${JSON.stringify(sample)}\n`;
  }
  await Promise.all([
    ...Object.entries(files).map(([name, content]) =>
      writeFile(join(directory, name), content, { flag: "wx" }),
    ),
    pipeline(lines(), createWriteStream(join(directory, "runs.ndjson"), { flags: "wx" })),
  ]);
  return summary;
}
