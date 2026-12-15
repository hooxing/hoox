import { createLane, submitRun } from "./load-driver.mjs";
import { requestHistoryExtends, summarizeUsage } from "./real-model.mjs";
import { artifact, artifactCommand, artifactPath } from "./scenarios.mjs";
import { measuredStep, runEvidence, verifyArtifact } from "./verification.mjs";

export const evaluationVersion = 2;

function todo(id, content) {
  return {
    tool: "todo_write",
    arguments: { todos: [{ id, content, status: "completed" }] },
  };
}

const artifactTools = [
  { tool: "exec_command", arguments: { cmd: artifactCommand } },
  { tool: "deliver_file", arguments: { path: artifactPath, name: artifact.name } },
];

const artifactTask =
  "先调用 exec_command，cmd 精确为 " +
  artifactCommand +
  "。用 deliver_file 发布 " +
  artifactPath +
  "，name 精确为 " +
  artifact.name +
  "。";

export const cases = [
  { id: "addition", task: "计算 17 + 25。", answer: "42" },
  {
    id: "sorting",
    task: "将 cat、ant、bee 按字母排序，用英文逗号连接，不加空格。",
    answer: "ant,bee,cat",
  },
  {
    id: "lookup",
    task: "在测试字典 A=slate，B=mint，C=amber 中查找 B，只输出其值。",
    answer: "mint",
  },
  {
    id: "extraction",
    task: "从记录 color=indigo; ticket=Q-07; size=4 中提取 ticket 的值。",
    answer: "Q-07",
  },
  { id: "counting", task: "数出序列 2,7,4,9,6 中偶数的个数，只输出数字。", answer: "3" },
  { id: "formatting", task: "将 2026 年 2 月 3 日按 YYYY-MM-DD 输出。", answer: "2026-02-03" },
  { id: "todo-review", tools: [todo("review", "Review bundle")], answer: "TODO-REVIEW" },
  { id: "todo-verify", tools: [todo("verify", "Verify fixture")], answer: "TODO-VERIFY" },
  { id: "artifact-file", task: artifactTask, tools: artifactTools, artifact, answer: "FILE-READY" },
  {
    id: "artifact-report",
    task: artifactTask,
    tools: artifactTools,
    artifact,
    answer: "REPORT-READY",
  },
  {
    id: "recall-code",
    task: "本对话的测试代码是 HARBOR-42。记住它，现在只回复 READY。",
    answer: "READY",
    next: { task: "输出上一轮约定的测试代码。", answer: "HARBOR-42" },
  },
  {
    id: "recall-label",
    task: "记住虚构项目代号 CIRRUS。现在只回复 READY。",
    answer: "READY",
    next: { task: "输出上一轮的项目代号。", answer: "CIRRUS" },
  },
];

export const evaluationRunCount = 2 * cases.reduce((sum, item) => sum + (item.next ? 2 : 1), 0);

export function caseInput(item) {
  const prefix = Array.from(
    { length: 96 },
    (_, index) =>
      "Fixture " +
      item.id +
      " entry " +
      (index + 1) +
      " records a neutral reference about harbor weather, ordinary supplies, and fictional travel schedules.",
  ).join("\n");
  const task =
    item.task ?? `调用 todo_write 一次，参数为 ${JSON.stringify(item.tools[0].arguments)}。`;
  return (
    "[hoox-benchmark/" +
    item.id +
    "]\n以下固定测试资料与任务无关。\n" +
    prefix +
    "\n任务：" +
    task +
    " 最终只输出答案本身，无需 Markdown、引号或解释。" +
    (item.tools ? ` 工具成功后最终只输出 ${item.answer}。` : "")
  );
}

function matchesArguments(actual, expected) {
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((item, index) => matchesArguments(actual[index], item))
    );
  }
  if (expected !== null && typeof expected === "object") {
    return (
      actual !== null &&
      typeof actual === "object" &&
      Object.entries(expected).every(([key, value]) => matchesArguments(actual[key], value))
    );
  }
  return actual === expected;
}

