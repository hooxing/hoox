import { afterEach, describe, expect, it, vi } from "vitest";
import { HooxClient, HooxError } from "../src/index.js";
import { retryDelay, retryPolicy } from "../src/retry.js";
import { events, ok, retry, run, sseResponse } from "./fixtures.js";

afterEach(() => vi.useRealTimers());

describe("SDK HTTP", () => {
  it("原样发送附件字节、编码文件名，并从 Thread 下载已入轮附件", async () => {
    const bytes = new Uint8Array([0, 42, 255]);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ resourceId: "resource-1", versionId: "version-1" }))
      .mockResolvedValueOnce(ok({ url: "https://objects.example.invalid/report" }));
    const client = new HooxClient({
      baseUrl: "https://hoox.example.invalid/api",
      apiKey: "server-key",
      endUser: "customer:1",
      fetch: fetcher,
    });
    const file = { name: "周报.csv", mediaType: "text/csv", bytes };
    await expect(client.uploadResource(file, { idempotencyKey: "" })).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(
      client.uploadResource(file, { idempotencyKey: "upload-brief" }),
    ).resolves.toMatchObject({
      resourceId: "resource-1",
      versionId: "version-1",
    });
    const [target, init] = fetcher.mock.calls[0] ?? [];
    expect(String(target)).toBe("https://hoox.example.invalid/api/v1/resources/uploads");
    expect(init).toMatchObject({ method: "POST", body: bytes, redirect: "error" });
    expect(Object.fromEntries(new Headers(init?.headers))).toMatchObject({
      authorization: "Bearer server-key",
      "hoox-end-user": "customer:1",
      "content-type": "application/octet-stream",
      "x-file-name": "%E5%91%A8%E6%8A%A5.csv",
      "x-file-media-type": "text/csv",
      "idempotency-key": "upload-brief",
    });
    await client.downloadThreadAttachment("thread-1", "resource-1", "version-1");
    expect(String(fetcher.mock.calls[1]?.[0])).toBe(
      "https://hoox.example.invalid/api/v1/threads/thread-1/attachments/resource-1/versions/version-1/download",
    );
  });

  it("超限的 Blob、ArrayBuffer 和 Uint8Array 在发请求前统一拒绝", async () => {
    const limit = 16 * 1024 * 1024;
    const oversized = new ArrayBuffer(limit + 1);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => ok({ resourceId: "resource-1" }));
    const client = new HooxClient({ baseUrl: "https://hoox.example.invalid/api", fetch: fetcher });
    const options = { idempotencyKey: "upload-size-limit" };
    for (const bytes of [new Blob([oversized]), oversized, new Uint8Array(oversized)]) {
      await expect(client.uploadResource({ name: "oversize.csv", bytes }, options)).rejects.toEqual(
        expect.objectContaining({
          name: "HooxError",
          code: "PAYLOAD_TOO_LARGE",
          message: "上传文件不能超过 16 MiB",
          retryable: false,
        }),
      );
    }
    expect(fetcher).not.toHaveBeenCalled();
    const atLimit = new Uint8Array(oversized, 1, limit);
    await client.uploadResource({ name: "at-limit.csv", bytes: atLimit }, options);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const sentBytes = fetcher.mock.calls[0]?.[1]?.body;
    expect(sentBytes === atLimit).toBe(true);
  });

  it("拒绝超过 Node 定时器上限的退避参数", () => {
    expect(
      retryPolicy({ initialDelayMs: 2_147_483_647, maxDelayMs: 2_147_483_647 }).initialDelayMs,
    ).toBe(2_147_483_647);
    expect(retryPolicy({ maxDelayMs: 2_147_483_647 }).maxDelayMs).toBe(2_147_483_647);
    for (const options of [{ initialDelayMs: 2_147_483_648 }, { maxDelayMs: 2_147_483_648 }]) {
      expect(() => retryPolicy(options)).toThrowError(HooxError);
    }
  });

  it("统一脱敏错误字段与异常栈中的 Key 和终端用户 ID", async () => {
    for (const requestIdLocation of ["body", "header"] as const) {
      const response = new Response(
        JSON.stringify({
          error: {
            message: "key-secret user-123",
            code: "user-123-key-secret",
          },
          ...(requestIdLocation === "body" ? { requestId: "key-secret-user-123" } : {}),
        }),
        {
          status: 403,
          headers: requestIdLocation === "header" ? { "x-request-id": "user-123-key-secret" } : {},
        },
      );
      const client = new HooxClient({
        baseUrl: "https://api.example.invalid",
        apiKey: "key-secret",
        endUser: "user-123",
        fetch: async () => response,
      });
      let error: HooxError | undefined;
      try {
        await client.listAgents();
      } catch (caught) {
        error = caught as HooxError;
      }
      expect(error).toBeInstanceOf(HooxError);
      expect(`${error?.message} ${error?.code} ${error?.requestId} ${error?.stack}`).not.toMatch(
        /key-secret|user-123/u,
      );
      expect(JSON.stringify(error)).not.toMatch(/key-secret|user-123/u);
    }
  });
  it("拒绝不安全地址和无效超时；成功响应格式错误不伪装成网络故障", async () => {
    for (const baseUrl of [
      "not-a-url",
      "file:///tmp",
      "https://key@example.invalid",
      "https://example.invalid/?key=secret",
    ]) {
      expect(() => new HooxClient({ baseUrl })).toThrow(HooxError);
    }
    const client = new HooxClient({
      baseUrl: "https://api.example.invalid",
      fetch: async () => new Response("not json"),
    });
    await expect(client.getThread("thread_sdk")).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      retryable: false,
    });
    await expect(client.getThread("thread_sdk", { timeoutMs: 0 })).rejects.toMatchObject({
      code: "INVALID_CONFIG",
    });
  });
  it("传递 Key、终端用户、幂等键并使用公开路由与响应 data", async () => {
    const fetcher = vi.fn(async () => ok(run()));
    const client = new HooxClient({
      baseUrl: "https://api.example.invalid/proxy/",
      apiKey: "placeholder-api-key",
      endUser: "Customer:42",
      fetch: fetcher,
    });
    await client.createRun("thread_sdk", { input: "你好" }, { idempotencyKey: "create-run-0001" });
    const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    const headers = new Headers(init.headers);
    expect(url.pathname).toBe("/proxy/v1/threads/thread_sdk/runs");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(headers.get("Authorization")).toBe("Bearer placeholder-api-key");
    expect(headers.get("Hoox-End-User")).toBe("Customer:42");
    expect(headers.get("Idempotency-Key")).toBe("create-run-0001");
    expect(JSON.parse(String(init.body))).toEqual({ input: "你好" });
    await client.listThreads({ cursor: "cursor:/+=", limit: 2 });
    await client.getThread("thread_sdk");
    await client.listThreadRuns("thread_sdk", { limit: 3 });
    await client.getRun("thread_sdk", "run_sdk");
    await client.cancelRun("thread_sdk", "run_sdk");
    await client.listRunEvents("thread_sdk", "run_sdk", { after: 1 });
    await client.listAgents();
    expect(fetcher).toHaveBeenCalledTimes(8);
    expect(JSON.stringify(client)).not.toContain("placeholder-api-key");
  });

  it("反馈读写撤销复用 API Key 与 Hoox-End-User 身份", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      ok({ feedback: null }),
    );
    const client = new HooxClient({
      baseUrl: "https://api.example.invalid",
      apiKey: "placeholder-api-key",
      endUser: "Customer:42",
      fetch: fetcher,
    });
    await client.getRunFeedback("thread_sdk", "run_sdk");
    await client.putRunFeedback("thread_sdk", "run_sdk", { rating: "down", comment: "需要改进" });
    await client.deleteRunFeedback("thread_sdk", "run_sdk");
    expect(
      fetcher.mock.calls.map((call) => {
        const [url, init] = call as unknown as [RequestInfo | URL, RequestInit];
        return [new URL(String(url)).pathname, init.method];
      }),
    ).toEqual([
      ["/v1/threads/thread_sdk/runs/run_sdk/feedback", "GET"],
      ["/v1/threads/thread_sdk/runs/run_sdk/feedback", "PUT"],
      ["/v1/threads/thread_sdk/runs/run_sdk/feedback", "DELETE"],
    ]);
    const secondCall = fetcher.mock.calls[1] as unknown as [RequestInfo | URL, RequestInit];
    const headers = new Headers(secondCall[1].headers);
    expect(headers.get("Hoox-End-User")).toBe("Customer:42");
    expect(JSON.parse(String(secondCall[1].body))).toEqual({ rating: "down", comment: "需要改进" });
  });

  it("查询 Artifact 元数据并读取原始内容字节", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(ok({ items: [] }))
      .mockResolvedValueOnce(ok({ artifact: { id: "artifact_sdk" }, text: "预览" }))
      .mockResolvedValueOnce(
        ok({ artifact: { id: "artifact_sdk" }, url: "https://files.invalid/x" }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0, 255, 10]), {
          headers: { "content-type": "application/octet-stream" },
        }),
      );
    const client = new HooxClient({
      baseUrl: "https://api.example.invalid/proxy",
      apiKey: "placeholder-api-key",
      fetch: fetcher,
    });

    await expect(client.listArtifacts("thread/a", "run b")).resolves.toEqual({ items: [] });
    await expect(client.previewArtifact("thread/a", "run b", "artifact ?")).resolves.toMatchObject({
      text: "预览",
    });
    await expect(client.downloadArtifact("thread/a", "run b", "artifact ?")).resolves.toMatchObject(
      {
        url: "https://files.invalid/x",
      },
    );
    await expect(client.readArtifactContent("thread/a", "run b", "artifact ?")).resolves.toEqual(
      new Uint8Array([0, 255, 10]),
    );
    const [url, init] = fetcher.mock.calls[3] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe(
      "/proxy/v1/threads/thread%2Fa/runs/run%20b/artifacts/artifact%20%3F/content",
    );
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer placeholder-api-key");
    expect(new Headers(init.headers).get("Accept")).toBe("application/octet-stream");
  });

  it("原始 Artifact 内容请求支持取消并脱敏错误", async () => {
    const controller = new AbortController();
    const client = new HooxClient({
      baseUrl: "https://api.example.invalid",
      apiKey: "secret-key",
      fetch: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("secret-key detail")), {
            once: true,
          });
        }),
    });
    const pending = expect(
      client.readArtifactContent("thread_sdk", "run_sdk", "artifact_sdk", {
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "ABORTED", message: "操作已取消" });
    controller.abort("secret-key");
    await pending;

    const failedClient = new HooxClient({
      baseUrl: "https://api.example.invalid",
      apiKey: "secret-key",
      fetch: async () => new Response("secret-key private upstream detail", { status: 503 }),
    });
    let failure: HooxError | undefined;
    try {
      await failedClient.readArtifactContent("thread_sdk", "run_sdk", "artifact_sdk");
    } catch (caught) {
      failure = caught as HooxError;
    }
    expect(failure).toMatchObject({ code: "HTTP_ERROR", status: 503, retryable: true });
    expect(`${failure?.message} ${failure?.stack}`).not.toContain("secret-key");
  });

  it("HTTP 500 优先使用信封的 retryable 布尔值，缺失或无效时回退到状态码", async () => {
    for (const retryable of [false, true, undefined, "false"]) {
      const client = new HooxClient({
        baseUrl: "https://api.example.invalid",
        fetch: async () =>
          Response.json(
            { error: { code: "TRANSACTION_OUTCOME_UNKNOWN", retryable } },
            { status: 500 },
          ),
      });
      await expect(client.getRun("thread_sdk", "run_sdk")).rejects.toMatchObject({
        status: 500,
        code: "TRANSACTION_OUTCOME_UNKNOWN",
        retryable: retryable !== false,
      });
    }
  });

  it("原始 Artifact 内容限制实际读取字节并取消超限流", async () => {
    let cancelled = false;
    const client = new HooxClient({
      baseUrl: "https://api.example.invalid",
      fetch: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(24 * 1024 * 1024));
              controller.enqueue(new Uint8Array([1]));
            },
            cancel() {
              cancelled = true;
            },
          }),
        ),
    });
    await expect(
      client.readArtifactContent("thread_sdk", "run_sdk", "artifact_sdk"),
    ).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });
    expect(cancelled).toBe(true);
  });

  it("无 Key 的浏览器代理模式不注入 Authorization；不自动重试创建请求", async () => {
    const fetcher = vi.fn(async () => {
      throw new Error("network detail");
    });
    const client = new HooxClient({ baseUrl: "https://app.example.invalid/hoox", fetch: fetcher });
    await expect(
      client.createThread({ title: "测试" }, { idempotencyKey: "" }),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(
      client.createThread({ title: "测试" }, { idempotencyKey: "thread-key-0001" }),
    ).rejects.toMatchObject({ code: "NETWORK_ERROR" });
    const [, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("统一映射错误状态、错误码、请求 ID，屏蔽 Key 和底层异常", async () => {
    const secret = "placeholder-api-key";
    const client = new HooxClient({
      baseUrl: "https://api.example.invalid",
      apiKey: secret,
      fetch: async () =>
        Response.json(
          {
            requestId: "req_example",
            error: { code: "CONFLICT", message: `不能包含 ${secret}`, retryable: false },
          },
          { status: 409 },
        ),
    });
    try {
      await client.getThread("thread_sdk");
      expect.fail("应返回错误");
    } catch (error) {
      expect(error).toBeInstanceOf(HooxError);
      expect(error).toMatchObject({
        status: 409,
        code: "CONFLICT",
        requestId: "req_example",
        retryable: false,
      });
      expect(String(error)).not.toContain(secret);
      expect(JSON.stringify(error)).not.toContain(secret);
    }
    const broken = new HooxClient({
      baseUrl: "https://api.example.invalid",
      fetch: async () =>
        new Response("private server body", {
          status: 502,
          headers: { "x-request-id": "req_gateway" },
        }),
    });
    await expect(broken.getThread("thread_sdk")).rejects.toMatchObject({
      code: "HTTP_ERROR",
      status: 502,
      requestId: "req_gateway",
      retryable: true,
    });
  });

  it("超时和 AbortSignal 会中止请求且不泄露 abort reason", async () => {
    vi.useFakeTimers();
    const fetcher: typeof fetch = async (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("private detail")), {
          once: true,
        });
      });
    const client = new HooxClient({
      baseUrl: "https://api.example.invalid",
      fetch: fetcher,
      timeoutMs: 10,
    });
    const timeout = expect(client.getThread("thread_sdk")).rejects.toMatchObject({
      code: "TIMEOUT",
    });
    await vi.advanceTimersByTimeAsync(10);
    await timeout;
    const controller = new AbortController();
    const aborted = expect(
      client.getThread("thread_sdk", { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "ABORTED", message: "操作已取消" });
    controller.abort("private reason");
    await aborted;
    await expect(
      client.getThread("thread_sdk", { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "ABORTED" });
  });
});

describe("SDK SSE 续连", () => {
  it.each(["succeeded", "failed", "cancelled"] as const)(
    "终态 %s 补读完所有页后停止",
    async (status) => {
      const first = JSON.parse(events([0], status).split("data: ")[1] ?? "{}");
      first.page.hasMore = true;
      const fetcher = vi.fn(async () =>
        sseResponse(`event: run-events\ndata: ${JSON.stringify(first)}\n\n${events([1], status)}`),
      );
      const client = new HooxClient({ baseUrl: "https://api.example.invalid", fetch: fetcher });
      const sequences = [];
      for await (const event of client.streamRunEvents("thread_sdk", "run_sdk", { retry })) {
        if (event.event === "run-events")
          sequences.push(...event.data.page.items.map((item) => item.sequence));
      }
      expect(sequences).toEqual([0, 1]);
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it("状态快照的 start 游标可续连，不跳过序号 0，心跳不产生事件", async () => {
    const snapshot = events([]).replace("id: attempt_sdk-0", "id: attempt_sdk-start");
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(sseResponse(`${snapshot}: heartbeat\n\n`))
      .mockResolvedValueOnce(sseResponse(events([0], "succeeded")));
    const client = new HooxClient({ baseUrl: "https://api.example.invalid", fetch: fetcher });
    const ids = [];
    for await (const event of client.streamRunEvents("thread_sdk", "run_sdk", { retry })) {
      if (event.event === "run-events") ids.push(event.id);
    }
    expect(ids).toEqual(["attempt_sdk-start", "attempt_sdk-0"]);
    expect(new Headers(fetcher.mock.calls[1]?.[1].headers).get("Last-Event-ID")).toBe(
      "attempt_sdk-start",
    );
  });

  it("EOF 后用 Last-Event-ID 续连，按 Attempt 去重，终态停止", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(sseResponse(events([0, 1])))
      .mockResolvedValueOnce(sseResponse(events([1, 2])))
      .mockResolvedValueOnce(sseResponse(events([0], "succeeded", "attempt_new")));
    const client = new HooxClient({ baseUrl: "https://api.example.invalid", fetch: fetcher });
    const ids = [];
    for await (const event of client.streamRunEvents("thread_sdk", "run_sdk", { retry })) {
      if (event.event === "run-events")
        ids.push(...event.data.page.items.map((item) => item.eventId));
    }
    expect(ids).toEqual(["attempt_sdk-0", "attempt_sdk-1", "attempt_sdk-2", "attempt_new-0"]);
    expect(new Headers(fetcher.mock.calls[1]?.[1].headers).get("Last-Event-ID")).toBe(
      "attempt_sdk-1",
    );
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("初始游标去重；renew 续连，waiting settled 停止", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        sseResponse(`${events([1, 2])}event: end\ndata: {"reason":"renew"}\n\n`),
      )
      .mockResolvedValueOnce(
        sseResponse(`${events([2, 3], "waiting")}event: end\ndata: {"reason":"settled"}\n\n`),
      );
    const client = new HooxClient({ baseUrl: "https://api.example.invalid", fetch: fetcher });
    const sequences = [];
    for await (const event of client.streamRunEvents("thread_sdk", "run_sdk", {
      retry,
      lastEventId: "attempt_sdk-1",
    })) {
      if (event.event === "run-events")
        sequences.push(...event.data.page.items.map((item) => item.sequence));
    }
    expect(sequences).toEqual([2, 3]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("指数退避有延时和次数上限，认证错误不续连", async () => {
    vi.useFakeTimers();
    const policy = retryPolicy({ initialDelayMs: 10, maxDelayMs: 25, maxRetries: 4 });
    expect([0, 1, 2, 3, 100].map((attempt) => retryDelay(attempt, policy))).toEqual([
      10, 20, 25, 25, 25,
    ]);
    const fetcher = vi.fn(async () => {
      throw new Error("断线");
    });
    const client = new HooxClient({ baseUrl: "https://api.example.invalid", fetch: fetcher });
    const promise = expect(
      client.streamRunEvents("thread_sdk", "run_sdk", { retry: policy }).next(),
    ).rejects.toMatchObject({ code: "RECONNECT_LIMIT" });
    await vi.advanceTimersByTimeAsync(9);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(71);
    await promise;
    expect(fetcher).toHaveBeenCalledTimes(5);
    const auth = vi.fn(async () => new Response("", { status: 401 }));
    const denied = new HooxClient({ baseUrl: "https://api.example.invalid", fetch: auth });
    await expect(denied.streamRunEvents("thread_sdk", "run_sdk").next()).rejects.toMatchObject({
      status: 401,
    });
    expect(auth).toHaveBeenCalledTimes(1);
  });

  it("非法 SSE 报错指明字段与允许值，且不回显原始内容", async () => {
    const secret = "SENSITIVE_USER_CONTENT_9421";
    const cases: readonly [string, () => Response, RegExp][] = [
      [
        "非 SSE Content-Type",
        () => new Response(secret, { headers: { "content-type": `text/plain; ${secret}` } }),
        /Content-Type.*text\/event-stream/u,
      ],
      ["非法 JSON", () => sseResponse(`event: run-events\ndata: {${secret}}\n\n`), /data.*JSON/u],
      ["end 非对象", () => sseResponse(`event: end\ndata: "${secret}"\n\n`), /data.*JSON 对象/u],
      [
        "end.reason 非法",
        () => sseResponse(`event: end\ndata: {"reason":"waiting","detail":"${secret}"}\n\n`),
        /reason.*settled.*renew/u,
      ],
      [
        "end.reason 为数组",
        () => sseResponse(`event: end\ndata: {"reason":["settled"],"detail":"${secret}"}\n\n`),
        /reason.*settled.*renew/u,
      ],
      [
        "run.status 非法",
        () =>
          sseResponse(
            `event: run-events\ndata: ${JSON.stringify({
              run: { id: "run_sdk", threadId: "thread_sdk", status: secret },
              page: { attemptId: "attempt_sdk", items: [], hasMore: false },
            })}\n\n`,
          ),
        /run\.status.*queued.*running.*waiting.*succeeded.*failed.*cancelled/u,
      ],
      [
        "run.id 不匹配",
        () =>
          sseResponse(
            `event: run-events\ndata: ${JSON.stringify({
              run: { id: secret, threadId: "thread_sdk", status: "running" },
              page: { attemptId: "attempt_sdk", items: [], hasMore: false },
            })}\n\n`,
          ),
        /run\.id/u,
      ],
      [
        "page.items 非数组",
        () =>
          sseResponse(
            `event: run-events\ndata: ${JSON.stringify({
              run: { id: "run_sdk", threadId: "thread_sdk", status: "running" },
              page: { attemptId: "attempt_sdk", items: secret, hasMore: false },
            })}\n\n`,
          ),
        /page\.items.*数组/u,
      ],
      [
        "page.hasMore 非布尔值",
        () =>
          sseResponse(
            `event: run-events\ndata: ${JSON.stringify({
              run: { id: "run_sdk", threadId: "thread_sdk", status: "running" },
              page: { attemptId: "attempt_sdk", items: [], hasMore: secret },
            })}\n\n`,
          ),
        /page\.hasMore.*布尔值/u,
      ],
      [
        "page.items[0].sequence 非整数",
        () =>
          sseResponse(
            `event: run-events\ndata: ${JSON.stringify({
              run: { id: "run_sdk", threadId: "thread_sdk", status: "running" },
              page: {
                attemptId: "attempt_sdk",
                items: [
                  {
                    eventId: "attempt_sdk-0",
                    sequence: secret,
                    type: "message.delta",
                    payload: {},
                  },
                ],
                hasMore: false,
              },
            })}\n\n`,
          ),
        /page\.items\[0\]\.sequence.*安全整数/u,
      ],
    ];
    for (const [label, respond, pattern] of cases) {
      const client = new HooxClient({
        baseUrl: "https://api.example.invalid",
        fetch: async () => respond(),
      });
      let caught: unknown;
      try {
        await client.streamRunEvents("thread_sdk", "run_sdk").next();
      } catch (error) {
        caught = error;
      }
      expect(caught, label).toBeInstanceOf(HooxError);
      const error = caught as HooxError;
      expect(error.code, label).toBe("INVALID_STREAM");
      expect(error.retryable, label).toBe(false);
      expect(error.message, label).toMatch(pattern);
      expect(error.message, label).not.toContain(secret);
    }
  });

  it("非法 SSE 不重试；取消退避和提前退出均释放连接", async () => {
    const invalid = new HooxClient({
      baseUrl: "https://api.example.invalid",
      fetch: async () => sseResponse("event: run-events\ndata: {bad}\n\n"),
    });
    await expect(invalid.streamRunEvents("thread_sdk", "run_sdk").next()).rejects.toMatchObject({
      code: "INVALID_STREAM",
    });
    const controller = new AbortController();
    const fetcher = vi.fn(async () => {
      throw new Error("断线");
    });
    const client = new HooxClient({ baseUrl: "https://api.example.invalid", fetch: fetcher });
    const waiting = expect(
      client.streamRunEvents("thread_sdk", "run_sdk", { signal: controller.signal }).next(),
    ).rejects.toMatchObject({ code: "ABORTED" });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    controller.abort();
    await waiting;
  });
});
