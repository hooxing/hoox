import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { inputs, longTurns, mixedLane } from "./scenarios.mjs";

export const timingFields = [
  "postReceiptMs",
  "firstSseFrameMs",
  "firstPersistedEventMs",
  "firstTextDeltaMs",
  "terminalMs",
];
const terminalStatuses = new Set(["succeeded", "failed", "cancelled"]);
const fingerprint = (id) => createHash("sha256").update(id).digest("hex");
const elapsed = (start) => performance.now() - start;
const validStatus = (status) =>
  terminalStatuses.has(status) ||
  status === "running" ||
  status === "queued" ||
  status === "waiting";
const expectedTool = {
  tool: "todo_write",
  sandbox: "exec_command",
  "sandbox-artifact": "deliver_file",
  long: "todo_write",
  "long-context": "todo_write",
};
export const observationKeys = Symbol("本地观测关联键");

class HttpFailure extends Error {
  constructor(status) {
    super("公共 API 请求失败");
    this.status = status;
  }
}

export function createPublicClient({ origin, apiKey }) {
  // 凭据只随请求发往本轮回环 API，禁止跟随重定向。
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(origin))
    throw new Error("基准测试要求字面 IPv4 回环 API 地址");
  return (path, user, signal, body, cursor) =>
    fetch(`${origin}${path}`, {
      method: body === undefined ? "GET" : "POST",
      signal,
      redirect: "error",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "hoox-end-user": user,
        ...(cursor === undefined ? {} : { "last-event-id": cursor }),
        ...(body === undefined
          ? {}
          : { "content-type": "application/json", "idempotency-key": randomUUID() }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

export async function data(response) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpFailure(response.status);
  }
  const { data: result } = await response.json();
  return result;
}

export async function* sseFrames(body) {
  let pending = "";
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) return;
      pending += next.value;
      let delimiter = /\r?\n\r?\n/u.exec(pending);
      while (delimiter) {
        const raw = pending.slice(0, delimiter.index);
        pending = pending.slice(delimiter.index + delimiter[0].length);
        delimiter = /\r?\n\r?\n/u.exec(pending);
        if (!raw) continue;
        const lines = raw.split(/\r?\n/u);
        const value = (field) =>
          lines
            .find((line) => line.startsWith(`${field}:`))
            ?.slice(field.length + 1)
            .replace(/^ /u, "");
        const body = lines
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /u, ""))
          .join("\n");
        if (body.length === 0) continue;
        yield { event: value("event"), id: value("id"), data: body };
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function observe(client, path, user, signal, start, sample, streams, options) {
  let cursor;
  let disconnects = 0;
  let resumeAfterFirstEvent = options.resumeAfterFirstEvent;
  const attempts = new Set();
  const lastSequenceByAttempt = new Map();
  while (!signal.aborted) {
    let renew = false;
    let connected = false;
    let disconnectKind = "eof";
    try {
      const response = await client(`${path}/events/stream`, user, signal, undefined, cursor);
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new HttpFailure(response.status);
      }
      connected = true;
      streams.active++;
      for await (const frame of sseFrames(response.body)) {
        const time = elapsed(start);
        const receivedAt = Date.now();
        sample.timingsMs.firstSseFrameMs ??= time;
        if (frame.event === "end") {
          renew = JSON.parse(frame.data).reason === "renew";
          if (!renew) disconnectKind = "end_before_terminal";
          break;
        }
        if (frame.event !== "run-events") continue;
        cursor = frame.id ?? cursor;
        const { run, page } = JSON.parse(frame.data);
        if (!validStatus(run.status) || !Array.isArray(page.items))
          throw new Error("无效 Run 事件帧");
        if (page.attemptId) attempts.add(page.attemptId);
        sample.observedAttempts = attempts.size;
        if (page.items.length > 0 && sample.timingsMs.firstPersistedEventMs === null) {
          sample.timingsMs.firstPersistedEventMs = time;
          sample[observationKeys].firstEvent = [page.attemptId, page.items[0].sequence, receivedAt];
        }
        for (const item of page.items) {
          if (page.attemptId && Number.isSafeInteger(item.sequence)) {
            const previous = lastSequenceByAttempt.get(page.attemptId);
            if (previous !== undefined) {
              if (item.sequence <= previous) sample.sseDuplicateSequences++;
              else if (item.sequence > previous + 1) sample.sseSequenceGaps++;
            }
            lastSequenceByAttempt.set(
              page.attemptId,
              previous === undefined ? item.sequence : Math.max(previous, item.sequence),
            );
          }
          options.onEvent?.(item, page.attemptId);
          if (item.type === "agent.started") {
            sample.firstExecutionEventAt ??= item.occurredAt;
          }
          if (
            item.type === "message.delta" &&
            typeof item.payload?.delta === "string" &&
            item.payload.delta.length > 0
          ) {
            if (sample.timingsMs.firstTextDeltaMs === null) {
              sample.timingsMs.firstTextDeltaMs = time;
              sample[observationKeys].firstText = [page.attemptId, item.sequence, receivedAt];
            }
          }
          if (
            item.type === "tool.completed" &&
            item.payload?.name === expectedTool[sample.scenario]
          ) {
            sample.toolSucceeded = item.payload.isError === false;
            const code = item.payload.failure?.code;
            if (typeof code === "string" && /^[A-Z0-9_]{1,64}$/u.test(code))
              sample.errorCode = code;
          }
          if (item.kind === "attempt_state_changed" && item.payload?.stage === "finished") {
            const code = item.payload.code;
            if (typeof code === "string" && /^[A-Z0-9_]{1,64}$/u.test(code))
              sample.errorCode = code;
          }
        }
        if (resumeAfterFirstEvent && frame.id && page.items.length > 0) {
          resumeAfterFirstEvent = false;
          renew = true;
          break;
        }
        if (terminalStatuses.has(run.status)) {
          sample.timingsMs.terminalMs ??= time;
          sample.terminalAt ??= run.updatedAt;
          sample.runStatus = run.status;
          sample.result = run.status;
          if (!page.hasMore) return;
        }
      }
    } catch (error) {
      disconnectKind = error instanceof HttpFailure ? `http_${error.status}` : "stream_error";
      if (sample.sseDisconnectKinds && !signal.aborted)
        sample.sseDisconnectKinds[disconnectKind] =
          (sample.sseDisconnectKinds[disconnectKind] ?? 0) + 1;
      if (signal.aborted || (error instanceof HttpFailure && error.status < 500)) throw error;
    } finally {
      if (connected) streams.active--;
    }
    if (
      sample.sseDisconnectKinds &&
      !renew &&
      disconnectKind !== "stream_error" &&
      !disconnectKind.startsWith("http_")
    )
      sample.sseDisconnectKinds[disconnectKind] =
        (sample.sseDisconnectKinds[disconnectKind] ?? 0) + 1;
    disconnects = renew ? 0 : disconnects + 1;
    if (disconnects >= (options.sseDisconnectLimit ?? 3)) return;
    await sleep(renew ? 20 : 100, undefined, { signal });
    sample.sseReconnects++;
  }
  signal.throwIfAborted();
}

