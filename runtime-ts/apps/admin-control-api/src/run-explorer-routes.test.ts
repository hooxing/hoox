import { type RunExplorerRepository, RunExplorerService } from "@hoox/admin-control";
import { userId } from "@hoox/domain";
import type { AuthContextResolver } from "@hoox/identity/auth";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterAll, describe, expect, it, vi } from "vitest";
import { type AdminControlApiDependencies, createAdminControlApiApp } from "./app.js";

const secret = "SECRET-模型正文";

it.each(["normal", "api"] as const)("后台验证交付拒绝 %s 运行", async (origin) => {
  const base = "/v1/admin/control/runs/tenant_a/run_1/artifacts";
  const headers = { authorization: "Bearer member" };
  const { app, repository } = fixture("admin", origin);
  for (const url of [base, `${base}/artifact_docx/download`]) {
    expect((await app.inject({ url, headers })).statusCode).toBe(404);
  }
  expect(repository.listArtifacts).not.toHaveBeenCalled();
  expect(repository.downloadArtifact).not.toHaveBeenCalled();
});

it.each(["playground", "evaluation"] as const)(
  "后台下载已发布的 %s 文件且要求正文权限",
  async (origin) => {
    const base = "/v1/admin/control/runs/tenant_a/run_1/artifacts";
    const headers = { authorization: "Bearer member" };
    const { app, repository } = fixture("admin", origin);
    const list = await app.inject({ url: base, headers });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.items).toEqual([
      { id: "artifact_docx", name: "公文.docx", sizeBytes: 3 },
    ]);
    const download = await app.inject({ url: `${base}/artifact_docx/download`, headers });
    expect(download.statusCode).toBe(200);
    expect(download.rawPayload).toEqual(Buffer.from([1, 2, 3]));
    expect(download.headers).toMatchObject({
      "cache-control": expect.stringContaining("no-store"),
      "content-type": "application/octet-stream",
      "content-disposition": "attachment",
      "content-length": "3",
      "content-digest": "sha-256=:A5BYxvLAy0ksUzsKTRTvd8wPeKvMztUofYShogEc+4E=:",
    });
    expect(repository.downloadArtifact).toHaveBeenCalledWith({
      actorUserId: "user_member",
      tenantId: "tenant_a",
      runId: "run_1",
      artifactId: "artifact_docx",
      auditId: "run_content_audit_1",
    });
    const viewer = fixture("viewer", origin);
    expect(
      (await viewer.app.inject({ url: `${base}/artifact_docx/download`, headers })).statusCode,
    ).toBe(401);
    expect(viewer.repository.downloadArtifact).not.toHaveBeenCalled();
  },
);

const summary = {
  tenantId: "tenant_a",
  runId: "run_1",
  threadId: "thread_1",
  threadTitle: "问题标题",
  userInput: "用户问题内容",
  status: "succeeded" as const,
  createdAt: "2026-11-19T00:00:00.000Z",
  updatedAt: "2026-11-19T00:00:10.000Z",
  agentDefinitionId: null,
  agentRevisionId: null,
  origin: null,
  attemptCount: 1,
  latestAttemptId: "attempt_1",
  finishedAt: "2026-11-19T00:00:10.000Z",
  durationMs: 10_000,
  modelCalls: 1,
  toolCalls: 0,
  failedToolCalls: 0,
  errorCount: 0,
  usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, generationDurationMs: 5 },
};

let activeRunRepository: RunExplorerRepository | undefined;
let sharedRunApp: FastifyInstance | undefined;

afterAll(async () => {
  await sharedRunApp?.close();
  sharedRunApp = undefined;
  activeRunRepository = undefined;
});

function fixture(
  role: "viewer" | "admin",
  origin: "playground" | "evaluation" | "normal" | "api" | null = null,
) {
  const repository = {
    resolveRole: vi.fn(async () => role),
    listRuns: vi.fn(async (_input: Parameters<RunExplorerRepository["listRuns"]>[0]) => [summary]),
    getRun: vi.fn(async () => ({
      ...summary,
      origin,
      attempts: [
        {
          attemptId: "attempt_1",
          status: "succeeded",
          stage: "finished",
          createdAt: "2026-11-19T00:00:01.000Z",
        },
      ],
    })),
    readOutline: vi.fn(async () => [
      {
        attemptId: "attempt_1",
        sequence: 0,
        kind: "agent_event",
        occurredAt: "2026-11-19T00:00:02.000Z",
        payload: { type: "message.delta", delta: "" },
      },
    ]),
    readContent: vi.fn(async (_input: Parameters<RunExplorerRepository["readContent"]>[0]) => [
      {
        attemptId: "attempt_1",
        sequence: 0,
        kind: "agent_event",
        occurredAt: "2026-11-19T00:00:02.000Z",
        payload: { type: "message.delta", delta: secret },
      },
    ]),
    listArtifacts: vi.fn(async () => [{ id: "artifact_docx", name: "公文.docx", sizeBytes: 3 }]),
    downloadArtifact: vi.fn(async () => ({
      bytes: new Uint8Array([1, 2, 3]),
      sizeBytes: 3,
      sha256: "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81",
    })),
  } satisfies RunExplorerRepository;
  if (sharedRunApp === undefined) {
    const delegated = new Proxy({} as RunExplorerRepository, {
      get(_target, property) {
        return (...args: unknown[]) => {
          if (activeRunRepository === undefined) {
            throw new Error("共享 Run 浏览器测试实例在活跃 inject 之外访问了仓储");
          }
          const method = Reflect.get(activeRunRepository, property, activeRunRepository);
          if (typeof method !== "function") {
            throw new TypeError(`共享 Run 浏览器仓储缺少方法：${String(property)}`);
          }
          return Reflect.apply(method, activeRunRepository, args);
        };
      },
    });
    const auth: AuthContextResolver = {
      resolve: vi.fn(async (input) =>
        input.authorization === "Bearer member" ? { userId: userId("user_member") } : undefined,
      ),
    };
    sharedRunApp = createAdminControlApiApp({
      auth,
      runs: new RunExplorerService(delegated, () => "run_content_audit_1"),
      control: {} as AdminControlApiDependencies["control"],
      identity: {} as AdminControlApiDependencies["identity"],
      modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
      skills: {} as AdminControlApiDependencies["skills"],
      readiness: { async probe() {} },
    });
  }
  const instance = sharedRunApp;
  const app = {
    async inject(options: InjectOptions | string) {
      activeRunRepository = repository;
      try {
        return await instance.inject(options);
      } finally {
        activeRunRepository = undefined;
      }
    },
    async close() {
      if (activeRunRepository === repository) activeRunRepository = undefined;
    },
  };
  return { app, repository };
}