export async function runEvaluation(client, stack, step, signal, pricing, streams) {
  const measurement = measuredStep(step);
  let caseIndex = 0;

  async function measureCase(item, index) {
    let turnIndex = 2 * cases.slice(0, index).reduce((sum, prior) => sum + (prior.next ? 2 : 1), 0);
    const cohorts = {};
    for (const prefix of ["cold", "warm"]) {
      if (signal.aborted) return;
      const lane = await createLane(client, `bench-real-${item.id}`, step, signal);
      cohorts[prefix] = [];
      const turns = item.next ? [item, item.next] : [item];
      let previousRequest;
      for (const [index, turn] of turns.entries()) {
        if (signal.aborted) return;
        const capture = stack.model.capture(item.id);
        const evidence = runEvidence();
        let artifactSha256 = null;
        try {
          let deliveryMs = null;
          const scheduled = measurement.schedule(turnIndex++);
          const sample = await submitRun(client, lane, step, "measure", scheduled, signal, {
            streams,
            input:
              index === 0
                ? caseInput(item)
                : `${turn.task} 最终只输出答案本身，无需 Markdown、引号或解释。`,
            onEvent: evidence.onEvent,
            async afterObserve({ sample, path, signal }) {
              if (turn.artifact && sample.result === "succeeded") {
                artifactSha256 = await verifyArtifact(
                  client,
                  path,
                  lane.user,
                  signal,
                  turn.artifact,
                );
                if (artifactSha256 !== null) deliveryMs = performance.now() - scheduled.at;
              }
            },
          });
          const calls = capture.calls;
          const historyChecks = calls.flatMap(({ request }, callIndex) => {
            const prior = callIndex === 0 ? previousRequest : calls[callIndex - 1].request;
            return prior === undefined
              ? []
              : [requestHistoryExtends(prior, request, { strict: callIndex === 0 })];
          });
          previousRequest = calls.at(-1)?.request;
          const toolsPassed =
            turn.tools?.every(({ tool, arguments: expected }) =>
              calls.some((call) =>
                call.tools.some(
                  (invocation) =>
                    invocation.name === tool &&
                    matchesArguments(invocation.arguments, expected) &&
                    evidence.toolSucceeded(tool, invocation.id),
                ),
              ),
            ) ?? null;
          sample.usage = summarizeUsage(calls, pricing);
          sample.toolSucceeded = toolsPassed;
          sample.evaluation = {
            caseId: item.id,
            prefix,
            turn: index + 1,
            replyPassed: evidence.replyMatches(turn.answer),
            uniqueEvents: evidence.uniqueEvents(),
            toolsPassed,
            artifactPassed: turn.artifact ? artifactSha256 !== null : null,
            artifactSha256,
            deliveryMs,
            firstCallUsage: summarizeUsage(calls.slice(0, 1), pricing),
            prefixSha256: calls[0]?.prefix ?? null,
            historyPrefixStable: calls.length > 0 && historyChecks.every(Boolean),
            historyPrefixChecks: historyChecks.length,
            capabilitySha256: [...new Set(calls.map((call) => call.capability))],
            modelHttpStatuses: calls.map((call) => call.status),
            passed: false,
          };
          cohorts[prefix].push(sample);
          measurement.samples.push(sample);
          // 仍在后台执行的冷组可能重试同一前缀，只有观察到终态才提交同一用例的下一条请求。
          if (sample.runStatus === null) return;
        } finally {
          capture.close();
        }
      }
    }
    // 冷热组各自生成历史，只有首轮首次请求共享相同输入。
    const coldPrefix = cohorts.cold[0]?.evaluation.prefixSha256;
    const initialPrefixMatches =
      coldPrefix != null && coldPrefix === cohorts.warm[0]?.evaluation.prefixSha256;
    for (const samples of Object.values(cohorts)) {
      for (const sample of samples) {
        const evaluation = sample.evaluation;
        evaluation.prefixMatches = evaluation.turn === 1 ? initialPrefixMatches : null;
        evaluation.passed =
          sample.result === "succeeded" &&
          evaluation.prefixMatches !== false &&
          evaluation.historyPrefixStable &&
          evaluation.replyPassed &&
          evaluation.uniqueEvents &&
          evaluation.toolsPassed !== false &&
          evaluation.artifactPassed !== false;
      }
    }
  }

  // 保留并行槽位已完成的样本，缺失的计划样本会使断言失败。
  await Promise.allSettled(
    Array.from({ length: step.lanes }, async () => {
      while (!signal.aborted && caseIndex < cases.length) {
        const index = caseIndex++;
        await measureCase(cases[index], index);
      }
    }),
  );
  const capabilities = new Set(
    measurement.samples.flatMap(({ evaluation }) => evaluation.capabilitySha256),
  );
  for (const { evaluation } of measurement.samples) {
    evaluation.capabilityStable =
      capabilities.size === 1 && evaluation.capabilitySha256.length === 1;
    evaluation.passed &&= evaluation.capabilityStable;
  }
  return measurement.finish();
}
