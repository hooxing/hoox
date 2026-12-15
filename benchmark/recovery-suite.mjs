import { setTimeout as sleep } from "node:timers/promises";
import { createLane, submitRun } from "./load-driver.mjs";
import { requestDigests, userText } from "./real-model.mjs";
import { artifact, artifactCommand, artifactPath } from "./scenarios.mjs";
import { measuredStep, runEvidence, verifyArtifact } from "./verification.mjs";

const finalReply = "RECOVERY-DELIVERED";
const successorReply = "RECOVERY-SUCCESSOR";
const controlReply = "RECOVERY-OTHER-TENANT";
export const pgOutageMs = 3_000;
const stepCases = [
  ["worker-kill", 2],
  ["worker-restart", 2],
  ["api-restart", 2],
  ["postgres-outage", 2],
  ["sandbox-loss", 3],
  ["model-backoff", 3],
  ["model-stream-drop", 2],
];
export const recoverySteps = (step) =>
  stepCases.map(([id, count]) => ({ ...step, id, count, scenario: "recovery" }));

const inputFor = (id, role) =>
  "[hoox-recovery/" +
  id +
  "/" +
  role +
  "]\n" +
  (role === "head"
    ? `${Array.from(
        { length: 80 },
        (_, index) =>
          "Fixture reference " +
          (index + 1) +
          " describes the same fixed benchmark delivery in an isolated workspace.",
      ).join("\n")}\n请生成并交付基准测试文件。`
    : "请确认基准测试任务。");

const stamp = () => ({ at: new Date().toISOString(), monotonicMs: performance.now() });
const marker = /^\[hoox-recovery\/([a-z-]+)\/(head|successor|control)\]/u;

async function until(predicate, signal) {
  while (!predicate()) await sleep(20, undefined, { signal });
}

export function createRecoveryModel() {
  let active;
  return {
    begin(id) {
      active = {
        id,
        checkpoint: [],
        released: false,
        observe: false,
        successor: null,
        control: null,
        injected: [],
        availabilityAt: null,
        progress: null,
      };
      return active;
    },
    async script(messages, signal, tools) {
      // 接手时 Runtime 会在末尾追加恢复说明，按原始合成输入识别用例。
      const userIndex = messages.findLastIndex(
        (message) => message.role === "user" && marker.test(userText(message)),
      );
      const match = marker.exec(userText(messages[userIndex]));
      if (!match || match[1] !== active?.id) return undefined;
      const state = active;
      if (match[2] === "successor") {
        state.successor ??= stamp();
        return { text: successorReply };
      }
      if (match[2] === "control") {
        state.control ??= stamp();
        return { text: controlReply };
      }
      const relevant = messages.slice(userIndex + 1);
      const emitted = (name) =>
        relevant.some(
          (message) =>
            message.role === "tool" &&
            relevant.some((prior) =>
              prior.tool_calls?.some(
                (call) => call.id === message.tool_call_id && call.function.name === name,
              ),
            ),
        );
      const commandDone = emitted("exec_command");
      const deliveryDone = emitted("deliver_file");
      const sandboxLost = state.id === "sandbox-loss";
      if (sandboxLost ? !commandDone : deliveryDone) {
        state.checkpoint.push({
          ...stamp(),
          ...requestDigests({ messages: messages.slice(0, userIndex + 1), tools }),
        });
        await until(() => state.released, signal);
        const faults =
          {
            "model-backoff": ["429", "503"],
            "model-stream-drop": ["drop"],
          }[state.id] ?? [];
        const fault = faults[state.injected.length];
        if (fault) {
          state.injected.push({ type: fault, ...stamp() });
          if (state.injected.length === faults.length) state.availabilityAt = stamp();
          return { text: finalReply, fault };
        }
        if (state.availabilityAt) state.progress ??= stamp();
      }
      if (!commandDone) return { tool: "exec_command", arguments: { cmd: artifactCommand } };
      if (!deliveryDone)
        return { tool: "deliver_file", arguments: { path: artifactPath, name: artifact.name } };
      return { text: finalReply };
    },
  };
}

