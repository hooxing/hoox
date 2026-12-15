import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { applyTodoWrite } from "@hoox/domain";
import { expect, it } from "vitest";
import {
  createPublicClient,
  observationKeys,
  runStep,
  sseFrames,
  submitRun,
} from "./load-driver.mjs";
import { modelId, scriptedLoadReply, startMockOpenAi } from "./mock-openai.mjs";
import { serve } from "./mock-server.mjs";
import { attachTimings, intervalUnionMs } from "./observations.mjs";
import { distribution, writeReport } from "./report.mjs";
import { startSandboxStandIn } from "./sandbox-standin.mjs";
import { artifactCommand, inputs, longTurnDelayMs, longTurns, mixedLane } from "./scenarios.mjs";

it("多轮负载只计本次输入之后的工具回执，沙箱负载先执行再交付", () => {
  const user = (content) => ({ role: "user", content });
  const tools = Array.from({ length: longTurns }, () => ({ role: "tool" }));
  const initial = scriptedLoadReply([user(inputs.long), ...tools, user(inputs.long)]);
  expect(initial).toMatchObject({ tool: "todo_write", finishDelayMs: longTurnDelayMs });
  expect(initial.arguments.todos[0].id).toBe("bench_0");
  let snapshot;
  for (let turn = 0; turn < longTurns; turn++) {
    const reply = scriptedLoadReply([user(inputs.long), ...tools.slice(0, turn)]);
    snapshot = applyTodoWrite(snapshot, reply.arguments);
    expect(snapshot.todos.filter(({ status }) => status === "completed")).toHaveLength(turn + 1);
  }
  expect(scriptedLoadReply([user(inputs.long), ...tools])).toBeUndefined();
  const sandbox = user(inputs["sandbox-artifact"]);
  expect(scriptedLoadReply([sandbox])).toMatchObject({
    tool: "exec_command",
    arguments: { cmd: artifactCommand },
  });
  expect(scriptedLoadReply([sandbox, ...tools.slice(0, 1)])?.tool).toBe("deliver_file");
  expect(scriptedLoadReply([sandbox, ...tools.slice(0, 2)])).toBeUndefined();
});

it("混合负载同一终端用户在三个 Thread 上各有两个并发槽", () => {
  const lanes = Array.from({ length: 11 }, (_, index) => mixedLane(index));
  const hot = lanes.filter(({ actor }) => actor === "hot");
  expect(hot.map(({ thread }) => thread)).toEqual([0, 0, 1, 1, 2, 2]);
  expect(new Set(lanes.filter(({ actor }) => actor !== "hot").map(({ actor }) => actor)).size).toBe(
    5,
  );
  expect(new Set(lanes.map(({ scenario }) => scenario))).toEqual(
    new Set(["chat", "long", "tool", "sandbox-artifact"]),
  );
});

it("长任务并发档让两次工具调用和最终回复都等待模型，长上下文档同样执行两轮工具", () => {
  const messages = [{ role: "user", content: inputs.long }];
  for (const expectedTool of ["todo_write", "todo_write", undefined]) {
    const reply = scriptedLoadReply(messages, 120_000);
    expect(reply.firstTokenMs).toBe(120_000);
    expect(reply.finishDelayMs).toBeUndefined();
    expect(reply.tool).toBe(expectedTool);
    messages.push({ role: "tool" });
  }
  const longContext = [{ role: "user", content: inputs["long-context"] }];
  for (const expectedTool of ["todo_write", "todo_write", undefined]) {
    const reply = scriptedLoadReply(longContext, 30_000);
    expect(reply.firstTokenMs).toBe(30_000);
    expect(reply.tool).toBe(expectedTool);
    longContext.push({ role: "tool" });
  }
});

