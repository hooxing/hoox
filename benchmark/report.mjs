import { writeFile } from "node:fs/promises";
import { join } from "node:path";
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

export function summarize(results, model, sandbox, smoke) {
  const steps = results.map(({ step, warmup, measure, recovery }) => {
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
    const tool =
      !smoke || !["tool", "sandbox"].includes(step.scenario)
        ? null
        : samples.every((sample) => sample.toolSucceeded) &&
          (step.scenario !== "sandbox" ||
            (sandbox.commandsExecuted === step.count &&
              sandbox.created === 1 &&
              sandbox.resumed === 1));
    const smokePassed = smoke
      ? samples.length === step.count &&
        samples.every(
          (sample) =>
            sample.result === "succeeded" &&
            timingFields.every((key) => sample.timingsMs[key] !== null),
        )
      : null;
    const evaluation =
      step.scenario === "evaluation"
        ? samples.length === step.count && samples.every((sample) => sample.evaluation.passed)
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
      assertions: {
        fifo: recovery?.fifo ?? fifo,
        tool,
        passed:
          recovery?.passed ??
          evaluation ??
          ([fifo, tool, smokePassed].includes(false) ? false : (fifo ?? tool ?? smokePassed)),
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
  const summary = summarize(results, model, sandbox, manifest.suite === "smoke");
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
  ].join("\n");
  const files = {
    "manifest.json": `${JSON.stringify(manifest, null, 2)}\n`,
    "runs.ndjson": samples.map((sample) => `${JSON.stringify(sample)}\n`).join(""),
    "summary.json": `${JSON.stringify(summary, null, 2)}\n`,
    "report.md": report,
  };
  await Promise.all(
    Object.entries(files).map(([name, content]) =>
      writeFile(join(directory, name), content, { flag: "wx" }),
    ),
  );
  return summary;
}