async function observeByPolling(client, path, user, signal, start, sample, options) {
  const pollIntervalMs = options.pollIntervalMs ?? 2_000;
  let cursor;
  const attempts = new Set();
  while (!signal.aborted) {
    const run = await data(await client(path, user, signal));
    const time = elapsed(start);
    if (!validStatus(run?.status)) throw new Error("无效 Run 快照");
    if (terminalStatuses.has(run.status)) {
      sample.timingsMs.terminalMs ??= time;
      sample.terminalAt ??= run.updatedAt;
      sample.runStatus = run.status;
      sample.result = run.status;
      // 终态后分页读取事件，供工具校验与 Attempt 统计使用，避免轮询期间建立 SSE 订阅。
      while (!signal.aborted) {
        const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
        const page = await data(await client(`${path}/events${query}`, user, signal));
        if (page?.attemptId) attempts.add(page.attemptId);
        for (const item of page?.items ?? []) {
          options.onEvent?.(item, page.attemptId);
          if (item.type === "agent.started") {
            sample.firstExecutionEventAt ??= item.occurredAt;
          }
          if (
            item.type === "tool.completed" &&
            item.payload?.name === expectedTool[sample.scenario]
          ) {
            sample.toolSucceeded = item.payload.isError === false;
          }
        }
        cursor = page?.nextCursor;
        if (!page?.hasMore || !cursor) break;
      }
      sample.observedAttempts = attempts.size;
      return;
    }
    await sleep(pollIntervalMs, undefined, { signal });
  }
  signal.throwIfAborted();
}