it("按观测事件的 Attempt 和序号关联提交时间，逐 Run 扣除重叠的模型和工具时间", async () => {
  const sample = {
    startedAt: new Date(1_000).toISOString(),
    terminalAt: new Date(1_490).toISOString(),
    timingsMs: { firstTextDeltaMs: 230, terminalMs: 500 },
    [observationKeys]: {
      runId: "local-run",
      firstEvent: ["local-attempt", 0, 1070],
      firstText: ["local-attempt", 3, 1230],
    },
  };
  const database = {
    async runFacts(targets) {
      expect(targets).toEqual([
        {
          runId: "local-run",
          firstEventAttempt: "local-attempt",
          firstEventSequence: 0,
          firstTextAttempt: "local-attempt",
          firstTextSequence: 3,
        },
      ]);
      return [
        {
          runId: "local-run",
          createdAt: 1010,
          queuedAt: 1010,
          activatedAt: 1015,
          dispatchReadyAt: 1015,
          dispatchAttempts: 2,
          dispatchLatestReadyAt: 1025,
          attempts: [{ id: "local-attempt", claimedAt: 1030 }],
          firstEventCommittedAt: 1062,
          firstTextCommittedAt: 1215,
        },
      ];
    },
  };
  const model = {
    kind: "model",
    attemptId: "local-attempt",
    startMs: 1100,
    durationMs: 300,
    firstTextMs: 100,
  };
  const tool = {
    kind: "stage",
    attemptId: "local-attempt",
    group: "execution",
    phase: "tool_execute",
    startMs: 1350,
    durationMs: 110,
  };
  const abortedClaim = { kind: "claim_failure", reason: "serialization_failure" };
  await attachTimings([sample], database, new Map([["local-run", [model, tool, abortedClaim]]]));
  expect(sample).toMatchObject({ dispatchAttempts: 2, claimFailures: ["serialization_failure"] });
  expect(sample.databaseTimingsMs).toMatchObject({
    threadQueue: 5,
    dispatchToFirstClaim: 15,
    firstReadyToLatestReady: 10,
    latestReadyToFirstClaim: 5,
    firstClaimToFirstEventCommit: 32,
    firstPersistedEventToClient: 8,
    firstPersistedTextToClient: 15,
  });
  expect(sample.systemTimingsMs).toEqual({
    toFirstText: 130,
    toTerminal: 200,
    toTerminalExcludingToolAndSandbox: 140,
  });
  expect(intervalUnionMs([model, tool], 1200, 1380)).toBe(180);
  expect(JSON.stringify(sample)).not.toMatch(/local-(?:run|attempt)/u);
});

it("按请求顺序注入 429、503 和断流，后续回复恢复固定分片", async () => {
  const mock = await startMockOpenAi({
    firstTokenMs: 0,
    chunkIntervalMs: 2,
    chunks: 2,
    faults: ["429", "503", "drop"],
    dropAfterChunks: 1,
  });
  try {
    const call = () =>
      fetch(`${mock.origin}/v1/chat/completions`, {
        method: "POST",
        body: JSON.stringify({ model: modelId, stream: true, messages: [] }),
      });
    for (const status of [429, 503]) {
      const response = await call();
      expect(response.status).toBe(status);
      await response.body.cancel();
    }
    const broken = await call();
    expect(broken.status).toBe(200);
    await expect(broken.text()).rejects.toThrow();
    const complete = await call();
    const chunks = [];
    for await (const frame of sseFrames(complete.body)) {
      chunks.push(
        frame.data === "[DONE]" ? frame.data : JSON.parse(frame.data).choices[0].delta.content,
      );
    }
    expect(chunks).toEqual(["基准测试。", "基准测试。", undefined, "[DONE]"]);
    expect(mock.stats).toMatchObject({ requests: 4, rateLimited: 1, unavailable: 1, dropped: 1 });
  } finally {
    await mock.close();
  }
});

it("从分块的 UTF-8 SSE 读取首帧，跳过心跳并合并 data 行", async () => {
  const bytes = new TextEncoder().encode(
    ": heartbeat\r\n\r\nid: a-0\r\nevent: run-events\r\ndata: 首\r\ndata: 字\r\n\r\n",
  );
  const body = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  const frames = [];
  for await (const frame of sseFrames(body)) frames.push(frame);
  expect(frames).toEqual([{ id: "a-0", event: "run-events", data: "首\n字" }]);
});