const headers = { authorization: "Bearer member" };

describe("后台 Run 浏览器 API", () => {
  it("未认证请求被拒绝且不触达存储", async () => {
    const { app, repository } = fixture("admin");
    const response = await app.inject({
      method: "POST",
      url: "/v1/admin/control/runs",
      payload: {},
    });
    expect(response.statusCode).toBe(401);
    expect(repository.listRuns).not.toHaveBeenCalled();
    await app.close();
  });

  it("列表校验筛选参数并转交服务", async () => {
    const { app, repository } = fixture("viewer");
    const invalid = await app.inject({
      method: "POST",
      url: "/v1/admin/control/runs",
      payload: { status: "unknown" },
      headers,
    });
    expect(invalid.statusCode).toBe(400);
    const response = await app.inject({
      method: "POST",
      url: "/v1/admin/control/runs",
      payload: {
        tenantId: "tenant_a",
        status: "succeeded",
        origin: "api",
        limit: 10,
        search: "PRIVATE SEARCH",
      },
      headers,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      contentAccess: false,
      items: [{ runId: "run_1", durationMs: 10_000, agentDefinitionId: null, origin: null }],
    });
    expect(repository.listRuns.mock.calls.at(-1)?.[0]).toMatchObject({
      tenantId: "tenant_a",
      status: "succeeded",
      origin: "api",
      limit: 11,
    });
    await app.close();
  });

  it("正文权限允许省略工作区按筛查结果过滤", async () => {
    const { app, repository } = fixture("admin");
    const payload = {
      screeningCategory: "has_issue",
      screeningLabel: "wrong_tool",
      screeningStatus: "completed",
    };
    const response = await app.inject({
      method: "POST",
      url: "/v1/admin/control/runs",
      payload,
      headers,
    });
    expect(response.statusCode).toBe(200);
    expect(repository.listRuns.mock.calls[0]?.[0]).toMatchObject({
      ...payload,
      audit: { querySummary: { ...payload, tenantId: null } },
    });
    expect(repository.listRuns.mock.calls[0]?.[0]).not.toHaveProperty("tenantId");
    await app.close();

    const viewer = fixture("viewer");
    expect(
      (await viewer.app.inject({ method: "POST", url: "/v1/admin/control/runs", payload, headers }))
        .statusCode,
    ).toBe(401);
    expect(viewer.repository.listRuns).not.toHaveBeenCalled();
    await viewer.app.close();
  });

  it("无正文权限时详情只有结构，正文接口返回 401 且不读取正文", async () => {
    const { app, repository } = fixture("viewer");
    const detail = await app.inject({
      method: "GET",
      url: "/v1/admin/control/runs/tenant_a/run_1",
      headers,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data).toMatchObject({
      attemptId: "attempt_1",
      contentAccess: false,
      timeline: { records: [{ kind: "assistant", summary: "模型回复" }] },
    });
    const content = await app.inject({
      method: "GET",
      url: "/v1/admin/control/runs/tenant_a/run_1/content",
      headers,
    });
    expect(content.statusCode).toBe(401);
    expect(content.body).not.toContain(secret);
    expect(repository.readContent).not.toHaveBeenCalled();
    await app.close();
  });

  it("admin 打开详情直接读取正文并写入审计", async () => {
    const { app, repository } = fixture("admin");
    const response = await app.inject({
      method: "GET",
      url: "/v1/admin/control/runs/tenant_a/run_1/content?attemptId=attempt_1",
      headers,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.json().data).toMatchObject({
      auditId: "run_content_audit_1",
      timeline: { records: [{ kind: "assistant", detail: { text: secret } }] },
    });
    expect(repository.readContent).toHaveBeenCalledWith(
      expect.objectContaining({ auditId: "run_content_audit_1", attemptId: "attempt_1" }),
    );
    const missing = await app.inject({
      method: "GET",
      url: "/v1/admin/control/runs/tenant_a/run_1/content?attemptId=attempt_other",
      headers,
    });
    expect(missing.statusCode).toBe(404);
    await app.close();
  });
});
