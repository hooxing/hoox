import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createLane, submitRun, timingFields } from "./load-driver.mjs";
import { mockTextChunk, scriptedLoadReply } from "./mock-openai.mjs";
import { requestHistoryExtends, userText } from "./real-model.mjs";
import { artifact, inputs } from "./scenarios.mjs";
import { measuredStep, runEvidence, verifyArtifact } from "./verification.mjs";

const fifoHeadInput = "请输出同线程队首的固定基准测试正文。";
const prefixFollowup = "请在同线程再次输出固定的基准测试正文。";
const prefixToolReasoning = "固定工具推理。";

export function createCiSmoke(step, chunks) {
  let successorAccepted = false;
  const prefixRequests = [];
  return {
    steps: [
      { ...step, id: "single", scenario: "chat" },
      { ...step, id: "fifo", scenario: "fifo", count: 2, lanes: 2 },
      { ...step, id: "tool", scenario: "tool" },
      { ...step, id: "prefix", scenario: "chat", count: 2 },
    ],
    async script(messages, signal, tools) {
      const input = userText(messages.findLast(({ role }) => role === "user"));
      if (input === inputs["sandbox-artifact"] || input === prefixFollowup) {
        prefixRequests.push({ messages, tools });
        const reply = scriptedLoadReply(messages);
        if (reply) return { ...reply, reasoning: prefixToolReasoning };
      }
      if (userText(messages.at(-1)) === fifoHeadInput) {
        // 队首必须在后继收到回执时仍未完成，避免用模拟延迟保证排队。
        while (!successorAccepted) await sleep(20, undefined, { signal });
      }
    },
    async run(client, step, signal, streams) {
      const lane = await createLane(client, `bench-ci-${step.id}`, step, signal);
      const measurement = measuredStep(step);
      let tenantIsolation = null;
      let artifactPassed = null;
      const send = async (index, options) => {
        const evidence = runEvidence();
        const sample = await submitRun(
          client,
          lane,
          step,
          "measure",
          measurement.schedule(index),
          signal,
          {
            streams,
            ...options,
            onEvent: evidence.onEvent,
            resumeAfterFirstEvent: true,
          },
        );
        sample.smoke = {
          reply: evidence.replyMatches(mockTextChunk.repeat(chunks)),
          eventDedupe: sample.sseReconnects > 0 && evidence.uniqueEvents(),
        };
        measurement.samples.push(sample);
      };
      if (step.scenario === "fifo") {
        const posted = Promise.withResolvers();
        const head = send(0, { input: fifoHeadInput, posted: posted.resolve });
        await posted.promise;
        const successor = send(1, {
          beforeObserve() {
            successorAccepted = true;
          },
          async afterObserve({ path, signal }) {
            const threadPath = `/v1/threads/${encodeURIComponent(lane.thread)}`;
            const responses = await Promise.all(
              [threadPath, `${path}/events/stream`].map(async (target) => {
                const response = await client(target, "bench-ci-other-tenant", signal);
                await response.body?.cancel();
                return response.status === 404;
              }),
            );
            tenantIsolation = responses.every(Boolean);
          },
        }).finally(() => {
          successorAccepted = true;
        });
        await Promise.all([head, successor]);
      } else if (step.id === "prefix") {
        await send(0, {
          input: inputs["sandbox-artifact"],
          async afterObserve({ path, signal }) {
            artifactPassed =
              (await verifyArtifact(client, path, lane.user, signal, artifact)) !== null;
          },
        });
        await send(1, { input: prefixFollowup });
      } else {
        await send(0);
      }
      const result = measurement.finish();
      result.measure.tenantIsolation = step.scenario === "fifo" ? tenantIsolation === true : null;
      if (step.id === "prefix") {
        result.measure.artifactPassed = artifactPassed === true;
        result.measure.historyPrefixStable =
          prefixRequests.length === 4 &&
          prefixRequests[1].messages.at(-2)?.reasoning_content === prefixToolReasoning &&
          prefixRequests
            .slice(1)
            .every((request, index) =>
              requestHistoryExtends(prefixRequests[index], request, { strict: true }),
            ) &&
          prefixRequests.at(-1).messages.at(-2)?.role === "assistant";
      }
      return result;
    },
  };
}

export async function verifyCiSmokeReport(directory, steps) {
  const read = (file) => readFile(join(directory, file), "utf8");
  const manifest = JSON.parse(await read("manifest.json"));
  const runs = (await read("runs.ndjson"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const summary = JSON.parse(await read("summary.json"));
  const report = await read("report.md");
  const check = (condition, field) => {
    if (!condition) throw new Error(`CI 冒烟报告校验失败（${field}）`);
  };
  check(
    manifest.schemaVersion === 1 && manifest.suite === "ci-smoke",
    "manifest.schemaVersion / suite",
  );
  check(
    manifest.measurement?.interrupted === false && manifest.measurement.endedAt,
    "manifest.measurement",
  );
  check(
    manifest.revision?.sha && manifest.environment?.pg && manifest.configuration?.migrationVersion,
    "manifest.revision / environment / configuration",
  );
  check(summary.schemaVersion === 1 && summary.steps?.length === steps.length, "summary.steps");
  for (const [index, step] of steps.entries()) {
    const samples = runs.filter((run) => run.step === step.id);
    check(samples.length === step.count, `runs.${step.id}`);
    for (const run of samples) {
      check(
        run.schemaVersion === 1 && run.run && run.thread,
        `runs.${step.id}.schemaVersion / run / thread`,
      );
      check(
        run.runStatus === "succeeded" &&
          timingFields.every((field) => Number.isFinite(run.timingsMs?.[field])),
        `runs.${step.id}.runStatus / timingsMs`,
      );
      check(
        run.modelCalls?.length &&
          run.databaseTimingsMs &&
          Object.hasOwn(run.databaseTimingsMs, "firstPersistedEventToClient") &&
          run.systemTimingsMs &&
          Object.hasOwn(run.systemTimingsMs, "toTerminal"),
        `runs.${step.id}.modelCalls / databaseTimingsMs / systemTimingsMs`,
      );
    }
    const result = summary.steps[index];
    check(
      result.id === step.id &&
        result.sampleCount === step.count &&
        result.terminalCount === step.count,
      `summary.${step.id}.sampleCount / terminalCount`,
    );
    check(
      timingFields.every((field) => Object.hasOwn(result.timingsMs?.[field] ?? {}, "p95")) &&
        result.capacity &&
        result.rates &&
        typeof result.assertions?.passed === "boolean",
      `summary.${step.id}.timingsMs / capacity / rates / assertions`,
    );
    if (step.id === "prefix")
      check(
        result.assertions.historyPrefixStable === true && result.assertions.artifactPassed === true,
        "summary.prefix.assertions",
      );
    check(report.includes(`| ${step.id} / ${step.scenario} |`), `report.${step.id}`);
  }
  check(runs.length === steps.reduce((total, step) => total + step.count, 0), "runs 样本总数");
}