it("固定到达档记录待发时间，续连后通过终态快照记录完成", async () => {
  let posts = 0;
  let reconnects = 0;
  let threads = 0;
  const api = await serve(async (request, response) => {
    if (
      request.url === "/v1/threads" ||
      /^\/v1\/threads\/test-thread-\d+\/runs$/u.test(request.url)
    ) {
      for await (const _chunk of request) {
        /* 读取完公共 API 的模拟请求体。 */
      }
      const result =
        request.url === "/v1/threads"
          ? { id: `test-thread-${++threads}` }
          : { id: `test-run-${++posts}`, status: "queued" };
      response.end(JSON.stringify({ data: result }));
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (!request.headers["last-event-id"]) {
      response.end(
        'id: pending-start\nevent: run-events\ndata: {"run":{"status":"queued"},"page":{"items":[]}}\n\nevent: end\ndata: {"reason":"renew"}\n\n',
      );
      return;
    }
    reconnects++;
    await sleep(20);
    response.write(
      'id: att-0\nevent: run-events\ndata: {"run":{"status":"succeeded","updatedAt":"2026-01-01T00:00:00Z"},"page":{"attemptId":"att","hasMore":false,"items":[{"type":"message.delta","payload":{"delta":"字"}}]}}\n\n',
    );
    // 测试客户端只需读到终态快照。
  });
  try {
    const client = createPublicClient({ origin: api.origin, apiKey: "placeholder" });
    const result = await runStep(
      client,
      {
        id: "arrival",
        scenario: "chat",
        mode: "arrival",
        lanes: 1,
        warmupMs: 0,
        count: 3,
        runsPerThread: 2,
        durationMs: 0,
        arrivalRate: 100,
        timeoutMs: 2_000,
      },
      new AbortController().signal,
    );
    expect(posts).toBe(3);
    expect(threads).toBe(2);
    expect(reconnects).toBe(3);
    expect(result.measure.samples.map((row) => row.scheduledOffsetMs)).toEqual([0, 10, 20]);
    expect(result.measure.samples[2].clientQueueMs).toBeGreaterThan(20);
    for (const row of result.measure.samples) {
      expect(row.result).toBe("succeeded");
      expect(row.sseReconnects).toBe(1);
      expect(row.timingsMs.firstSseFrameMs).toBeLessThan(row.timingsMs.firstPersistedEventMs);
      expect(row.timingsMs.firstPersistedEventMs).toBe(row.timingsMs.firstTextDeltaMs);
      expect(row.timingsMs.firstTextDeltaMs).toBe(row.timingsMs.terminalMs);
    }
  } finally {
    await api.close();
  }
});

it("SSE 诊断档记录暂态 HTTP 错误并按指定次数续连，同时检测游标缺口与重复序号", async () => {
  let streams = 0;
  const client = async (_path, _user, _signal, body) => {
    if (body) return Response.json({ data: { id: "run", status: "queued" } });
    if (++streams <= 3) return new Response(null, { status: 503 });
    return new Response(
      [
        'id: a-0\nevent: run-events\ndata: {"run":{"status":"running"},"page":{"attemptId":"a","hasMore":false,"items":[{"sequence":0,"type":"agent.started","occurredAt":"2026-01-01T00:00:00Z"},{"sequence":2,"type":"message.delta","payload":{"delta":"A"}},{"sequence":2,"type":"message.delta","payload":{"delta":"B"}}]}}\n\n',
        'id: a-3\nevent: run-events\ndata: {"run":{"status":"succeeded","updatedAt":"2026-01-01T00:00:01Z"},"page":{"attemptId":"a","hasMore":false,"items":[{"sequence":3,"type":"message.delta","payload":{"delta":"C"}}]}}\n\n',
      ].join(""),
    );
  };
  const result = await submitRun(
    client,
    { thread: "thread", user: "fixture" },
    { id: "sse", scenario: "chat", timeoutMs: 2_000, sseDisconnectLimit: 4 },
    "measure",
    { index: 0, at: performance.now(), phaseStart: performance.now() },
    new AbortController().signal,
  );
  expect(result).toMatchObject({
    result: "succeeded",
    sseReconnects: 3,
    sseSequenceGaps: 1,
    sseDuplicateSequences: 1,
    sseDisconnectKinds: { http_503: 3 },
  });
});

it("无订阅轮询对照模式通过 Run 快照与终态事件分页收敛结果", async () => {
  let polls = 0;
  const client = async (path, _user, _signal, body) => {
    if (body) return Response.json({ data: { id: "run-poll", status: "queued" } });
    if (path.endsWith("/events")) {
      return Response.json({
        data: {
          attemptId: "att-1",
          hasMore: false,
          items: [
            { sequence: 0, type: "agent.started", occurredAt: "2026-01-01T00:00:00Z" },
            {
              sequence: 1,
              type: "tool.completed",
              payload: { name: "todo_write", callId: "c1", isError: false },
            },
          ],
        },
      });
    }
    polls++;
    return Response.json({
      data: {
        id: "run-poll",
        status: polls < 2 ? "running" : "succeeded",
        updatedAt: "2026-01-01T00:00:01Z",
      },
    });
  };
  const result = await submitRun(
    client,
    { thread: "thread", user: "fixture" },
    { id: "poll", scenario: "tool", observeMode: "poll", timeoutMs: 2_000 },
    "measure",
    { index: 0, at: performance.now(), phaseStart: performance.now() },
    new AbortController().signal,
    { pollIntervalMs: 10 },
  );
  expect(polls).toBe(2);
  expect(result).toMatchObject({
    result: "succeeded",
    toolSucceeded: true,
    observedAttempts: 1,
    sseReconnects: 0,
  });
  expect(result.timingsMs.firstSseFrameMs).toBeNull();
  expect(result.timingsMs.terminalMs).toBeGreaterThanOrEqual(0);
});

it.skipIf(process.platform === "win32")(
  "沙箱只将固定命令映射到子进程，校验沙箱数据面凭据",
  async () => {
    const key = "benchmark-placeholder";
    const mock = await startSandboxStandIn(key);
    try {
      const created = await fetch(`${mock.origin}/sandboxes`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body: JSON.stringify({ templateID: "benchmark-fixed" }),
      });
      const session = await created.json();
      const execute = (command, token) =>
        new Promise((resolve, reject) => {
          const request = Buffer.from(JSON.stringify({ process: { args: ["-l", "-c", command] } }));
          const header = Buffer.alloc(5);
          header.writeUInt32BE(request.length, 1);
          const call = httpRequest(
            `${mock.origin}/process.Process/Start`,
            {
              method: "POST",
              headers: {
                host: `49983-${session.sandboxID}.bench.invalid`,
                "x-access-token": token,
              },
            },
            async (response) => {
              const chunks = [];
              for await (const chunk of response) chunks.push(chunk);
              resolve({ status: response.statusCode, body: Buffer.concat(chunks) });
            },
          );
          call.on("error", reject);
          call.end(Buffer.concat([header, request]));
        });
      const denied = await execute("echo disallowed", session.envdAccessToken);
      expect(denied.status).toBe(400);
      const command = "cd -- '/workspace' && exec /bin/bash -c 'echo benchmark-sandbox-ok'";
      const forbidden = await execute(command, "wrong-placeholder");
      expect(forbidden.status).toBe(404);
      const allowed = await execute(command, session.envdAccessToken);
      expect(allowed.status).toBe(200);
      const result = allowed.body;
      const stdout = JSON.parse(result.subarray(5, 5 + result.readUInt32BE(1)).toString()).event
        .data.stdout;
      expect(Buffer.from(stdout, "base64").toString()).toBe("benchmark-sandbox-ok\n");
      expect(mock.stats.commandsExecuted).toBe(1);
    } finally {
      await mock.close();
    }
  },
);