export async function submitRun(client, lane, step, phase, scheduled, signal, options = {}) {
  const { streams = { active: 0 } } = options;
  const deadline = AbortSignal.timeout(step.timeoutMs);
  const requestSignal = AbortSignal.any([signal, deadline]);
  const path = `/v1/threads/${encodeURIComponent(lane.thread)}/runs`;
  const startedAt = new Date().toISOString();
  const start = performance.now();
  const sample = {
    schemaVersion: 1,
    step: step.id,
    phase,
    scenario: step.scenario,
    index: scheduled.index,
    actor: lane.user,
    thread: fingerprint(lane.thread),
    run: null,
    startedAt,
    startedOffsetMs: start - scheduled.phaseStart,
    scheduledOffsetMs: scheduled.offset,
    clientQueueMs: Math.max(0, start - scheduled.at),
    httpStatus: null,
    accepted: false,
    initialRunStatus: null,
    runStatus: null,
    errorCode: null,
    result: "unobserved",
    timingsMs: Object.fromEntries(timingFields.map((key) => [key, null])),
    firstExecutionEventAt: null,
    terminalAt: null,
    observedAttempts: 0,
    sseReconnects: 0,
    sseSequenceGaps: 0,
    sseDuplicateSequences: 0,
    ...(step.sseDisconnectLimit === undefined ? {} : { sseDisconnectKinds: {} }),
    usage: null,
    toolSucceeded: expectedTool[step.scenario] ? false : null,
    [observationKeys]: {},
  };
  try {
    const response = await client(path, lane.user, requestSignal, {
      input: options.input ?? inputs[step.scenario],
    });
    sample.httpStatus = response.status;
    const run = await data(response);
    sample.timingsMs.postReceiptMs = elapsed(start);
    if (!validStatus(run?.status) || typeof run.id !== "string") throw new Error("无效 Run 回执");
    sample.accepted = true;
    sample.initialRunStatus = run.status;
    sample.run = fingerprint(run.id);
    sample[observationKeys].runId = run.id;
    const runPath = `${path}/${encodeURIComponent(run.id)}`;
    options.posted?.();
    await options.beforeObserve?.({ run, path: runPath, signal: requestSignal });
    if (step.observeMode === "poll") {
      await observeByPolling(client, runPath, lane.user, requestSignal, start, sample, options);
    } else {
      await observe(client, runPath, lane.user, requestSignal, start, sample, streams, {
        sseDisconnectLimit: step.sseDisconnectLimit,
        ...options,
      });
    }
    await options.afterObserve?.({ sample, run, path: runPath, signal: requestSignal });
  } catch (error) {
    if (sample.timingsMs.terminalMs === null) {
      if (requestSignal.reason?.name === "TimeoutError") sample.result = "client_timeout";
      else if (signal.aborted) sample.result = "client_cancelled";
      else if (!sample.accepted && error instanceof HttpFailure) {
        sample.timingsMs.postReceiptMs = elapsed(start);
        sample.result = "http_error";
      }
    }
  } finally {
    options.posted?.();
  }
  return sample;
}