export async function runRecovery(client, stack, step, parentSignal, mock, streams) {
  const stage = mock.begin(step.id);
  const controller = new AbortController();
  const signal = AbortSignal.any([
    parentSignal,
    controller.signal,
    AbortSignal.timeout(step.timeoutMs),
  ]);
  const measurement = measuredStep(step);
  const pending = [];
  const start = performance.now();
  let faultAt = null;
  let head;
  let successor;
  let control;
  let receipt;
  let isolated = null;
  let stageError = null;
  let attempts = [];
  let artifactSha256 = null;
  let nextMeaningfulEventAt = null;
  let postgresReadyAt = null;
  let supervisedRestarts = [];
  const modelBefore = { ...stack.modelStats };
  const creationCount = stack.sandboxStats.created;
  let index = 0;

  function send(lane, role, onReceipt) {
    const evidence = runEvidence();
    const task = submitRun(client, lane, step, "measure", measurement.schedule(index++), signal, {
      streams,
      input: inputFor(step.id, role),
      onEvent(event, attemptId) {
        evidence.onEvent(event, attemptId);
        if (
          role === "head" &&
          stage.availabilityAt &&
          Date.parse(event.occurredAt) >= Date.parse(stage.availabilityAt.at) &&
          ((event.type === "message.delta" && event.payload.delta.length > 0) ||
            (event.type === "tool.completed" && event.payload.isError === false))
        )
          nextMeaningfulEventAt ??= event.occurredAt;
      },
      async beforeObserve(value) {
        onReceipt?.(value);
        await until(() => stage.observe, value.signal);
      },
      async afterObserve({ sample, path, signal }) {
        if (role === "head" && sample.result === "succeeded")
          artifactSha256 = await verifyArtifact(client, path, lane.user, signal, artifact);
      },
    }).then((sample) => {
      const expected = { head: finalReply, successor: successorReply, control: controlReply }[role];
      sample.recovery = {
        role,
        replyPassed: evidence.replyMatches(expected),
        uniqueEvents: evidence.uniqueEvents(),
      };
      measurement.samples.push(sample);
      return sample;
    });
    pending.push(task);
    return task;
  }

  try {
    const lane = await createLane(client, `bench-recovery-${step.id}`, step, signal);
    let seedId;
    if (step.id === "sandbox-loss") {
      stageError = "sandbox_seed";
      const seed = await submitRun(
        client,
        lane,
        { ...step, scenario: "sandbox" },
        "measure",
        measurement.schedule(index++),
        signal,
        { streams },
      );
      seed.recovery = { role: "seed" };
      measurement.samples.push(seed);
      seedId = stack.sandbox.latestSession();
      if (seed.result !== "succeeded" || !seed.toolSucceeded || !seedId) throw new Error();
    }
    stageError = "head_receipt";
    head = send(lane, "head", (value) => {
      receipt = value;
    });
    await until(() => receipt !== undefined || measurement.samples.length > index - 1, signal);
    if (!receipt) throw new Error();

    stageError = "model_checkpoint";
    await until(() => stage.checkpoint.length > 0, signal);

    stageError = "successor_receipt";
    let queued;
    successor = send(lane, "successor", ({ run }) => {
      queued = run;
    });
    await until(() => queued !== undefined || measurement.samples.length > index - 1, signal);
    if (queued?.status !== "queued") throw new Error();
    faultAt = stamp();
    stageError = "fault_injection";
    switch (step.id) {
      case "worker-kill":
        await stack.restart("worker", "SIGKILL");
        break;
      case "worker-restart":
        await stack.restart("worker", "SIGTERM");
        break;
      case "api-restart":
        await stack.restart("api", "SIGTERM");
        break;
      case "postgres-outage":
        // 保持模型检查点，避免把短停服与终态提交中断混为同一个场景。
        await stack.stopPostgres();
        try {
          await sleep(pgOutageMs, undefined, { signal });
        } finally {
          await stack.startPostgres();
        }
        postgresReadyAt = stamp().at;
        supervisedRestarts = await stack.restartExitedServices();
        break;
      case "sandbox-loss":
        stack.sandbox.losePausedSession(seedId);
        break;
      case "model-backoff": {
        const other = await createLane(client, "bench-recovery-other-tenant", step, signal);
        const denied = await client(receipt.path, other.user, signal);
        isolated = denied.status === 404;
        await denied.body?.cancel();
        stage.released = true;
        await until(() => stage.injected.length > 0, signal);
        control = send(other, "control");
        break;
      }
      case "model-stream-drop":
        break;
      default:
        throw new Error();
    }
    if (!step.id.startsWith("model-")) stage.availabilityAt = stamp();
    stage.released = true;
    stageError = "unattended_successor";
    await until(() => stage.successor !== null, signal);
    stage.observe = true;
    stageError = "observation";
    await Promise.all(pending);
    attempts = await stack.readAttempts(receipt.run);
    stageError = null;
  } catch {
    controller.abort();
  } finally {
    stage.released = true;
    stage.observe = true;
    await Promise.all(pending);
  }

  const headSample = await head;
  const nextSample = await successor;
  const controlSample = await control;
  const succeeded = (sample) =>
    sample?.result === "succeeded" && sample.recovery.replyPassed && sample.recovery.uniqueEvents;
  const fifo = Boolean(
    nextSample?.initialRunStatus === "queued" &&
      headSample?.terminalAt &&
      nextSample?.firstExecutionEventAt &&
      Date.parse(headSample.terminalAt) <= Date.parse(nextSample.firstExecutionEventAt),
  );
  const backoffPassed =
    step.id !== "model-backoff" ||
    (isolated &&
      stage.injected.length === 2 &&
      stack.modelStats.rateLimited === modelBefore.rateLimited + 1 &&
      stack.modelStats.unavailable === modelBefore.unavailable + 1 &&
      succeeded(controlSample) &&
      stage.control?.monotonicMs >= stage.injected[0].monotonicMs &&
      stage.control?.monotonicMs < stage.progress?.monotonicMs);
  const streamDropPassed =
    step.id !== "model-stream-drop" ||
    (stage.injected.length === 1 && stack.modelStats.dropped === modelBefore.dropped + 1);
  const newSandbox = step.id !== "sandbox-loss" || stack.sandboxStats.created - creationCount >= 2;
  const prefixStable =
    stage.checkpoint.length > 0 &&
    new Set(stage.checkpoint.map((entry) => entry.prefix)).size === 1;
  const requiresNewAttempt = /^worker-|^model-/u.test(step.id);
  const newAttempt = attempts.length > 1;
  const result = {
    fault: step.id,
    stageError,
    faultAt: faultAt?.at ?? null,
    dependencyReadyAt: stage.availabilityAt?.at ?? null,
    postgresReadyAt,
    nextModelProgressAt: stage.progress?.at ?? null,
    nextMeaningfulEventAt,
    successorModelAt: stage.successor?.at ?? null,
    recoveryMs:
      nextMeaningfulEventAt && stage.availabilityAt
        ? Date.parse(nextMeaningfulEventAt) - Date.parse(stage.availabilityAt.at)
        : null,
    unattendedMs: stage.successor ? stage.successor.monotonicMs - start : null,
    attempts,
    supervisedRestarts,
    injected: stage.injected.map(({ type, at }) => ({ type, at })),
    prefixSha256: stage.checkpoint[0]?.prefix ?? null,
    prefixStable,
    newAttempt,
    artifactSha256,
    isolated,
    backoffPassed,
    streamDropPassed,
    newSandbox,
    fifo,
    passed:
      stageError === null &&
      Boolean(stage.progress) &&
      nextMeaningfulEventAt !== null &&
      prefixStable &&
      streamDropPassed &&
      backoffPassed &&
      newSandbox &&
      (!requiresNewAttempt || newAttempt) &&
      fifo &&
      artifactSha256 !== null &&
      succeeded(headSample) &&
      succeeded(nextSample),
  };
  if (headSample) Object.assign(headSample.recovery, result);
  return { ...measurement.finish(), recovery: result };
}