it("写入四份版本化报告，未采集的分位数保留 null", async () => {
  expect(distribution([null, 2, 1])).toEqual({
    sampleCount: 2,
    p50: 1,
    p95: 2,
    p99: 2,
    p99Exploratory: true,
  });
  expect(distribution([null]).p95).toBeNull();
  const directory = await mkdtemp(join(tmpdir(), "hoox-benchmark-report-"));
  try {
    const manifest = {
      schemaVersion: 1,
      suite: "smoke",
      revision: { sha: "bench" },
      environment: { os: "darwin", arch: "arm64", availableCpus: 1, topology: "native-loopback" },
      measurement: { startedAt: "2026-12-14", endedAt: "2026-12-14" },
      configuration: { model: { firstTokenMs: 100, chunkIntervalMs: 50, chunks: 8 } },
    };
    await writeReport(
      directory,
      manifest,
      [],
      { requests: 0, maxWriteDelayMs: null },
      { commandsExecuted: 0 },
    );
    expect((await readdir(directory)).sort()).toEqual([
      "manifest.json",
      "report.md",
      "runs.ndjson",
      "summary.json",
    ]);
    expect(JSON.parse(await readFile(join(directory, "summary.json"), "utf8"))).toMatchObject({
      schemaVersion: 1,
      steps: [],
      capacityKnee: null,
      evaluationDelta: null,
    });
  } finally {
    await rm(directory, { recursive: true });
  }
});