async function runPhase({
  client,
  lanes,
  step,
  phase,
  durationMs,
  count,
  signal,
  streams,
  verifyDelivery,
}) {
  const start = performance.now();
  const startedAt = new Date().toISOString();
  const end = start + durationMs;
  const samples = [];
  let index = 0;
  const next = (offset = null) => ({
    index: index++,
    offset,
    at: offset === null ? performance.now() : start + offset,
    phaseStart: start,
  });
  const send = async (lane, scheduled, posted) => {
    if (step.runsPerThread && lane.submissions >= step.runsPerThread)
      lane.rotation ??= createLane(client, lane.user, step, signal)
        .then((replacement) => Object.assign(lane, replacement, { submissions: 0 }))
        .finally(() => {
          lane.rotation = null;
        });
    if (lane.rotation) await lane.rotation;
    lane.submissions++;
    const scenario = lane.scenario ?? step.scenario;
    const long = scenario === "long" || scenario === "long-context";
    const delivery = scenario === "sandbox-artifact";
    const tools = new Set();
    const sample = await submitRun(client, lane, { ...step, scenario }, phase, scheduled, signal, {
      posted,
      streams,
      onEvent: long
        ? (event) => {
            if (
              event.type === "tool.completed" &&
              event.payload.name === "todo_write" &&
              !event.payload.isError
            )
              tools.add(event.payload.callId);
          }
        : undefined,
      afterObserve: delivery
        ? async ({ sample, path, signal }) => {
            sample.delivery = { sha256: null, latencyMs: null };
            if (sample.result !== "succeeded") return;
            sample.delivery.sha256 = await verifyDelivery(client, path, lane.user, signal);
            if (sample.delivery.sha256)
              sample.delivery.latencyMs = elapsed(scheduled.phaseStart + sample.startedOffsetMs);
          }
        : undefined,
    });
    if (long) {
      sample.completedToolTurns = tools.size;
      sample.toolSucceeded =
        tools.size === (scenario === "long-context" ? 2 : (step.longToolTurns ?? longTurns));
    }
    samples.push(sample);
  };

  if (step.scenario === "fifo") {
    const pending = [];
    // 回执确定入队顺序，前序执行和 SSE 保持在途，后续提交无需等待前序终态。
    while (index < count && !signal.aborted) {
      const task = next();
      await new Promise((posted) => pending.push(send(lanes[0], task, posted)));
    }
    await Promise.all(pending);
  } else if (step.mode === "arrival") {
    const planned = count ?? Math.ceil((durationMs * step.arrivalRate) / 1000);
    // 到达时刻由样本序号决定。槽位不足时，晚发的样本仍保留原定时刻。
    await Promise.all(
      lanes.map(async (lane) => {
        while (!signal.aborted && index < planned) {
          const task = next((index * 1_000) / step.arrivalRate);
          const remaining = task.at - performance.now();
          if (remaining > 0) {
            await sleep(remaining, undefined, { signal }).catch((error) => {
              if (!signal.aborted) throw error;
            });
          }
          if (!signal.aborted) await send(lane, task);
        }
      }),
    );
  } else {
    await Promise.all(
      lanes.map(async (lane) => {
        while (!signal.aborted && (count === null ? performance.now() < end : index < count)) {
          await send(lane, next());
        }
      }),
    );
  }
  const elapsedMs = elapsed(start);
  if (count === null && elapsedMs < durationMs && !signal.aborted) {
    await sleep(durationMs - elapsedMs, undefined, { signal }).catch((error) => {
      if (!signal.aborted) throw error;
    });
  }
  const finishedMs = elapsed(start);
  const windowMs = count === null ? Math.min(finishedMs, durationMs) : finishedMs;
  return {
    startedAt,
    windowMs,
    elapsedMs: finishedMs,
    scheduledCount: index,
    samples: samples.sort((left, right) => left.index - right.index),
  };
}

export async function createLane(client, user, step, signal) {
  const thread = await data(
    await client(
      "/v1/threads",
      user,
      AbortSignal.any([signal, AbortSignal.timeout(step.timeoutMs)]),
      { title: "基准测试" },
    ),
  );
  if (typeof thread?.id !== "string") throw new Error("无效 Thread 回执");
  return { user, thread: thread.id };
}

export async function runStep(
  client,
  step,
  signal,
  observePhase = (_streams, run) => run(),
  verifyDelivery,
) {
  const streams = { active: 0 };
  const laneCount = step.scenario === "fifo" ? 1 : step.lanes;
  const lanes = [];
  const threads = new Map();
  for (let index = 0; index < laneCount; index++) {
    const { actor, thread, scenario } =
      step.scenario === "mixed"
        ? mixedLane(index)
        : { actor: String(index + 1), thread: index, scenario: step.scenario };
    if (!threads.has(thread)) {
      const lane = await createLane(client, `bench-${step.id}-${actor}`, step, signal);
      threads.set(thread, { ...lane, scenario, submissions: 0, rotation: null });
    }
    lanes.push(threads.get(thread));
  }
  if (step.scenario === "fifo") {
    const other = await client(
      `/v1/threads/${encodeURIComponent(lanes[0].thread)}`,
      "bench-other-user",
      AbortSignal.any([signal, AbortSignal.timeout(step.timeoutMs)]),
    );
    await other.body?.cancel();
    if (other.status !== 404) throw new Error("跨租户访问应返回 404");
  }
  const warmup =
    step.warmupMs > 0
      ? await observePhase(streams, () =>
          runPhase({
            client,
            lanes:
              step.scenario === "mixed" ? lanes.filter((lane) => lane.scenario !== "long") : lanes,
            step,
            phase: "warmup",
            durationMs: step.warmupMs,
            count: null,
            signal,
            streams,
            verifyDelivery,
          }),
        )
      : null;
  const measure = await observePhase(streams, () =>
    runPhase({
      client,
      lanes,
      step,
      phase: "measure",
      durationMs: step.durationMs,
      count: step.count,
      signal,
      streams,
      verifyDelivery,
    }),
  );
  return { step, warmup, measure };
}