it("汇总续租分解、SSE 授权、PG 查询类别、锁等待与降压后 RSS", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hoox-benchmark-obs-"));
  try {
    const manifest = {
      schemaVersion: 1,
      suite: "load",
      revision: { sha: "bench" },
      environment: { os: "darwin", arch: "arm64", availableCpus: 8, topology: "native-loopback" },
      measurement: { startedAt: "2026-12-15", endedAt: "2026-12-15" },
      configuration: {
        model: { firstTokenMs: 100, longTurnWaitMs: 30_000, chunkIntervalMs: 50, chunks: 8 },
      },
    };
    const sample = {
      step: "c20",
      phase: "measure",
      scenario: "long",
      accepted: true,
      result: "succeeded",
      startedOffsetMs: 0,
      clientQueueMs: 0,
      observedAttempts: 1,
      sseReconnects: 1,
      sseSequenceGaps: 0,
      sseDuplicateSequences: 0,
      timingsMs: {
        postReceiptMs: 10,
        firstSseFrameMs: 20,
        firstPersistedEventMs: 30,
        firstTextDeltaMs: 30_200,
        terminalMs: 90_500,
      },
      databaseTimingsMs: { betweenAttempts: [] },
      systemTimingsMs: {
        toFirstText: 200,
        toTerminal: 500,
        toTerminalExcludingToolAndSandbox: 450,
      },
      modelCalls: [],
      stages: [],
    };
    const summary = await writeReport(
      directory,
      manifest,
      [
        {
          step: { id: "c20", scenario: "long", mode: "closed", arrivalRate: null },
          measure: {
            startedAt: "2026-12-15T00:00:00Z",
            windowMs: 90_500,
            elapsedMs: 90_500,
            scheduledCount: 1,
            samples: [sample],
            resources: [
              {
                atMs: 1_000,
                processes: {
                  worker: {
                    rss: 200 * 2 ** 20,
                    heapUsed: 80 * 2 ** 20,
                    cpuMicros: { user: 100_000, system: 50_000 },
                    loopP99Ms: 5,
                    loopMaxMs: 10,
                  },
                  api: {
                    rss: 150 * 2 ** 20,
                    heapUsed: 60 * 2 ** 20,
                    cpuMicros: { user: 50_000, system: 10_000 },
                    loopP99Ms: 4,
                    loopMaxMs: 8,
                  },
                },
                connections: {
                  "hoox-agent-worker-development": { total: 5, active: 1, waitingLock: 1 },
                },
                pgStats: {
                  ungrantedLocks: 2,
                  lockWaitEvents: { transactionid: 1 },
                  database: {
                    xactCommit: 10,
                    xactRollback: 0,
                    blksRead: 0,
                    blksHit: 100,
                    deadlocks: 0,
                  },
                },
                postgresCpu: { totalMicros: 1_000_000, processes: 5 },
              },
              {
                atMs: 11_000,
                processes: {
                  worker: {
                    rss: 300 * 2 ** 20,
                    heapUsed: 120 * 2 ** 20,
                    cpuMicros: { user: 1_100_000, system: 550_000 },
                    loopP99Ms: 12,
                    loopMaxMs: 25,
                  },
                  api: {
                    rss: 180 * 2 ** 20,
                    heapUsed: 70 * 2 ** 20,
                    cpuMicros: { user: 550_000, system: 110_000 },
                    loopP99Ms: 6,
                    loopMaxMs: 15,
                  },
                },
                connections: {
                  "hoox-agent-worker-development": { total: 5, active: 2, waitingLock: 0 },
                },
                pgStats: {
                  ungrantedLocks: 0,
                  lockWaitEvents: {},
                  database: {
                    xactCommit: 50,
                    xactRollback: 0,
                    blksRead: 0,
                    blksHit: 500,
                    deadlocks: 0,
                  },
                },
                postgresCpu: { totalMicros: 3_000_000, processes: 5 },
              },
            ],
            capacity: {
              samples: [
                {
                  threadQueueDepth: 0,
                  oldestThreadQueuedMs: null,
                  readyDispatchDepth: 0,
                  oldestReadyDispatchMs: null,
                  delayedDispatchDepth: 0,
                  runningRuns: 1,
                  expiredClaims: 0,
                  minClaimSlackMs: 20_500,
                  activeThreads: 1,
                  sseConnections: 1,
                  workerSlotsUsed: 1,
                  workerSlotLimit: 20,
                  clockDifferenceBoundMs: 2,
                },
              ],
              pools: {},
              pgQueries: {
                "hoox-agent-worker-development": {
                  heartbeat_renew: { durationMs: [4, 8], failed: 0 },
                  cancel_check: { durationMs: [2], failed: 0 },
                },
              },
              heartbeats: [
                {
                  scheduledDelayMs: 3,
                  laneWaitMs: 2,
                  renewDurationMs: 11,
                  totalMs: 16,
                  outcome: "renewed",
                },
              ],
              sseAuth: [{ durationMs: 5, outcome: "ok", phase: "authenticate" }],
              peakSlots: 1,
              samplingFailures: 0,
              unflushedProcesses: 0,
              failedDatabaseReads: 0,
            },
          },
          drain: {
            startedAt: "2026-12-15T00:01:30Z",
            elapsedMs: 1_000,
            samples: [],
            resources: [
              {
                atMs: 12_000,
                processes: {
                  worker: {
                    rss: 210 * 2 ** 20,
                    heapUsed: 75 * 2 ** 20,
                    cpuMicros: { user: 1_110_000, system: 550_000 },
                    loopP99Ms: 3,
                    loopMaxMs: 5,
                  },
                },
                connections: {},
              },
            ],
            capacity: {
              samples: [],
              pools: {},
              peakSlots: 0,
              samplingFailures: 0,
              unflushedProcesses: 0,
              failedDatabaseReads: 0,
            },
          },
        },
      ],
      { requests: 3, maxWriteDelayMs: 1 },
      { commandsExecuted: 0 },
    );
    expect(summary.steps[0].heartbeats).toMatchObject({
      outcomes: { renewed: 1 },
      scheduledDelayMs: { p95: 3 },
      laneWaitMs: { p95: 2 },
      durationMs: { p95: 11 },
      totalMs: { p95: 16 },
    });
    expect(summary.steps[0].sseAuth).toMatchObject({ count: 1, durationMs: { p95: 5 } });
    expect(summary.steps[0].reliability).toMatchObject({
      repeatedAttemptRuns: 0,
      expiredClaimsMax: 0,
      minClaimSlackMs: 20_500,
      sseCursorContinuous: true,
    });
    expect(
      summary.steps[0].capacity.postgresQueries["hoox-agent-worker-development"],
    ).toMatchObject({
      heartbeat_renew: { count: 2, failed: 0, durationMs: { p95: 8 } },
    });
    expect(summary.steps[0].resourceSummary).toMatchObject({
      postgresCpuAvgPct: 20,
      locks: { peakUngrantedLocks: 2, peakLockWaiters: 1, deadlocks: 0 },
      processes: {
        worker: { peakRssMiB: 300, postDrainRssMiB: 210, maxLoopMs: 25 },
      },
    });
    const reportText = await readFile(join(directory, "report.md"), "utf8");
    expect(reportText).toContain("长任务档每轮 30000 ms");
    expect(reportText).toContain("heartbeat_renew");
    expect(reportText).toContain("SSE 游标连续");
  } finally {
    await rm(directory, { recursive: true });
  }
});
