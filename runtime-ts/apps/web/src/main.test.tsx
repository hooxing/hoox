// @vitest-environment jsdom

import { type BrandConfiguration, DEFAULT_BRANDING } from "@hoox/protocol";
import { appendFileReferences, type FileReference } from "@hoox/protocol/file-references";
import { BrandingProvider } from "@hoox/ui-theme/branding";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { developmentSession, persistAccountSession, readAccountSession } from "./account-access.js";
import {
  ApiError,
  type Artifact,
  type HistoryFile,
  type Run,
  RuntimeApi,
  type TeamSummary,
  type Thread,
  type ThreadInputReceipt,
} from "./api.js";
import {
  App,
  compactThreadTitle,
  deriveThreadTitle,
  nextExpectedUserOccurrence,
  shouldContinueRunPolling,
  shouldFollowLatest,
} from "./main.js";
import { settle, waitForAssertion } from "./testing/dom-settle.js";

type AppApi = NonNullable<ComponentProps<typeof App>["apiClient"]>;

const thread = (id: string, status: Thread["status"] = "active"): Thread => ({
  id,
  title: `会话 ${id}`,
  status,
  createdAt: "2026-07-29T00:00:00.000Z",
  updatedAt: "2026-07-29T00:00:00.000Z",
});

const run = (id: string, threadId: string): Run => ({
  id,
  threadId,
  status: "succeeded",
  createdAt: "2026-07-29T00:00:00.000Z",
  updatedAt: "2026-07-29T00:00:00.000Z",
});

const queuedReceipt = (queuedRun: Run): ThreadInputReceipt => ({
  receiptId: `receipt_${queuedRun.id}`,
  inputSequence: 1,
  queueSequence: 1,
  requestedMode: "auto",
  disposition: "queued",
  queuedRunId: queuedRun.id,
  queuedRun,
  createdAt: queuedRun.createdAt,
  updatedAt: queuedRun.updatedAt,
});

const textArtifact = (): Artifact => ({
  id: "artifact_text",
  name: "report.txt",
  mediaType: "text/plain; charset=utf-8",
  sizeBytes: 41,
  status: "published",
  createdAt: "2026-07-29T00:00:00.000Z",
  updatedAt: "2026-07-29T00:00:00.000Z",
});

function apiFixture(overrides: Partial<AppApi> = {}): AppApi {
  const defaultThread = thread("thread_default");
  const defaultRun = run("run_default", defaultThread.id);
  return {
    listThreads: vi.fn(async () => []),
    listLatestRuns: vi.fn(async () => []),
    getRun: vi.fn(async () => defaultRun),
    listEvents: vi.fn(async () => ({ attemptId: undefined, items: [] })),
    listArtifacts: vi.fn(async () => []),
    createThread: vi.fn(async () => defaultThread),
    archiveThread: vi.fn(async () => defaultThread),
    submitThreadInput: vi.fn(async () => queuedReceipt(defaultRun)),
    getThreadInputReceipt: vi.fn(async () => queuedReceipt(defaultRun)),
    cancelRun: vi.fn(async () => defaultRun),
    downloadArtifact: vi.fn(async () => "https://example.invalid/download"),
    previewArtifact: vi.fn(async () => ({
      kind: "url" as const,
      url: "https://example.invalid/preview",
    })),
    uploadResource: vi.fn(async (file: File) => ({
      resourceId: "resource_uploaded",
      versionId: "resource_version_uploaded",
      name: file.name,
      path: `/resources/resource_uploaded/resource_version_uploaded/${file.name}`,
      mediaType: file.type || "application/octet-stream",
      sizeBytes: file.size,
    })),
    ...overrides,
  };
}

type Deferred<T> = {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const mountedRoots: Root[] = [];

function mount(
  apiClient: AppApi,
  branding?: BrandConfiguration,
  withLocaleSwitch = false,
): { readonly container: HTMLDivElement; readonly root: Root } {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.push(root);
  const app = branding ? (
    <BrandingProvider load={false} initial={branding}>
      <App apiClient={apiClient} />
    </BrandingProvider>
  ) : (
    <App apiClient={apiClient} />
  );
  act(() =>
    root.render(
      withLocaleSwitch ? <UiLocaleProvider initialLocale="zh-CN">{app}</UiLocaleProvider> : app,
    ),
  );
  return { container, root };
}

function mountAt(
  path: string,
  apiClient: AppApi,
  branding?: BrandConfiguration,
  withLocaleSwitch = false,
): { readonly container: HTMLDivElement; readonly root: Root } {
  window.history.replaceState(null, "", path);
  return mount(apiClient, branding, withLocaleSwitch);
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.history.replaceState(null, "", "/app");
  window.localStorage.clear();
  window.sessionStorage.clear();
  persistAccountSession(window.localStorage, developmentSession);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({
      matches: false,
      media: "(max-width: 820px)",
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  for (const root of mountedRoots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("Agent 工作台恢复接入", () => {
  it("无需点击即可发现中断自动收口后激活的后续队列 Run", async () => {
    vi.useFakeTimers();
    const activeThread = thread("thread_recovery_queue");
    const interrupted: Run = {
      ...run("run_recovery", activeThread.id),
      status: "running",
    };
    const endedRun: Run = { ...run(interrupted.id, activeThread.id), status: "failed" };
    const queued = { ...run("run_queued", activeThread.id), status: "queued" as const };
    let ended = false;
    const api = apiFixture({
      listThreads: vi.fn(async () => [activeThread]),
      listLatestRuns: vi.fn(async () => (ended ? [queued] : [interrupted])),
      getRun: vi.fn(async (_threadId, runId) =>
        runId === queued.id ? queued : ended ? endedRun : interrupted,
      ),
      listEvents: vi.fn(async () => ({
        attemptId: "attempt_recovery",
        items: [
          {
            eventId: "recovery-notice",
            sequence: 0,
            kind: "agent_event" as const,
            type: "runtime.notice",
            payload: {
              level: "error",
              code: "PERSISTENCE_UNAVAILABLE",
              message: "运行状态暂时无法可靠保存，本次任务已中断。",
            },
            occurredAt: activeThread.createdAt,
          },
        ],
      })),
      cancelRun: vi.fn(async () => {
        ended = true;
        return endedRun;
      }),
    });
    const { container } = mountAt(`/app/threads/${activeThread.id}`, api);
    await settle();
    expect(container.querySelector(".run-failure-notice button")).toBeNull();
    ended = true;
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    await settle();
    expect(api.cancelRun).not.toHaveBeenCalled();
    expect(container.querySelector('[data-run-id="run_queued"]')).not.toBeNull();
  });
  it("品牌隐藏交付物面板不改变数据权限或团队入口", async () => {
    const personalThread = thread("branding_personal");
    const latest = run("branding_run", personalThread.id);
    const team = {
      id: "tenant_brand_team",
      displayName: "品牌测试团队",
      role: "owner" as const,
      joinedAt: "2026-08-09T08:00:00.000Z",
    };
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [personalThread]),
      listLatestRuns: vi.fn(async () => [latest]),
      getRun: vi.fn(async () => latest),
      listArtifacts: vi.fn(async () => [textArtifact()]),
      listTeams: vi.fn(async () => [team]),
      createTeam: vi.fn(async () => team),
      listTeamMembers: vi.fn(async () => []),
      changeTeamMemberRole: vi.fn(),
      removeTeamMember: vi.fn(),
      dissolveTeam: vi.fn(),
      forkThread: vi.fn(async () => thread("published_brand")),
    });
    const baseline = mountAt(`/app/threads/${personalThread.id}`, apiClient);
    await settle();
    expect(baseline.container.querySelector(".inline-artifact-delivery")).not.toBeNull();
    expect(baseline.container.textContent).toContain("发布到团队");
    const hidden = mountAt(`/app/threads/${personalThread.id}`, apiClient, {
      ...DEFAULT_BRANDING,
      hiddenModules: ["artifacts"],
    });
    await settle();
    expect(hidden.container.querySelector(".inline-artifact-delivery")).toBeNull();
    expect(hidden.container.textContent).toContain("发布到团队");
    expect(hidden.container.textContent).toContain("品牌测试团队");
    expect(apiClient.listArtifacts).toHaveBeenCalledWith(personalThread.id, latest.id);
  });
  it("默认品牌关键 DOM 不变；定制品牌及页脚不影响功能入口", async () => {
    const apiClient = apiFixture({
      listSkills: vi.fn(async () => ({ items: [] })),
      listInstalledSkills: vi.fn(async () => []),
      installSkill: vi.fn(),
      setSkillEnabled: vi.fn(),
      uninstallSkill: vi.fn(),
      listScheduledTasks: vi.fn(async () => []),
      createScheduledTask: vi.fn(),
      updateScheduledTask: vi.fn(),
      listHistoryFiles: vi.fn(async () => ({
        items: [],
        range: { activeAfter: "2026-02-07T00:00:00.000Z" },
        hasMore: false,
        hasOlder: false,
      })),
      downloadHistoryFile: vi.fn(async () => "https://example.invalid/history"),
    });
    const baseline = mount(apiClient);
    await settle();
    const baselineHtml = baseline.container.querySelector(".brand")?.outerHTML;
    const defaults = mount(apiClient, DEFAULT_BRANDING);
    await settle();
    expect(defaults.container.querySelector(".brand")?.outerHTML).toBe(baselineHtml);
    expect(
      Array.from(defaults.container.querySelectorAll("button")).some(
        (btn) => btn.textContent?.trim() === "技能中心",
      ),
    ).toBe(true);
    expect(
      Array.from(defaults.container.querySelectorAll("button")).some(
        (btn) => btn.textContent?.trim() === "定时任务",
      ),
    ).toBe(true);
    expect(
      Array.from(defaults.container.querySelectorAll("button")).some(
        (btn) => btn.textContent?.trim() === "云盘",
      ),
    ).toBe(true);
    const custom = mount(apiClient, {
      ...DEFAULT_BRANDING,
      productName: "定制工作台",
      primaryColor: "#ffff00",
      footerLinks: [{ text: "支持中心", url: "https://example.invalid/support" }],
      hiddenModules: ["artifacts"],
    });
    await settle();
    expect(custom.container.textContent).toContain("定制工作台");
    expect(
      custom.container.querySelector('a[href="https://example.invalid/support"]'),
    ).not.toBeNull();
    expect(
      Array.from(custom.container.querySelectorAll("button")).some(
        (btn) => btn.textContent?.trim() === "技能中心",
      ),
    ).toBe(true);
    expect(
      Array.from(custom.container.querySelectorAll("button")).some(
        (btn) => btn.textContent?.trim() === "定时任务",
      ),
    ).toBe(true);
    expect(
      Array.from(custom.container.querySelectorAll("button")).some(
        (btn) => btn.textContent?.trim() === "云盘",
      ),
    ).toBe(true);
    expect(document.documentElement.style.getPropertyValue("--action-primary")).toBe("#ffff00");
  });
  it("终端用户工作台不渲染集成配置入口", async () => {
    const legacyApi = {
      ...apiFixture(),
      listApiKeys: vi.fn(),
      createApiKey: vi.fn(),
      revokeApiKey: vi.fn(),
      listWebhooks: vi.fn(),
      createWebhook: vi.fn(),
      rotateWebhookSecret: vi.fn(),
      disableWebhook: vi.fn(),
      deleteWebhook: vi.fn(),
    };
    const { container } = mount(legacyApi);
    await waitForAssertion(() => expect(container.querySelector(".workspace")).not.toBeNull());
    await settle();
    expect(container.querySelector("button.api-key-entry")).toBeNull();
    expect(container.textContent).not.toContain("API Key");
    expect(container.textContent).not.toContain("Webhook 管理");
    expect(legacyApi.listApiKeys).not.toHaveBeenCalled();
    expect(legacyApi.listWebhooks).not.toHaveBeenCalled();
  });
  it("恢复选区草稿，空文字也可发送；引用保持旧版本并在成功后清除", async () => {
    const active = thread("reference_thread");
    const reference: FileReference = {
      source: {
        threadId: active.id,
        runId: "old_run",
        artifactId: "old_artifact",
        versionId: "old_version",
        name: "报告.docx",
      },
      selection: { kind: "text", quote: "待修改内容", start: 0, end: 5 },
    };
    const storageKey = `hoox.conversation-draft.v1:${encodeURIComponent(developmentSession.profile.id)}:references:${JSON.stringify([null, active.id])}`;
    sessionStorage.setItem(storageKey, JSON.stringify([{ id: "draft_reference", reference }]));
    const queuedRun = run("new_run", active.id);
    const submitThreadInput = vi.fn(async () => ({
      receiptId: "reference_receipt",
      inputSequence: 1,
      requestedMode: "auto" as const,
      disposition: "queued" as const,
      queuedRun,
      createdAt: queuedRun.createdAt,
      updatedAt: queuedRun.updatedAt,
    }));
    const { container } = mountAt(
      `/app/threads/${active.id}`,
      apiFixture({ listThreads: async () => [active], submitThreadInput }),
    );
    await settle();
    expect(container.querySelector('[aria-label="待发送引用"]')?.textContent).toContain(
      "报告.docx",
    );
    const sendButton = container.querySelector<HTMLButtonElement>('[aria-label="发送任务"]');
    expect(sendButton?.disabled).toBe(false);
    await act(async () => sendButton?.click());
    await settle();
    expect(submitThreadInput).toHaveBeenCalledWith(
      active.id,
      "请处理本轮提供的文件。",
      undefined,
      [],
      [reference],
      expect.any(String),
    );
    expect(sessionStorage.getItem(storageKey)).toBeNull();
    expect(container.querySelector('[aria-label="引用的文件区域"]')?.textContent).toContain(
      "报告.docx",
    );
  });

  it("历史交付物独立加载，只重试暂时失败的轮次", async () => {
    vi.useFakeTimers();
    const active = thread("artifact_history");
    let failed = false;
    const calls = vi.fn(async (_threadId: string, runId: string) => {
      if (runId === "denied") throw new ApiError("不可访问", 403, false);
      if (runId === "transient" && !failed) {
        failed = true;
        throw new ApiError("暂不可用", 503, true);
      }
      return [{ ...textArtifact(), id: `artifact_${runId}`, name: `${runId}.txt` }];
    });
    const { container } = mountAt(
      `/app/threads/${active.id}`,
      apiFixture({
        listThreads: async () => [active],
        listThreadContext: async () =>
          ["transient", "success", "denied"].map((runId, index) => ({
            role: "assistant" as const,
            runId,
            sequence: index + 1,
            text: `已执行 ${runId}`,
            createdAt: active.createdAt,
          })),
        listArtifacts: calls,
      }),
    );
    await settle();
    expect(container.textContent).toContain("success.txt");
    expect(container.textContent).not.toContain("transient.txt");
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(container.textContent).toContain("transient.txt");
    expect(calls.mock.calls.map(([, id]) => id)).toEqual([
      "transient",
      "success",
      "denied",
      "transient",
    ]);
  });

  it("历史引用从原 Run 和不可变版本重新读取，切换会话立即关闭预览", async () => {
    const active = thread("reference_history");
    const reference: FileReference = {
      source: {
        threadId: active.id,
        runId: "old_run",
        artifactId: "old_artifact",
        versionId: "old_version",
        name: "报告.docx",
      },
      selection: { kind: "page", page: 2 },
    };
    const readArtifactContent = vi.fn(async () => new Promise<ArrayBuffer>(() => {}));
    const { container } = mountAt(
      `/app/threads/${active.id}`,
      apiFixture({
        listThreads: async () => [active],
        listThreadContext: async () => [
          {
            role: "user",
            sequence: 1,
            text: appendFileReferences("修改这页", [reference]),
            createdAt: active.createdAt,
          },
        ],
        readArtifactContent,
      }),
    );
    await settle();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="引用的文件区域"] button')?.click(),
    );
    expect(readArtifactContent).toHaveBeenCalledWith(reference.source, expect.any(AbortSignal));
    expect(container.querySelector("iframe")?.getAttribute("sandbox")).toBe("allow-same-origin");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="关闭文件预览"]')?.click(),
    );
    expect(container.querySelector(".file-preview-panel")).toBeNull();
  });

  it("重新挂载工作台恢复当前会话文字草稿，成功发送后不再恢复", async () => {
    const selected = thread("draft_restore");
    const apiClient = apiFixture({ listThreads: async () => [selected] });
    const first = mountAt(`/app/threads/${selected.id}`, apiClient);
    await settle();
    const input = first.container.querySelector("textarea");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        input,
        "刷新保留",
      );
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => first.root.render(null));
    const restored = mount(apiClient);
    await settle();
    expect(restored.container.querySelector("textarea")?.value).toBe("刷新保留");
    await act(async () =>
      restored.container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await settle();
    act(() => restored.root.render(null));
    const sent = mount(apiClient);
    await settle();
    expect(sent.container.querySelector("textarea")?.value).toBe("");
  });

  it.each(["failed", "rejected"] as const)(
    "新会话已创建但提交 %s 时，刷新仍恢复待重试内容",
    async (outcome) => {
      let created = false;
      const selected = thread("draft_failed");
      const submittedKeys: string[] = [];
      let submitAttempts = 0;
      const apiClient = apiFixture({
        listThreads: async () => (created ? [selected] : []),
        createThread: async () => {
          created = true;
          return selected;
        },
        submitThreadInput: async (...args) => {
          submittedKeys.push(args[5] ?? "");
          submitAttempts += 1;
          if (outcome === "failed" && submitAttempts === 1) {
            throw new ApiError("提交失败", 503, true);
          }
          if (outcome === "failed") return queuedReceipt(run("retried_run", selected.id));
          return {
            receiptId: "rejected_draft",
            inputSequence: 1,
            requestedMode: "auto",
            disposition: "rejected",
            rejectionCode: "RUN_NOT_RUNNING",
            createdAt: selected.createdAt,
            updatedAt: selected.updatedAt,
          };
        },
      });
      const first = mount(apiClient);
      await settle();
      const input = first.container.querySelector("textarea");
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
          input,
          "失败重试草稿",
        );
        input?.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () =>
        first.container
          .querySelector("form")
          ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
      );
      await settle();
      expect(first.container.querySelector("textarea")?.value).toBe("失败重试草稿");
      act(() => first.root.render(null));
      const restored = mount(apiClient);
      await settle();
      expect(restored.container.querySelector("textarea")?.value).toBe("失败重试草稿");
      if (outcome === "failed") {
        await act(async () =>
          restored.container
            .querySelector("form")
            ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
        );
        await settle();
        expect(submittedKeys).toHaveLength(2);
        expect(submittedKeys[1]).toBe(submittedKeys[0]);
        expect(restored.container.querySelector("textarea")?.value).toBe("");
      }
    },
  );

  it("内容异步增高时跟随底部，重复通知和用户回看不重写滚动位置", async () => {
    let resized: (() => void) | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    try {
      const active = run("run_scroll", "thread_scroll");
      const { container } = mountAt(
        `/app/threads/${active.threadId}`,
        apiFixture({
          listThreads: vi.fn(async () => [thread(active.threadId)]),
          listLatestRuns: vi.fn(async () => [active]),
          getRun: vi.fn(async () => active),
        }),
      );
      await settle();
      const area = container.querySelector<HTMLElement>(".run-area");
      if (area === null) throw new Error("缺少滚动区域");
      let height = 400;
      let top = 0;
      const writeTop = vi.fn((value: number) => {
        top = value;
      });
      Object.defineProperties(area, {
        scrollHeight: { get: () => height },
        clientHeight: { get: () => 100 },
        scrollTop: { get: () => top, set: writeTop },
      });
      act(() => resized?.());
      expect(top).toBe(300);
      act(() => resized?.());
      expect(writeTop).toHaveBeenCalledOnce();
      top = 40;
      act(() => area.dispatchEvent(new Event("scroll", { bubbles: true })));
      height = 600;
      act(() => resized?.());
      expect(top).toBe(40);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("正文不等待辅助接口，完整排空前不跳到下一 Run，切走后取消连接", async () => {
    const active = { ...run("run_stream", "thread_stream"), status: "running" as const };
    const artifacts = deferred<Artifact[]>();
    let connectionSignal: AbortSignal | undefined;
    const api = apiFixture({
      listThreads: vi.fn(async () => [thread(active.threadId)]),
      listLatestRuns: vi.fn(async () => [active]),
      getRun: vi.fn(async () => ({ ...active, status: "succeeded" as const })),
      listArtifacts: vi.fn(() => artifacts.promise),
      streamEvents: vi.fn(async (_thread, _run, _cursor, signal, receive) => {
        connectionSignal = signal;
        receive(
          {
            attemptId: "attempt_stream",
            hasMore: false,
            items: [
              {
                eventId: "attempt_stream-0",
                sequence: 0,
                kind: "agent_event",
                type: "message.delta",
                payload: { delta: "不等待附件的文字" },
                occurredAt: active.createdAt,
              },
            ],
          },
          active,
        );
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return "settled" as const;
      }),
    });
    const { container, root } = mountAt(`/app/threads/${active.threadId}`, api, undefined, true);
    await waitForAssertion(() => expect(container.textContent).toContain("不等待附件的文字"));
    act(() => container.querySelector<HTMLButtonElement>(".account-menu-trigger")?.click());
    act(() => container.querySelector<HTMLButtonElement>(".ui-language-trigger")?.click());
    act(() =>
      container.querySelector<HTMLButtonElement>('.ui-switch-menu button[lang="en"]')?.click(),
    );
    expect(connectionSignal?.aborted).toBe(false);
    expect(api.streamEvents).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("不等待附件的文字");
    expect(container.querySelector("textarea")?.placeholder).toContain("Describe your task.");
    expect(document.documentElement.lang).toBe("en");
    await settle();
    expect(api.listEvents).not.toHaveBeenCalled();
    artifacts.resolve([]);
    await settle();
    expect(api.listLatestRuns).toHaveBeenCalledOnce();
    act(() => root.render(<div />));
    expect(connectionSignal?.aborted).toBe(true);
    await settle();
  });

  it("终态帧独立刷新交付文件，迟到的运行中快照不能覆盖它", async () => {
    const active = thread("thread_live_delivery");
    const running: Run = { ...run("run_live_delivery", active.id), status: "running" };
    const finished: Run = {
      ...running,
      status: "succeeded",
      updatedAt: "2026-07-29T00:00:01.000Z",
    };
    const oldArtifacts = deferred<readonly Artifact[]>();
    const finish = deferred<void>();
    const streamEnded = deferred<void>();
    const listArtifacts = vi
      .fn<RuntimeApi["listArtifacts"]>()
      .mockReturnValueOnce(oldArtifacts.promise)
      .mockResolvedValue([textArtifact()]);
    let latest = running;
    const api = apiFixture({
      listThreads: vi.fn(async () => [active]),
      listLatestRuns: vi.fn(async () => [latest]),
      getRun: vi.fn(async () => latest),
      listArtifacts,
      streamEvents: vi.fn<RuntimeApi["streamEvents"]>(
        async (_thread, _run, _cursor, signal, receive) => {
          const page = { attemptId: "attempt_delivery", hasMore: false, items: [] };
          receive(page, running);
          await finish.promise;
          receive(page, finished);
          await Promise.race([
            streamEnded.promise,
            new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve())),
          ]);
          return "settled";
        },
      ),
    });
    const { container } = mountAt(`/app/threads/${active.id}`, api);
    await settle();
    expect(listArtifacts).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".inline-artifact-delivery")).toBeNull();

    latest = finished;
    await act(async () => finish.resolve());
    expect(container.querySelector(".inline-artifact-delivery")?.textContent ?? "").toContain(
      "report.txt",
    );

    await act(async () => oldArtifacts.resolve([]));
    expect(container.querySelector(".inline-artifact-delivery")?.textContent ?? "").toContain(
      "report.txt",
    );
    await act(async () => streamEnded.resolve());
  });

  it.each(["frame", "terminal", "unrelated"] as const)(
    "断线提示延迟显示，按 %s 对账只清除实时输出的错误",
    async (mode) => {
      vi.useFakeTimers();
      const active: Run = { ...run("run_stream_error", "thread_stream_error"), status: "running" };
      const disconnected = new ApiError("实时输出暂时中断", 502, true);
      const unrelated = new ApiError("取消任务失败", 409, false);
      let current = active;
      const connection = deferred<void>();
      const stream = vi.fn<RuntimeApi["streamEvents"]>(
        async (_thread, _run, _cursor, signal, receive) => {
          if (stream.mock.calls.length <= 5) throw disconnected;
          await connection.promise;
          receive({ attemptId: "attempt_reconnected", hasMore: false, items: [] }, current);
          await new Promise<void>((resolve) => {
            if (signal.aborted) resolve();
            else signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return "settled";
        },
      );
      const api = apiFixture({
        listThreads: vi.fn(async () => [thread(active.threadId)]),
        listLatestRuns: vi.fn(async () => [active]),
        getRun: vi.fn(async () => current),
        streamEvents: stream,
        cancelRun: vi.fn(async () => {
          throw unrelated;
        }),
      });
      const { container } = mountAt(`/app/threads/${active.threadId}`, api, undefined, true);
      await settle();
      await act(async () => vi.advanceTimersByTimeAsync(3000));
      expect(container.textContent).not.toContain(disconnected.message);
      await act(async () => vi.advanceTimersByTimeAsync(750));
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        disconnected.message,
      );
      await act(async () => vi.advanceTimersByTimeAsync(4000));
      if (mode === "terminal") {
        current = { ...active, status: "cancelled" };
        await act(async () => vi.advanceTimersByTimeAsync(15_000));
        expect(container.textContent).toContain("已停止");
      } else {
        if (mode === "unrelated") {
          const stop = container.querySelector<HTMLButtonElement>('button[aria-label="停止运行"]');
          expect(stop).not.toBeNull();
          act(() => stop?.click());
          await settle();
          expect(container.textContent).toContain(unrelated.message);
        }
        connection.resolve(undefined);
        await settle();
        if (mode === "unrelated") expect(container.textContent).toContain(unrelated.message);
      }
      expect(container.textContent).not.toContain(disconnected.message);
      connection.resolve(undefined);
    },
  );
  it("没有会话时使用透明横版品牌图作为欢迎标识", async () => {
    const { container } = mount(apiFixture());

    await settle();

    expect(
      container
        .querySelector<HTMLImageElement>(".empty.primary .welcome-logo")
        ?.getAttribute("src"),
    ).toBe("/brand/hoox-horizontal-transparent.png");
    expect(container.querySelector(".empty.primary")?.textContent).not.toContain("✦");
  });

  it("技能中心与云盘作为侧栏独立入口显示在任务列表上方", async () => {
    const { container } = mount(
      apiFixture({
        listSkills: vi.fn(async () => ({ items: [] })),
        listInstalledSkills: vi.fn(async () => []),
        installSkill: vi.fn(async () => {
          throw new Error("不应安装技能");
        }),
        setSkillEnabled: vi.fn(async () => {
          throw new Error("不应更新技能");
        }),
        uninstallSkill: vi.fn(async () => {
          throw new Error("不应卸载技能");
        }),
        listScheduledTasks: vi.fn(async () => []),
        createScheduledTask: vi.fn(async () => {
          throw new Error("不应创建定时任务");
        }),
        updateScheduledTask: vi.fn(async () => {
          throw new Error("不应更新定时任务");
        }),
        listHistoryFiles: vi.fn(async () => ({
          items: [],
          range: { activeAfter: "2026-02-07T00:00:00.000Z" },
          hasMore: false,
          hasOlder: false,
        })),
        downloadHistoryFile: vi.fn(async () => "http://127.0.0.1/history-download"),
      }),
    );

    await settle();

    const createEntry = container.querySelector(".thread-create");
    const skillCenterEntry = container.querySelector(".skill-center-entry");
    const automationEntry = container.querySelector(".automation-entry");
    const cloudDriveEntry = container.querySelector(".cloud-drive-entry");
    const taskHeading = container.querySelector(".thread-heading");
    expect(createEntry).not.toBeNull();
    expect(skillCenterEntry).not.toBeNull();
    expect(automationEntry).not.toBeNull();
    expect(cloudDriveEntry).not.toBeNull();
    expect(createEntry?.nextElementSibling).toBe(skillCenterEntry);
    expect(skillCenterEntry?.nextElementSibling).toBe(automationEntry);
    expect(automationEntry?.nextElementSibling).toBe(cloudDriveEntry);
    expect(cloudDriveEntry?.nextElementSibling).toBe(taskHeading);
  });

  it("工作台打开云盘弹窗后按 Escape 关闭并将焦点归还云盘按钮，且不误关下层预览", async () => {
    const active = thread("thread_cloud_esc");
    const latest = run("run_cloud_esc", active.id);
    const { container } = mountAt(
      `/app/threads/${active.id}`,
      apiFixture({
        listThreads: vi.fn(async () => [active]),
        listLatestRuns: vi.fn(async () => [latest]),
        getRun: vi.fn(async () => latest),
        listArtifacts: vi.fn(async () => [
          {
            ...textArtifact(),
            name: "report.md",
            mediaType: "text/markdown",
            resourceVersionId: "version_report",
          },
        ]),
        readArtifactContent: vi.fn(async () => new TextEncoder().encode("# 交付内容").buffer),
        listHistoryFiles: vi.fn(async () => ({
          items: [],
          range: { activeAfter: "2026-02-07T00:00:00.000Z" },
          hasMore: false,
          hasOlder: false,
        })),
        downloadHistoryFile: vi.fn(async () => "http://127.0.0.1/history-download"),
      }),
    );

    await settle();

    const previewButton = container.querySelector<HTMLButtonElement>(
      '[aria-label="预览 report.md"]',
    );
    await act(async () => previewButton?.click());
    await settle();
    expect(container.querySelector(".file-preview-panel")).not.toBeNull();

    const cloudDriveEntry = container.querySelector<HTMLButtonElement>(".cloud-drive-entry");
    if (cloudDriveEntry === null) throw new Error("未渲染云盘入口按钮");
    await act(async () => cloudDriveEntry.click());
    await settle();

    const dialog = container.querySelector<HTMLElement>(".cloud-drive-dialog");
    expect(dialog).not.toBeNull();
    expect(document.activeElement).toBe(dialog);

    const search = dialog?.querySelector<HTMLInputElement>("input");
    search?.focus();
    await act(async () =>
      search?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    await settle();

    expect(container.querySelector(".cloud-drive-dialog")).toBeNull();
    expect(container.querySelector(".file-preview-panel")).not.toBeNull();
    expect(document.activeElement).toBe(cloudDriveEntry);
  });

  it("单个团队发布到团队时先确认可见范围、包含内容与删除路径，取消不发布", async () => {
    const personalThread = thread("personal_task");
    const forkThread = vi.fn(async () => thread("published_task"));
    const { container } = mountAt(
      `/app/threads/${personalThread.id}`,
      apiFixture({
        listThreads: async () => [personalThread],
        forkThread,
        listTeams: async () => [
          {
            id: "team_ops",
            displayName: "市直机关公文工作组",
            role: "owner",
            joinedAt: "2026-08-09T08:00:00.000Z",
          },
        ],
        createTeam: vi.fn(),
        listTeamMembers: async () => [],
        changeTeamMemberRole: vi.fn(),
        removeTeamMember: vi.fn(),
        dissolveTeam: vi.fn(),
      }),
    );
    await settle();
    const publishSingle = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === "发布到团队",
    );
    expect(publishSingle).toBeDefined();
    await act(async () => publishSingle?.click());
    expect(forkThread).not.toHaveBeenCalled();
    const singleDialogText = document.querySelector(".action-dialog")?.textContent ?? "";
    expect(singleDialogText).toContain("市直机关公文工作组");
    expect(singleDialogText).toContain("标题和对话内容");
    expect(singleDialogText).toContain("该团队所有成员都可查看");
    expect(singleDialogText).toContain("可在团队对话列表中删除");
    await act(async () =>
      document.querySelector<HTMLButtonElement>(".action-dialog [data-cancel]")?.click(),
    );
    expect(forkThread).not.toHaveBeenCalled();

    await act(async () => publishSingle?.click());
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.action-dialog button[type="submit"]')?.click(),
    );
    expect(forkThread).toHaveBeenCalledExactlyOnceWith("personal_task", "team_ops");
  });

  it("多个团队发布到团队通过下拉选择目标并按角色实时说明删除权限，取消不创建分支", async () => {
    const personalThread = thread("personal_task");
    const forkThread = vi.fn(async () => thread("published_task"));
    const { container } = mountAt(
      `/app/threads/${personalThread.id}`,
      apiFixture({
        listThreads: async () => [personalThread],
        forkThread,
        listTeams: async () => [
          {
            id: "one",
            displayName: "华东运营组",
            role: "owner",
            joinedAt: "2026-08-09T08:00:00.000Z",
          },
          {
            id: "two",
            displayName: "华南支持组",
            role: "member",
            joinedAt: "2026-08-09T08:00:00.000Z",
          },
        ],
        createTeam: vi.fn(),
        listTeamMembers: async () => [],
        changeTeamMemberRole: vi.fn(),
        removeTeamMember: vi.fn(),
        dissolveTeam: vi.fn(),
      }),
    );
    await settle();
    const publish = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === "发布到团队",
    );
    expect(publish).toBeDefined();
    await act(async () => publish?.click());
    expect(forkThread).not.toHaveBeenCalled();
    expect(document.querySelector(".action-dialog")?.textContent).toContain("华东运营组");
    expect(document.querySelector(".action-dialog")?.textContent).toContain(
      "可在团队对话列表中删除",
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>(".action-dialog [data-cancel]")?.click(),
    );
    expect(forkThread).not.toHaveBeenCalled();
    await act(async () => publish?.click());
    const select = document.querySelector<HTMLSelectElement>(".action-dialog select");
    expect(select?.options).toHaveLength(2);
    await act(async () => {
      if (select) {
        select.value = "two";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    expect(document.querySelector(".action-dialog")?.textContent).toContain("华南支持组");
    expect(document.querySelector(".action-dialog")?.textContent).toContain(
      "需由团队管理员在团队对话列表中删除",
    );
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.action-dialog button[type="submit"]')?.click(),
    );
    expect(forkThread).toHaveBeenCalledExactlyOnceWith("personal_task", "two");
  });

  it("没有已加入团队时不显示发布到团队入口", async () => {
    const personalThread = thread("personal_task");
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [personalThread]),
      forkThread: vi.fn(async () => thread("published_task")),
      listTeams: vi.fn(async () => []),
      createTeam: vi.fn(async () => {
        throw new Error("本测试不创建团队");
      }),
      listTeamMembers: vi.fn(async () => []),
      changeTeamMemberRole: vi.fn(async () => {
        throw new Error("本测试不修改角色");
      }),
      removeTeamMember: vi.fn(async () => undefined),
      dissolveTeam: vi.fn(async () => undefined),
    });
    const { container } = mountAt(`/app/threads/${personalThread.id}`, apiClient);

    await settle();

    expect(container.querySelector(".conversation-header")?.textContent).not.toContain(
      "发布到团队",
    );
  });

  it("从侧栏在同一团队发送新对话后同步其他成员创建的对话", async () => {
    const team: TeamSummary = {
      id: "tenant_e1_team",
      displayName: "华东运营分析组",
      role: "owner",
      joinedAt: "2026-08-09T08:00:00.000Z",
    };
    const created = thread("thread_created_in_team");
    const colleague = thread("thread_created_by_colleague");
    const teamThreads: Thread[] = [];
    let activeTenant: string | undefined;
    const createThread = vi.fn(async () => {
      expect(activeTenant).toBe(team.id);
      teamThreads.unshift(created);
      return created;
    });
    const submitThreadInput = vi.fn(async () => {
      expect(activeTenant).toBe(team.id);
      return queuedReceipt(run("run_created_in_team", created.id));
    });
    const listThreadsForTenant = vi.fn(async (tenant?: string) =>
      tenant === team.id ? [...teamThreads] : [],
    );
    const setTenantId = vi.fn((tenant?: string) => {
      activeTenant = tenant;
    });
    const apiClient = apiFixture({
      listTeams: vi.fn(async () => [team]),
      createTeam: vi.fn(async () => team),
      listTeamMembers: vi.fn(async () => []),
      changeTeamMemberRole: vi.fn(),
      removeTeamMember: vi.fn(),
      dissolveTeam: vi.fn(),
      listThreadsForTenant,
      createThread,
      submitThreadInput,
      setTenantId,
    });
    const { container } = mount(apiClient);
    await settle();

    expect(container.querySelector(".empty.primary .space-picker")).toBeNull();
    expect(container.querySelector(".empty.primary .agent-picker")).toBeNull();
    expect(container.querySelector(".empty.primary > p")).toBeNull();
    expect(container.textContent).not.toContain("描述任务后会自动创建会话");
    expect(listThreadsForTenant.mock.calls.filter(([tenant]) => tenant === undefined)).toHaveLength(
      1,
    );

    const newTeamButton = container.querySelector<HTMLButtonElement>(
      `button[aria-label="在「${team.displayName}」新建对话"]`,
    );
    if (newTeamButton === null) throw new Error("未找到侧栏团队新增对话按钮");
    await act(async () => newTeamButton.click());
    await settle();
    expect(setTenantId).toHaveBeenLastCalledWith(team.id);
    expect(container.querySelector(".empty.primary > p")?.textContent).toContain(team.displayName);

    await act(async () =>
      container.querySelector<HTMLButtonElement>(".new-thread-button")?.click(),
    );
    await settle();
    expect(setTenantId).toHaveBeenLastCalledWith(undefined);
    expect(container.querySelector(".empty.primary > p")).toBeNull();

    await act(async () => newTeamButton.click());
    await settle();
    expect(container.querySelector(".team-sidebar-count")?.textContent).toBe("0");
    teamThreads.unshift(colleague);
    listThreadsForTenant.mockClear();
    const textarea = container.querySelector<HTMLTextAreaElement>(".composer textarea");
    if (textarea === null) throw new Error("未找到输入框");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        textarea,
        "华东冷链协议费率核对",
      );
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      textarea
        .closest("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(createThread).toHaveBeenCalledWith("华东冷链协议费率核对");
    expect(submitThreadInput).toHaveBeenCalledWith(
      created.id,
      "华东冷链协议费率核对",
      undefined,
      [],
      [],
      expect.any(String),
    );
    await waitForAssertion(() =>
      expect(container.querySelector(".team-sidebar-count")?.textContent).toBe("2"),
    );
    expect(container.querySelector('nav[aria-label="团队对话列表"]')?.textContent).toContain(
      colleague.title,
    );
    expect(listThreadsForTenant.mock.calls).toEqual([[team.id]]);
  });

  it("恢复可见或重新聚焦时刷新当前团队，切换团队后丢弃旧列表响应", async () => {
    const team: TeamSummary = {
      id: "team_shared",
      displayName: "Shared team",
      role: "member",
      joinedAt: "2026-08-09T08:00:00.000Z",
    };
    const otherTeam: TeamSummary = { ...team, id: "team_other", displayName: "Other team" };
    const selected = thread("thread_current");
    const colleague = thread("thread_colleague");
    const otherThread = thread("thread_other_team");
    const lateList = deferred<Thread[]>();
    let teamList: Thread[] | Promise<Thread[]> = [selected];
    const listThreadsForTenant = vi.fn(async (tenant?: string) => {
      if (tenant === team.id) return teamList;
      if (tenant === otherTeam.id) return [otherThread];
      return [];
    });
    window.history.replaceState(null, "", `/app/threads/${selected.id}?team=${team.id}`);
    const { container } = mount(
      apiFixture({
        listThreadsForTenant,
        listTeams: vi.fn(async () => [team, otherTeam]),
        createTeam: vi.fn(),
        listTeamMembers: vi.fn(),
        changeTeamMemberRole: vi.fn(),
        removeTeamMember: vi.fn(),
        dissolveTeam: vi.fn(),
      }),
      undefined,
      true,
    );
    await waitForAssertion(() =>
      expect(container.querySelector(".team-sidebar-count")?.textContent).toBe("1"),
    );
    act(() => container.querySelector<HTMLButtonElement>(".account-menu-trigger")?.click());
    act(() => container.querySelector<HTMLButtonElement>(".ui-language-trigger")?.click());
    act(() =>
      container.querySelector<HTMLButtonElement>('.ui-switch-menu button[lang="en"]')?.click(),
    );
    await settle();
    const teamNav = () => container.querySelector('nav[aria-label="Team conversations"]');
    expect(teamNav()?.querySelector(".thread.selected")?.textContent).toContain(selected.title);

    listThreadsForTenant.mockClear();
    teamList = [colleague, selected];
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(teamNav()?.textContent).toContain(colleague.title);
    expect(teamNav()?.querySelector(".thread.selected")?.textContent).toContain(selected.title);
    expect(listThreadsForTenant.mock.calls).toEqual([[team.id]]);

    teamList = lateList.promise;
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(listThreadsForTenant.mock.calls).toEqual([[team.id], [team.id]]);
    expect(teamNav()?.textContent).toContain(colleague.title);

    await act(async () => {
      window.history.pushState(null, "", `/app/threads/${otherThread.id}?team=${otherTeam.id}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitForAssertion(() => expect(teamNav()?.textContent).toContain(otherThread.title));
    await act(async () => lateList.resolve([colleague, selected]));
    expect(teamNav()?.querySelector(".thread.selected")?.textContent).toContain(otherThread.title);
    expect(teamNav()?.textContent).not.toContain(colleague.title);
    expect(container.querySelector(".team-sidebar-count")?.textContent).toBe("1");
  });

  it("个人任务永久保留，团队切换只改变团队任务栏，新建会话始终回到个人空间", async () => {
    const personalThread = thread("personal_task");
    const teamThread = thread("team_task");
    const teamSummary = {
      id: "tenant_product",
      displayName: "产品团队",
      role: "owner" as const,
      joinedAt: "2026-08-09T08:00:00.000Z",
    };
    const setTenantId = vi.fn();
    const apiClient = apiFixture({
      listThreadsForTenant: vi.fn(async (teamId?: string) =>
        teamId === teamSummary.id ? [teamThread] : [personalThread],
      ),
      setTenantId,
      listTeams: vi.fn(async () => [teamSummary]),
      createTeam: vi.fn(async () => teamSummary),
      listTeamMembers: vi.fn(async () => []),
      changeTeamMemberRole: vi.fn(async () => {
        throw new Error("本测试不修改角色");
      }),
      removeTeamMember: vi.fn(async () => undefined),
      dissolveTeam: vi.fn(async () => undefined),
    });
    const { container } = mount(apiClient);
    await settle();

    const personalNavigation = container.querySelector<HTMLElement>(
      'nav[aria-label="个人任务列表"]',
    );
    expect(personalNavigation?.textContent).toContain("会话 personal_task");

    // 团队对话区块默认折叠成小条，点击小条后展开展示团队对话列表
    const teamToggle = container.querySelector<HTMLButtonElement>(".team-sidebar-toggle");
    expect(teamToggle?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('nav[aria-label="团队对话列表"]')).toBeNull();
    await act(async () => teamToggle?.click());

    const teamNavigation = container.querySelector<HTMLElement>('nav[aria-label="团队对话列表"]');
    expect(teamNavigation?.textContent).toContain("会话 team_task");
    expect(container.querySelectorAll(".thread-heading")[0]?.textContent).toContain("个人任务");

    const teamTaskButton = teamNavigation?.querySelector<HTMLButtonElement>(".thread");
    await act(async () => teamTaskButton?.click());
    expect(setTenantId).toHaveBeenLastCalledWith(teamSummary.id);
    expect(personalNavigation?.textContent).toContain("会话 personal_task");

    const newConversation = container.querySelector<HTMLButtonElement>(".new-thread-button");
    await act(async () => newConversation?.click());
    expect(setTenantId).toHaveBeenLastCalledWith(undefined);
  });

  it("阅读同事的团队对话时直接呈现回复，无需读取反馈", async () => {
    const team: TeamSummary = {
      id: "tenant_product",
      displayName: "产品团队",
      role: "member",
      joinedAt: "2026-08-09T08:00:00.000Z",
    };
    const colleagueThread = { ...thread("team_task"), createdByUserId: "user_colleague" };
    const finished = run("run_team", colleagueThread.id);
    const getRunFeedback = vi.fn(async () => {
      throw new ApiError("反馈不可用", 404, false);
    });
    const { container } = mount(
      apiFixture({
        listTeams: async () => [team],
        createTeam: vi.fn(),
        listTeamMembers: vi.fn(),
        changeTeamMemberRole: vi.fn(),
        removeTeamMember: vi.fn(),
        dissolveTeam: vi.fn(),
        listThreadsForTenant: async (teamId) => (teamId === team.id ? [colleagueThread] : []),
        listLatestRuns: async () => [finished],
        getRun: async () => finished,
        listThreadContext: async () => [
          {
            role: "assistant",
            text: "月度数据已汇总",
            runId: finished.id,
            sequence: 1,
            createdAt: finished.createdAt,
          },
        ],
        getRunFeedback,
        putRunFeedback: vi.fn(),
        deleteRunFeedback: vi.fn(),
      }),
    );
    await settle();
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".team-sidebar-toggle")?.click(),
    );
    await act(async () =>
      container.querySelector<HTMLButtonElement>('nav[aria-label="团队对话列表"] .thread')?.click(),
    );
    await waitForAssertion(() => expect(container.textContent).toContain("月度数据已汇总"));
    expect(getRunFeedback).not.toHaveBeenCalled();
    expect(container.querySelector(".run-feedback")).toBeNull();
  });

  it("个人任务可以在侧栏改名和删除，归档任务不会重新出现在列表", async () => {
    const personalThread = thread("personal_manage");
    const archivedThread = thread("personal_archived", "archived");
    const renamePersonalThreadForTenant = vi.fn(
      async (_threadId: string, title: string, _teamId?: string) => ({
        ...personalThread,
        title,
        updatedAt: "2026-08-28T01:00:00.000Z",
      }),
    );
    const archiveThreadForTenant = vi.fn(async () => ({
      ...personalThread,
      status: "archived" as const,
    }));
    const { container } = mount(
      apiFixture({
        listThreadsForTenant: vi.fn(async () => [personalThread, archivedThread]),
        renamePersonalThreadForTenant,
        archiveThreadForTenant,
      }),
    );
    await settle();

    const navigation = container.querySelector<HTMLElement>('nav[aria-label="个人任务列表"]');
    expect(navigation?.querySelector('button[aria-label="会话 personal_manage"]')).not.toBeNull();
    expect(navigation?.querySelector('button[aria-label="会话 personal_archived"]')).toBeNull();

    const renameButton = navigation?.querySelector<HTMLButtonElement>(
      'button[aria-label^="重命名个人任务"]',
    );
    await act(async () => renameButton?.click());
    expect(renamePersonalThreadForTenant).not.toHaveBeenCalled();
    const input = document.querySelector<HTMLInputElement>(".action-dialog input");
    expect(input?.value).toBe(personalThread.title);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "新的个人任务名称",
      );
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.action-dialog button[type="submit"]')?.click(),
    );
    await settle();
    expect(renamePersonalThreadForTenant).toHaveBeenCalledWith(
      personalThread.id,
      "新的个人任务名称",
      undefined,
    );
    expect(navigation?.querySelector('button[aria-label="新的个人任务名称"]')).not.toBeNull();

    const deleteButton = navigation?.querySelector<HTMLButtonElement>(
      'button[aria-label^="删除个人任务"]',
    );
    await act(async () => deleteButton?.click());
    await waitForAssertion(() =>
      expect(document.querySelector(".action-dialog")?.textContent).toContain(
        "删除“新的个人任务名称”？任务将从个人任务列表移除。",
      ),
    );
    await settle();
    expect(archiveThreadForTenant).not.toHaveBeenCalled();
    await act(async () =>
      document.querySelector<HTMLButtonElement>(".action-dialog [data-cancel]")?.click(),
    );
    expect(archiveThreadForTenant).not.toHaveBeenCalled();
    await act(async () => deleteButton?.click());
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.action-dialog button[type="submit"]')?.click(),
    );
    await settle();
    expect(archiveThreadForTenant).toHaveBeenCalledWith(personalThread.id, undefined);
    expect(navigation?.querySelector('button[aria-label="新的个人任务名称"]')).toBeNull();
  });

  it.each(["owner", "admin", "member"] as const)(
    "团队侧栏按 %s 权限提供删除入口，归档任务刷新后仍隐藏",
    async (role) => {
      const team: TeamSummary = {
        id: "tenant_ops",
        displayName: "华东运营组",
        role,
        joinedAt: "2026-08-09T08:00:00.000Z",
      };
      const active = { ...thread("team_active"), title: "核对旺季冷链配送预算" };
      const previouslyArchived = { ...thread("team_old", "archived"), title: "上月配送预算" };
      let archived = false;
      const archiveThreadForTenant = vi.fn(async () => {
        archived = true;
        return { ...active, status: "archived" as const };
      });
      const apiClient = apiFixture({
        listTeams: async () => [team],
        createTeam: vi.fn(async () => team),
        listTeamMembers: vi.fn(async () => []),
        changeTeamMemberRole: vi.fn(),
        removeTeamMember: vi.fn(),
        dissolveTeam: vi.fn(),
        listThreadsForTenant: async (tenantId) =>
          tenantId === team.id
            ? [archived ? { ...active, status: "archived" as const } : active, previouslyArchived]
            : [],
        archiveThreadForTenant,
      });
      const first = mount(apiClient);
      await settle();
      await act(async () =>
        first.container.querySelector<HTMLButtonElement>(".team-sidebar-toggle")?.click(),
      );
      const list = () => first.container.querySelector('nav[aria-label="团队对话列表"]');
      expect(list()?.textContent).toContain(active.title);
      expect(list()?.textContent).not.toContain(previouslyArchived.title);
      const remove = () => list()?.querySelector<HTMLButtonElement>('[aria-label^="删除团队任务"]');
      if (role === "member") {
        expect(remove()).toBeNull();
        expect(archiveThreadForTenant).not.toHaveBeenCalled();
        return;
      }
      await act(async () => list()?.querySelector<HTMLButtonElement>(".thread")?.click());
      await settle();
      expect(first.container.querySelector(".conversation-header h1")?.textContent).toBe(
        active.title,
      );
      await act(async () => remove()?.click());
      expect(document.querySelector(".action-dialog")?.textContent).toContain(
        "删除后，所有团队成员都将看不到这项任务。",
      );
      expect(archiveThreadForTenant).not.toHaveBeenCalled();
      await act(async () =>
        document.querySelector<HTMLButtonElement>('.action-dialog button[type="submit"]')?.click(),
      );
      await settle();
      expect(archiveThreadForTenant).toHaveBeenCalledExactlyOnceWith(active.id, team.id);
      expect(list()?.textContent).not.toContain(active.title);
      expect(first.container.querySelector(".conversation-header")).toBeNull();
      expect(first.container.querySelector("h1")?.textContent).toBe("准备好协作了吗？");

      act(() => first.root.render(null));
      const refreshed = mount(apiClient);
      await settle();
      const refreshedList = refreshed.container.querySelector('nav[aria-label="团队对话列表"]');
      expect(refreshedList?.textContent).toContain("还没有团队对话");
    },
  );

  it("移动会话导航展开时隐藏打开按钮并保留关闭入口", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({
        matches: true,
        media: "(max-width: 820px)",
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    const { container } = mount(apiFixture());
    await settle();

    const open = container.querySelector<HTMLButtonElement>('button[aria-label="打开会话导航"]');
    expect(open).not.toBeNull();
    await act(async () => open?.click());

    expect(open?.hidden).toBe(true);
    const close = container.querySelector<HTMLButtonElement>('button[aria-label="关闭会话导航"]');
    expect(close).not.toBeNull();
    await act(async () => close?.click());

    expect(open?.hidden).toBe(false);
    expect(document.activeElement).toBe(open);
  });

  it("重复点击团队新增对话不会清空已加载的团队任务", async () => {
    const teamSummary: TeamSummary = {
      id: "tenant_product",
      displayName: "产品团队",
      role: "owner",
      joinedAt: "2026-08-09T08:00:00.000Z",
    };
    const teamThread = thread("team_task");
    const apiClient = apiFixture({
      listThreadsForTenant: vi.fn(async (teamId?: string) =>
        teamId === teamSummary.id ? [teamThread] : [],
      ),
      setTenantId: vi.fn(),
      listTeams: vi.fn(async () => [teamSummary]),
      createTeam: vi.fn(async () => teamSummary),
      listTeamMembers: vi.fn(async () => []),
      changeTeamMemberRole: vi.fn(async () => {
        throw new Error("本测试不修改角色");
      }),
      removeTeamMember: vi.fn(async () => undefined),
      dissolveTeam: vi.fn(async () => undefined),
    });
    const { container } = mount(apiClient);
    await settle();

    const teamToggle = container.querySelector<HTMLButtonElement>(".team-sidebar-toggle");
    await act(async () => teamToggle?.click());
    const teamNavigation = container.querySelector<HTMLElement>('nav[aria-label="团队对话列表"]');
    expect(teamNavigation?.textContent).toContain("会话 team_task");

    const create = container.querySelector<HTMLButtonElement>(
      `button[aria-label="在「${teamSummary.displayName}」新建对话"]`,
    );
    await act(async () => create?.click());
    await settle();
    await act(async () => create?.click());
    await settle();

    expect(
      container.querySelector<HTMLElement>('nav[aria-label="团队对话列表"]')?.textContent,
    ).toContain("会话 team_task");
  });

  it("打开账号菜单自动同步团队目录，清除已经退出或解散的活动 Tenant", async () => {
    const oldTeam = {
      id: "tenant_removed",
      displayName: "旧团队",
      role: "owner" as const,
      joinedAt: "2026-08-09T08:00:00.000Z",
    };
    const replacementTeam = {
      id: "tenant_replacement",
      displayName: "新团队",
      role: "member" as const,
      joinedAt: "2026-08-10T08:00:00.000Z",
    };
    let directory: readonly TeamSummary[] = [oldTeam];
    const setTenantId = vi.fn();
    const apiClient = apiFixture({
      listThreadsForTenant: vi.fn(async (teamId?: string) =>
        teamId === oldTeam.id ? [thread("old_team_task")] : [],
      ),
      setTenantId,
      listTeams: vi.fn(async () => directory),
      createTeam: vi.fn(async () => replacementTeam),
      listTeamMembers: vi.fn(async () => []),
      changeTeamMemberRole: vi.fn(async () => {
        throw new Error("本测试不修改角色");
      }),
      removeTeamMember: vi.fn(async () => undefined),
      dissolveTeam: vi.fn(async () => undefined),
    });
    const { container } = mount(apiClient);
    await settle();

    await act(async () =>
      container.querySelector<HTMLButtonElement>(".team-sidebar-toggle")?.click(),
    );
    await act(async () =>
      container
        .querySelector<HTMLElement>('nav[aria-label="团队对话列表"]')
        ?.querySelector<HTMLButtonElement>(".thread")
        ?.click(),
    );
    expect(setTenantId).toHaveBeenLastCalledWith(oldTeam.id);

    directory = [replacementTeam];
    await act(async () =>
      container.querySelector<HTMLButtonElement>(".account-menu-trigger")?.click(),
    );
    await settle();

    expect(setTenantId).toHaveBeenLastCalledWith(undefined);
    expect(container.querySelector(".team-sidebar-section")?.textContent).toContain("新团队");
    expect(container.querySelector(".account-menu-team-list")?.textContent).toContain("新团队");
  });

  it("重复文本只计算尚未落入 Thread 上下文的消息，拒绝项不占用序号", () => {
    expect(
      nextExpectedUserOccurrence(
        [{ role: "user", text: "继续" }],
        [
          {
            text: "继续",
            disposition: "queued",
            expectedUserOccurrence: 1,
          },
          {
            text: "继续",
            disposition: "rejected",
            expectedUserOccurrence: 2,
          },
        ],
        "继续",
      ),
    ).toBe(2);
    expect(
      nextExpectedUserOccurrence(
        [{ role: "user", text: "继续" }],
        [
          {
            text: "继续",
            disposition: "queued",
            expectedUserOccurrence: 2,
          },
        ],
        "继续",
      ),
    ).toBe(3);
  });

  it("从首条有效请求生成确定性、紧凑的会话标题", () => {
    expect(deriveThreadTitle("  # 调研\nOpenAI *最新* 模型，并给出建议  ")).toBe(
      "调研 OpenAI 最新 模型，并给…",
    );
    expect(deriveThreadTitle("甲".repeat(40))).toBe(`${"甲".repeat(18)}…`);
    expect(deriveThreadTitle(" \n ")).toBe("新任务");
    expect(compactThreadTitle("帮我起草一份投诉信，要求电信退款的，docx")).toBe(
      "帮我起草一份投诉信，要求电信退款…",
    );
  });

  it("waiting 不启动无限短轮询，但未读事件页仍会被排空", () => {
    expect(shouldContinueRunPolling(false, "waiting")).toBe(false);
    expect(shouldContinueRunPolling(true, "waiting")).toBe(true);
    expect(shouldContinueRunPolling(false, "running")).toBe(true);
    expect(shouldContinueRunPolling(true, "running", "resuming")).toBe(true);
  });

  it("当前 Attempt 中断时显示正在恢复，接手后继续跟踪同一任务", async () => {
    vi.useFakeTimers();
    const selectedThread = thread("thread_interrupted");
    const interruptedRun: Run = {
      ...run("run_interrupted", selectedThread.id),
      status: "running",
    };
    let latest = interruptedRun;
    let attemptId = "attempt_interrupted";
    const getRun = vi.fn(async () => latest);
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [selectedThread]),
      listLatestRuns: vi.fn(async () => [interruptedRun]),
      getRun,
      listEvents: vi.fn(async () => ({
        attemptId,
        hasMore: false,
        items: [
          {
            eventId: `${attemptId}-0`,
            sequence: 0,
            kind: "attempt_state_changed",
            type: "attempt_state_changed",
            payload: { status: attemptId === "attempt_interrupted" ? "abandoned" : "running" },
            occurredAt: interruptedRun.updatedAt,
          },
        ],
      })),
    });
    const { container } = mountAt(`/app/threads/${selectedThread.id}`, apiClient);
    await settle();

    expect(getRun).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("正在恢复");
    latest = { ...latest, status: "queued" };
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(container.textContent).toContain("正在恢复");
    latest = { ...latest, status: "running" };
    attemptId = "attempt_replacement";
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    await settle();
    expect(container.textContent).not.toContain("正在恢复");
    expect(container.querySelector(".run-progress-primary")?.textContent).toContain("正在处理");
    latest = { ...latest, status: "cancelled" };
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(container.textContent).toContain("已停止");
  });

  it("停留在终态任务页面时自动发现定时任务创建的新 Run", async () => {
    vi.useFakeTimers();
    const selectedThread = thread("thread_automation_refresh");
    const initialRun = run("run_initial", selectedThread.id);
    const scheduledRun = { ...run("run_scheduled", selectedThread.id), status: "running" as const };
    let latestRun = initialRun;
    const listLatestRuns = vi.fn(async () => [latestRun]);
    const getRun = vi.fn(async (_threadId: string, runId: string) =>
      runId === scheduledRun.id ? scheduledRun : initialRun,
    );
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [selectedThread]),
      listLatestRuns,
      getRun,
      listThreadContext: vi.fn(async () => []),
    });
    mountAt(`/app/threads/${selectedThread.id}`, apiClient);
    await settle();

    latestRun = scheduledRun;
    const discoveryRequests = listLatestRuns.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(14_999));
    expect(listLatestRuns).toHaveBeenCalledTimes(discoveryRequests);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    await settle();

    expect(listLatestRuns).toHaveBeenCalledTimes(discoveryRequests + 1);
    expect(getRun).toHaveBeenCalledWith(selectedThread.id, scheduledRun.id);
  });

  it("Run 终态后继续追踪 Sandbox 瞬时态，稳定或 UNKNOWN 后停止短轮询", () => {
    expect(shouldContinueRunPolling(false, "succeeded", "pausing")).toBe(true);
    expect(shouldContinueRunPolling(false, "succeeded", "resuming")).toBe(true);
    expect(shouldContinueRunPolling(false, "succeeded", "paused")).toBe(false);
    expect(shouldContinueRunPolling(false, "succeeded", "unknown")).toBe(false);
  });

  it("只在用户仍停留于底部附近时自动跟随最新进展", () => {
    expect(shouldFollowLatest(1_000, 500, 400)).toBe(false);
    expect(shouldFollowLatest(1_000, 510, 400)).toBe(true);
    expect(shouldFollowLatest(1_000, 600, 400)).toBe(true);
  });

  it("首条请求自动创建会话并使用派生标题，用户无需预先填写标题", async () => {
    const createdThread = thread("thread_created");
    const createdRun = run("run_created", createdThread.id);
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => []),
      createThread: vi.fn(async () => createdThread),
      submitThreadInput: vi.fn(async () => queuedReceipt(createdRun)),
      getRun: vi.fn(async () => createdRun),
    });
    const { container } = mount(apiClient);
    await settle();
    const textarea = container.querySelector("textarea");
    const form = container.querySelector("form");
    if (textarea === null || form === null) throw new Error("未渲染任务输入区");
    act(() => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      valueSetter?.call(textarea, "  生成一份周报  ");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();

    expect(apiClient.createThread).toHaveBeenCalledWith("生成一份周报");
    expect(apiClient.createThread).toHaveBeenCalledTimes(1);
    expect(apiClient.submitThreadInput).toHaveBeenCalledWith(
      createdThread.id,
      "生成一份周报",
      undefined,
      [],
      [],
      expect.any(String),
    );
    expect(container.querySelector("h1")?.textContent).toBe(createdThread.title);
  });

  it("新建会话首条 /browser 输入返回不可重试 422 时归档空会话、还原草稿并展示清晰提示", async () => {
    const orphanThread = thread("thread_orphan_browser");
    const archiveThread = vi.fn(async () => ({
      ...orphanThread,
      archivedAt: "2026-12-08T00:00:00.000Z",
    }));
    const errorMessage =
      "当前 Agent 未启用沙箱浏览器能力，无法使用 /browser；请联系管理员在后台开启后再试。";
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => []),
      createThread: vi.fn(async () => orphanThread),
      archiveThread,
      submitThreadInput: vi.fn(async () => {
        throw new ApiError(errorMessage, 422, false, "INVALID_STATE");
      }),
    });
    const { container } = mount(apiClient);
    await settle();
    const textarea = container.querySelector("textarea");
    const form = container.querySelector("form");
    if (textarea === null || form === null) throw new Error("未渲染任务输入区");
    const draftText = "/browser 打开 https://example.com";
    act(() => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      valueSetter?.call(textarea, draftText);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();

    expect(apiClient.createThread).toHaveBeenCalledTimes(1);
    expect(archiveThread).toHaveBeenCalledWith(orphanThread.id);
    expect(container.querySelectorAll(".thread")).toHaveLength(0);
    expect(container.querySelector("textarea")?.value).toBe(draftText);
    expect(container.textContent).toContain(errorMessage);
  });

  it("通过公开接口读取绑定配置，不暴露 Agent 身份与旧副文，仅点击推荐问题填入并创建对话", async () => {
    const createdThread = thread("thread_legal");
    const createdRun = run("run_legal", createdThread.id);
    const listAvailableAgents = vi.fn(async () => []);
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => []),
      getPublicUserApp: vi.fn(async () => ({
        status: "enabled" as const,
        agent: {
          id: "agent_legal",
          displayName: "法务合规顾问",
          description: "审阅采购、SaaS 与保密协议条款，输出风险评级与修订建议。",
          welcomeMessage: "发来合同文本或合规问题，我来按公司最新口径标出风险条款。",
          suggestedQuestions: ["核查这份补充协议里的违约责任上限"],
        },
      })),
      listAvailableAgents,
      createThread: vi.fn(async () => createdThread),
      submitThreadInput: vi.fn(async () => queuedReceipt(createdRun)),
      getRun: vi.fn(async () => createdRun),
    });
    const { container } = mount(apiClient);
    await waitForAssertion(() => {
      expect(container.querySelector(".empty.primary h1")?.textContent).toBe("准备好协作了吗？");
      expect(container.querySelector(".suggested-question")).not.toBeNull();
    });
    await settle();
    expect(container.querySelector('select[aria-label="选择 Agent"]')).toBeNull();
    expect(listAvailableAgents).not.toHaveBeenCalled();
    expect(container.querySelector(".empty.primary > p")).toBeNull();
    expect(container.textContent).not.toContain("描述任务后会自动创建会话");
    expect(container.textContent).not.toContain("法务合规顾问");
    expect(container.textContent).not.toContain("审阅采购、SaaS 与保密协议条款");
    expect(container.textContent).not.toContain("发来合同文本或合规问题");
    const suggestion = container.querySelector(".suggested-question");
    if (!(suggestion instanceof HTMLButtonElement)) throw new Error("建议问题未显示");
    act(() => suggestion.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const form = container.querySelector("form");
    if (form === null) throw new Error("任务输入区未显示");
    act(() => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await settle();
    expect(apiClient.createThread).toHaveBeenCalledWith("核查这份补充协议里的违约责任上限");
  });

  it("附件上传期间发送按钮显示忙碌且不重复提交，失败时保留输入和附件并说明原因", async () => {
    const active = thread("thread_upload");
    const file = new File(["data"], "large.bin");
    const pending = deferred<never>();
    const uploadResource = vi.fn(() => pending.promise);
    const submitThreadInput = vi.fn();
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [active]),
      listLatestRuns: vi.fn(async () => []),
      uploadResource,
      submitThreadInput,
    });
    const { container } = mountAt(`/app/threads/${active.id}`, apiClient);
    await settle();

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
    if (fileInput === null || textarea === null) throw new Error("未渲染附件输入区");
    Object.defineProperty(fileInput, "files", { configurable: true, value: [file] });
    act(() => fileInput.dispatchEvent(new Event("change", { bubbles: true })));
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "归纳材料");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const form = textarea.closest("form");
    if (form === null) throw new Error("未渲染输入表单");
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    const button = container.querySelector<HTMLButtonElement>(".send-button");
    expect(button?.getAttribute("aria-busy")).toBe("true");
    expect(button?.disabled).toBe(true);
    expect(container.querySelector(".composer-uploading")?.textContent).toBe("正在上传附件…");
    expect(uploadResource).toHaveBeenCalledOnce();

    await act(async () => pending.reject(new ApiError("上传连接中断", 0, true)));
    await settle();
    expect(container.querySelector(".composer-uploading")).toBeNull();
    expect(container.querySelector(".composer-rejected")?.textContent).toContain("消息未发送");
    expect(container.querySelector(".composer-rejected")?.textContent).toContain("上传连接中断");
    expect(textarea.value).toBe("归纳材料");
    expect(container.querySelector(".composer-files")?.textContent).toContain("large.bin");
    expect(button?.getAttribute("aria-busy")).toBe("false");
    expect(button?.disabled).toBe(false);
    expect(submitThreadInput).not.toHaveBeenCalled();
  });

  it("上传图片发送后保留在用户消息中并加载 inline 预览", async () => {
    const active = thread("thread_image_upload");
    const image = new File([new Uint8Array([1, 2, 3])], "向日葵.png", { type: "image/png" });
    const uploaded = {
      resourceId: "resource_sunflower",
      versionId: "version_sunflower",
      name: image.name,
      path: "/resources/resource_sunflower/version_sunflower/向日葵.png",
      mediaType: image.type,
      sizeBytes: image.size,
    };
    const submitThreadInput = vi.fn(async () => ({
      receiptId: "input_image",
      inputSequence: 1,
      requestedMode: "auto" as const,
      disposition: "queued" as const,
      createdAt: "2026-08-25T01:00:00.000Z",
      updatedAt: "2026-08-25T01:00:00.000Z",
    }));
    const previewHistoryFile = vi.fn(async () => "https://example.test/sunflower-preview");
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [active]),
      listLatestRuns: vi.fn(async () => []),
      uploadResource: vi.fn(async () => uploaded),
      submitThreadInput,
      previewHistoryFile,
    });
    const { container } = mountAt(`/app/threads/${active.id}`, apiClient);
    await settle();

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
    const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
    if (fileInput === null || textarea === null) throw new Error("未渲染附件输入区");
    Object.defineProperty(fileInput, "files", { configurable: true, value: [image] });
    act(() => fileInput.dispatchEvent(new Event("change", { bubbles: true })));
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "这是啥东西");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () =>
      textarea
        .closest("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await settle();

    expect(apiClient.uploadResource).toHaveBeenCalledWith(image, expect.any(String));
    expect(submitThreadInput).toHaveBeenCalledWith(
      active.id,
      "这是啥东西",
      undefined,
      [uploaded],
      [],
      expect.any(String),
    );
    expect(previewHistoryFile).toHaveBeenCalledWith(uploaded);
    expect(container.querySelector<HTMLImageElement>(".user-request-attachment img")?.src).toBe(
      "https://example.test/sunflower-preview",
    );
    expect(container.querySelector(".composer-file")).toBeNull();

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "继续输入下一条消息");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();

    expect(previewHistoryFile).toHaveBeenCalledTimes(1);
    expect(container.querySelector<HTMLImageElement>(".user-request-attachment img")?.src).toBe(
      "https://example.test/sunflower-preview",
    );
  });

  it("通过 @ 选择历史文件后使用统一结构化附件提交，且不重新上传", async () => {
    vi.useFakeTimers();
    const active = thread("thread_history_target");
    const historyFile: HistoryFile = {
      threadId: "thread_history_source",
      taskName: "采购合同审查",
      resourceId: "resource_contract",
      versionId: "version_contract",
      name: "采购合同.docx",
      entryName: "采购合同.docx",
      path: "/resources/resource_contract/version_contract/采购合同.docx",
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      sizeBytes: 2048,
      attachedAt: "2026-08-07T08:00:00.000Z",
    };
    const submitThreadInput = vi.fn(async () => ({
      receiptId: "input_history",
      inputSequence: 1,
      requestedMode: "auto" as const,
      disposition: "queued" as const,
      createdAt: "2026-08-07T08:01:00.000Z",
      updatedAt: "2026-08-07T08:01:00.000Z",
    }));
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [active]),
      listLatestRuns: vi.fn(async () => []),
      listHistoryFiles: vi.fn(async () => ({
        items: [
          {
            threadId: historyFile.threadId,
            name: historyFile.taskName,
            createdAt: "2026-08-07T07:00:00.000Z",
            lastFileAt: historyFile.attachedAt,
            fileCount: 1,
            files: [historyFile],
          },
        ],
        range: { activeAfter: "2026-02-07T00:00:00.000Z" },
        hasMore: false,
        hasOlder: false,
      })),
      submitThreadInput,
    });
    const { container } = mountAt(`/app/threads/${active.id}`, apiClient);
    await settle();

    const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
    if (textarea === null) throw new Error("未渲染任务输入区");
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "@采购");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(180);
      await Promise.resolve();
      await Promise.resolve();
    });
    const option = container.querySelector<HTMLButtonElement>('[role="option"]');
    expect(option?.textContent).toContain("采购合同.docx");
    act(() => option?.click());
    expect(container.querySelector(".composer-file.is-history")?.textContent).toBe("采购合同.docx");

    const form = textarea.closest("form");
    await act(async () =>
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await settle();
    expect(submitThreadInput).toHaveBeenCalledWith(
      active.id,
      "请处理本轮提供的文件。",
      undefined,
      [historyFile],
      [],
      expect.any(String),
    );
    expect(apiClient.uploadResource).not.toHaveBeenCalled();
    expect(container.querySelector(".composer-file.is-history")).toBeNull();
    expect(container.querySelector(".user-request-attachment-meta")?.textContent).toContain(
      "采购合同.docx",
    );
  });

  it("刷新后恢复最新 Run，并只读取工作台可见的事件与产物投影", async () => {
    const archived = thread("thread_archived", "archived");
    const active = thread("thread_active");
    const latest = run("run_latest", active.id);
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [archived, active]),
      listLatestRuns: vi.fn(async () => [latest]),
      getRun: vi.fn(async () => latest),
    });
    const { container } = mountAt(`/app/threads/${active.id}`, apiClient);

    await settle();

    expect(apiClient.listLatestRuns).toHaveBeenCalledWith(active.id, 1);
    expect(apiClient.getRun).toHaveBeenCalledWith(active.id, latest.id);
    expect(container.querySelector("h1")?.textContent).toBe(active.title);
    expect(container.querySelector(".conversation-header")?.getAttribute("data-run-id")).toBe(
      "run_latest",
    );
    expect(apiClient.listEvents).toHaveBeenCalledWith(active.id, latest.id, -1, 100);
    expect(apiClient.listArtifacts).toHaveBeenCalledWith(active.id, latest.id);
  });

  it("只在慢恢复时显示占位，迟到错误与加载不会污染其他 Thread", async () => {
    vi.useFakeTimers();
    const first = thread("thread_1");
    const second = thread("thread_2");
    const recoveries: Array<{
      readonly threadId: string;
      readonly request: Deferred<readonly Run[]>;
    }> = [];
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [first, second]),
      listLatestRuns: vi.fn((threadId: string) => {
        const request = deferred<readonly Run[]>();
        recoveries.push({ threadId, request });
        return request.promise;
      }),
    });
    const { container } = mountAt(`/app/threads/${first.id}`, apiClient);

    await settle();
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]?.threadId).toBe(first.id);

    const secondButton = [...container.querySelectorAll<HTMLButtonElement>(".thread")].find(
      (button) => button.textContent?.includes(second.title),
    );
    if (secondButton === undefined) throw new Error("未找到第二个会话按钮");
    act(() => secondButton.click());
    await settle();
    expect(recoveries).toHaveLength(2);
    expect(container.textContent).not.toContain("正在恢复最新运行");
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(container.textContent).toContain("正在恢复最新运行");

    await act(async () => recoveries[0]?.request.reject(new ApiError("旧恢复失败", 503, true)));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector("h1")?.textContent).toBe(second.title);

    await act(async () => recoveries[1]?.request.resolve([]));
    expect(container.querySelector(".conversation-header h1")?.textContent).toBe(second.title);
    expect(container.textContent).not.toContain("从一个明确的目标开始");
    expect(container.querySelector(".conversation-empty")).toBeNull();
    expect(container.textContent).not.toContain("正在恢复最新运行");

    const firstButton = [...container.querySelectorAll<HTMLButtonElement>(".thread")].find(
      (button) => button.textContent?.includes(first.title),
    );
    if (firstButton === undefined) throw new Error("未找到第一个会话按钮");
    act(() => firstButton.click());
    await settle();
    expect(recoveries).toHaveLength(3);
    expect(recoveries[2]?.threadId).toBe(first.id);
    await act(async () => recoveries[2]?.request.resolve([]));
    expect(container.querySelector("h1")?.textContent).toBe(first.title);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("切换会话同步移除旧文件气泡，迟到的运行查询不发起辅助请求", async () => {
    vi.useFakeTimers();
    const first = thread("thread_old_file");
    const second = thread("thread_clean");
    const live = { ...run("run_file", first.id), status: "running" as const };
    const late = deferred<Run>();
    const getRun = vi.fn().mockResolvedValueOnce(live).mockReturnValueOnce(late.promise);
    const listArtifacts = vi.fn(async () => []);
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [first, second]),
      listLatestRuns: vi.fn(async (threadId: string) => (threadId === first.id ? [live] : [])),
      getRun,
      listArtifacts,
      listEvents: vi.fn(async () => ({
        attemptId: "attempt",
        items: [
          {
            sequence: 0,
            eventId: "deliver",
            occurredAt: live.createdAt,
            kind: "agent_event",
            type: "tool.started",
            payload: {
              name: "write_file",
              callId: "file",
              presentation: { action: "write", title: "hello.md" },
            },
          },
        ],
      })),
    });
    const { container } = mountAt(`/app/threads/${first.id}`, apiClient);
    await settle();
    expect(container.textContent).toContain("正在编写内容");
    await act(async () => vi.advanceTimersByTimeAsync(1_200));
    expect(getRun).toHaveBeenCalledTimes(2);
    await act(async () =>
      [...container.querySelectorAll<HTMLButtonElement>(".thread")]
        .find((button) => button.textContent?.includes(second.title))
        ?.click(),
    );
    await act(async () => late.resolve(live));
    expect(container.querySelector("h1")?.textContent).toBe(second.title);
    expect(container.textContent).not.toContain("正在编写内容");
    expect(container.textContent).not.toContain("正在恢复最新运行");
    expect(listArtifacts).toHaveBeenCalledTimes(1);
  });

  it("过期时退出工作台并停止下一轮请求", async () => {
    vi.useFakeTimers();
    persistAccountSession(window.localStorage, {
      ...developmentSession,
      expiresAt: new Date(Date.now() + 2_000).toISOString(),
    });
    const selected = thread("thread_expiry");
    const live = { ...run("run_expiry", selected.id), status: "running" as const };
    const getRun = vi.fn(async () => live);
    const setAccessToken = vi.fn();
    const exchangeIdentitySession = vi.fn(async () => developmentSession);
    const { container } = mount(
      apiFixture({
        listThreads: vi.fn(async () => [selected]),
        listLatestRuns: vi.fn(async () => [live]),
        getRun,
        setAccessToken,
        exchangeIdentitySession,
      }),
    );
    await settle();
    expect(container.querySelector(".workspace")).not.toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(container.querySelector(".workspace")).toBeNull();
    expect(readAccountSession(window.localStorage)).toBeUndefined();
    expect(setAccessToken).toHaveBeenLastCalledWith(undefined);
    const requests = getRun.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(getRun).toHaveBeenCalledTimes(requests);
    expect(exchangeIdentitySession).not.toHaveBeenCalled();
  });

  it("收到工作台会话的 401 后返回登录，并停止自动探测", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 401 }));
    const runtime = new RuntimeApi(fetcher);
    const { container } = mount(
      apiFixture({
        listThreads: runtime.listThreads.bind(runtime),
        setAccessToken: runtime.setAccessToken.bind(runtime),
        setSessionInvalidationHandler: runtime.setSessionInvalidationHandler.bind(runtime),
      }),
    );
    await waitForAssertion(() => expect(fetcher).toHaveBeenCalledTimes(1));
    await settle();
    expect(container.querySelector(".workspace")).toBeNull();
    expect(readAccountSession(window.localStorage)).toBeUndefined();
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("删除的会话停止后台发现，保留已渲染的对话", async () => {
    vi.useFakeTimers();
    const selected = thread("thread_deleted");
    const listLatestRuns = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockRejectedValue(new ApiError("任务不存在", 404, false));
    const { container } = mountAt(
      `/app/threads/${selected.id}`,
      apiFixture({ listThreads: vi.fn(async () => [selected]), listLatestRuns }),
    );
    await settle();
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(listLatestRuns).toHaveBeenCalledTimes(2);
    expect(container.querySelector("h1")?.textContent).toBe(selected.title);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("对话历史读取不隐藏非资源缺失的 404", async () => {
    const selected = thread("thread_context_route_error");
    const { container } = mountAt(
      `/app/threads/${selected.id}`,
      apiFixture({
        listThreads: async () => [selected],
        listThreadContext: async () => {
          throw new ApiError("读取路由不可用", 404, false, "NOT_FOUND");
        },
      }),
    );
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("读取路由不可用");
  });

  it("轮询真实的 500 退避并显示错误，恢复后清除错误", async () => {
    vi.useFakeTimers();
    const selected = thread("thread_poll_retry");
    const live = { ...run("run_retry", selected.id), status: "running" as const };
    const getRun = vi
      .fn()
      .mockRejectedValueOnce(new ApiError("运行读取失败", 500, true))
      .mockResolvedValue(live);
    const { container } = mountAt(
      `/app/threads/${selected.id}`,
      apiFixture({
        listThreads: vi.fn(async () => [selected]),
        listLatestRuns: vi.fn(async () => [live]),
        getRun,
      }),
    );
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("运行读取失败");
    await act(async () => vi.advanceTimersByTimeAsync(2_399));
    expect(getRun).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(getRun).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("回执读取保留 API 实例，不重叠请求，404 后停止轮询", async () => {
    vi.useFakeTimers();
    const selected = thread("thread_receipt_pending");
    const receipt: ThreadInputReceipt = {
      receiptId: "receipt_pending",
      inputSequence: 1,
      requestedMode: "steer",
      disposition: "pending_steer",
      createdAt: selected.createdAt,
      updatedAt: selected.updatedAt,
    };
    const pending = deferred<ThreadInputReceipt>();
    const getThreadInputReceipt = vi.fn(function (this: AppApi) {
      expect(this).toBe(apiClient);
      return pending.promise;
    });
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [selected]),
      submitThreadInput: vi.fn(async () => receipt),
      getThreadInputReceipt,
    });
    const { container } = mountAt(`/app/threads/${selected.id}`, apiClient);
    await settle();
    const textarea = container.querySelector<HTMLTextAreaElement>(".composer textarea");
    if (textarea === null) throw new Error("未找到输入框");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        textarea,
        "补充要求",
      );
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      textarea
        .closest("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await act(async () => vi.advanceTimersByTimeAsync(6_000));
    expect(getThreadInputReceipt).toHaveBeenCalledExactlyOnceWith(selected.id, receipt.receiptId);
    await act(async () => pending.reject(new ApiError("回执不存在", 404, false)));
    await act(async () => vi.advanceTimersByTimeAsync(12_000));
    expect(getThreadInputReceipt).toHaveBeenCalledTimes(1);
  });

  it("执行中只有一个发送入口，回执从等待当前步骤更新为等待下一轮", async () => {
    vi.useFakeTimers();
    const selected = { ...thread("thread_intervention"), title: "整理渠道经营周报" };
    const live = { ...run("run_intervention", selected.id), status: "running" as const };
    const receipt: ThreadInputReceipt = {
      receiptId: "receipt_intervention",
      inputSequence: 3,
      requestedMode: "auto",
      disposition: "pending_steer",
      targetRunId: live.id,
      createdAt: selected.createdAt,
      updatedAt: selected.updatedAt,
    };
    const submitThreadInput = vi.fn(async () => receipt);
    const { container } = mountAt(
      `/app/threads/${selected.id}`,
      apiFixture({
        listThreads: async () => [selected],
        listLatestRuns: async () => [live],
        getRun: async () => live,
        submitThreadInput,
        getThreadInputReceipt: async () => ({
          ...receipt,
          disposition: "queued",
          queueSequence: 3,
        }),
      }),
    );
    await settle();
    const composer = container.querySelector(".composer");
    const textarea = composer?.querySelector("textarea");
    const inputText = "补充本周毛利率环比表。";
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        textarea,
        inputText,
      );
      textarea?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const footer = composer?.querySelector(".composer-footer");
    expect(footer?.querySelectorAll("button")).toHaveLength(1);
    await act(async () =>
      footer?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click(),
    );
    expect(submitThreadInput).toHaveBeenCalledExactlyOnceWith(
      selected.id,
      inputText,
      live.id,
      [],
      [],
      expect.any(String),
    );
    expect(container.textContent).toContain("当前步骤完成后处理");
    await act(async () => vi.advanceTimersByTimeAsync(1_200));
    expect(container.textContent).toContain("当前任务结束后处理");
    expect(container.textContent).not.toContain("第 2 位");
    expect(container.textContent).toContain(inputText);
  });

  it("同 Thread 新建 Run 后使在途恢复失效，迟到空结果不能覆盖新 Run", async () => {
    const selectedThread = thread("thread_1");
    const newRun = run("run_new", selectedThread.id);
    const pendingRecovery = deferred<readonly Run[]>();
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [selectedThread]),
      listLatestRuns: vi.fn(() => pendingRecovery.promise),
      submitThreadInput: vi.fn(async () => queuedReceipt(newRun)),
      getRun: vi.fn(async () => newRun),
    });
    const { container } = mountAt(`/app/threads/${selectedThread.id}`, apiClient);
    await settle();
    expect(apiClient.listLatestRuns).toHaveBeenCalledWith(selectedThread.id, 1);

    const textarea = container.querySelector("textarea");
    const form = container.querySelector("form");
    if (textarea === null || form === null) throw new Error("未渲染会话输入区");
    act(() => {
      const valueSetter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      valueSetter?.call(textarea, "启动新的分析");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await settle();
    expect(apiClient.submitThreadInput).toHaveBeenCalledWith(
      selectedThread.id,
      "启动新的分析",
      undefined,
      [],
      [],
      expect.any(String),
    );
    expect(container.querySelector(".conversation-header")?.getAttribute("data-run-id")).toBe(
      "run_new",
    );

    await act(async () => pendingRecovery.resolve([]));
    await settle();
    expect(container.querySelector(".conversation-header")?.getAttribute("data-run-id")).toBe(
      "run_new",
    );
    expect(apiClient.getRun).toHaveBeenCalledWith(selectedThread.id, newRun.id);
  });

  it("恶意 HTML 文本只渲染为 pre 的文本节点，且不打开或导航弹窗", async () => {
    const selectedThread = thread("thread_text");
    const latest = run("run_text", selectedThread.id);
    const payload = "<script>window.pwned=true</script>";
    const open = vi.spyOn(window, "open");
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [selectedThread]),
      listLatestRuns: vi.fn(async () => [latest]),
      getRun: vi.fn(async () => latest),
      listArtifacts: vi.fn(async () => [textArtifact()]),
      previewArtifact: vi.fn(async () => ({ kind: "text" as const, text: payload })),
    });
    const { container } = mountAt(`/app/threads/${selectedThread.id}`, apiClient);
    await settle();
    const preview = container.querySelector<HTMLButtonElement>("[aria-label='预览 report.txt']");
    if (preview === null) throw new Error("未渲染纯文本预览按钮");
    await act(async () => preview.click());

    const rendered = container.querySelector(".artifact-text-preview pre");
    expect(rendered?.textContent).toBe(payload);
    expect(rendered?.querySelector("script")).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it("打开根路径 / 或 /app 时即使已有历史会话也显示空白新会话，提交输入后才创建并跳转", async () => {
    const existing = thread("thread_existing_history");
    const created = thread("thread_new_from_root");
    const createdRun = run("run_new_from_root", created.id);
    const listLatestRuns = vi.fn(async () => []);
    const createThread = vi.fn(async () => created);
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [existing]),
      listLatestRuns,
      createThread,
      submitThreadInput: vi.fn(async () => queuedReceipt(createdRun)),
      getRun: vi.fn(async () => createdRun),
      getPublicUserApp: vi.fn(async () => ({
        status: "enabled" as const,
        agent: {
          id: "agent_default",
          displayName: "Hoox 默认 Agent",
          description: "",
          suggestedQuestions: ["整理本周渠道经营指标"],
        },
      })),
    });
    const { container } = mountAt("/", apiClient);
    await settle();

    // 根路径保持空白新会话，不自动选中已有会话，也不预拉历史 Run
    expect(container.querySelector(".empty.primary h1")?.textContent).toBe("准备好协作了吗？");
    expect(container.querySelector(".thread.selected")).toBeNull();
    expect(container.querySelector(".suggested-question")?.textContent).toBe(
      "整理本周渠道经营指标",
    );
    expect(listLatestRuns).not.toHaveBeenCalled();
    expect(createThread).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/");

    // 点击推荐问题填入输入框并提交后才创建会话并推送 /threads/:id
    act(() => container.querySelector<HTMLButtonElement>(".suggested-question")?.click());
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await settle();

    expect(createThread).toHaveBeenCalledExactlyOnceWith("整理本周渠道经营指标");
    expect(window.location.pathname).toBe(`/app/threads/${created.id}`);
    expect(container.querySelector("h1")?.textContent).toBe(created.title);

    // 浏览器后退回到根路径时恢复空白新会话
    await act(async () => {
      window.history.replaceState(null, "", "/app");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await settle();
    expect(container.querySelector(".empty.primary h1")?.textContent).toBe("准备好协作了吗？");
    expect(container.querySelector(".thread.selected")).toBeNull();
  });

  it("根路径挂载（/）时保持空白新会话，发送后推送 /threads/:id，后退回到 /", async () => {
    const meta = document.createElement("meta");
    meta.name = "hoox-root-mount";
    meta.content = "1";
    document.head.append(meta);
    try {
      const existing = thread("thread_root_existing");
      const created = thread("thread_root_created");
      const createdRun = run("run_root_created", created.id);
      const apiClient = apiFixture({
        listThreads: vi.fn(async () => [existing]),
        createThread: vi.fn(async () => created),
        submitThreadInput: vi.fn(async () => queuedReceipt(createdRun)),
        getRun: vi.fn(async () => createdRun),
      });
      const { container } = mountAt("/", apiClient);
      await settle();

      expect(container.querySelector(".empty.primary h1")?.textContent).toBe("准备好协作了吗？");
      expect(container.querySelector(".thread.selected")).toBeNull();

      const textarea = container.querySelector<HTMLTextAreaElement>("textarea");
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
          textarea,
          "排查今天转化率下降原因",
        );
        textarea?.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () =>
        container
          .querySelector("form")
          ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
      );
      await settle();

      expect(window.location.pathname).toBe(`/threads/${created.id}`);
      expect(container.querySelector("h1")?.textContent).toBe(created.title);

      await act(async () => {
        window.history.replaceState(null, "", "/");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      await settle();
      expect(container.querySelector(".empty.primary h1")?.textContent).toBe("准备好协作了吗？");
      expect(container.querySelector(".thread.selected")).toBeNull();
    } finally {
      meta.remove();
    }
  });

  it("未登录访问 /app/threads/:id 登录后恢复该会话；未登录访问 /app 登录后停在空白新会话", async () => {
    const target = thread("thread_prelogin_target");
    const targetRun = run("run_prelogin_target", target.id);
    const loginAccount = vi.fn(async () => developmentSession);
    const makeApi = () =>
      apiFixture({
        loginAccount,
        registerAccount: vi.fn(async () => developmentSession),
        listThreads: vi.fn(async () => [target]),
        listLatestRuns: vi.fn(async () => [targetRun]),
        getRun: vi.fn(async () => targetRun),
      });

    // 1. 未登录访问指定会话 URL：登录后应直接恢复该会话
    window.localStorage.clear();
    const deepApi = makeApi();
    const deep = mountAt(`/app/threads/${target.id}`, deepApi);
    await settle();
    expect(window.location.pathname).toBe(`/app/threads/${target.id}`);
    const deepInputs = deep.container.querySelectorAll<HTMLInputElement>(
      ".account-access-form input",
    );
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      set?.call(deepInputs[0], "dev@local.hoox");
      deepInputs[0]?.dispatchEvent(new Event("input", { bubbles: true }));
      set?.call(deepInputs[1], "secret12");
      deepInputs[1]?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      deep.container.querySelector<HTMLFormElement>(".account-access-form")?.requestSubmit(),
    );
    await waitForAssertion(() => {
      expect(deep.container.querySelector("h1")?.textContent).toBe(target.title);
      expect(deepApi.listLatestRuns).toHaveBeenCalledWith(target.id, 1);
    });
    act(() => deep.root.unmount());

    // 2. 未登录访问工作台根路径：登录后应停在空白新会话，不自动跳到旧会话
    window.localStorage.clear();
    const rootApi = makeApi();
    const rootMount = mountAt("/app", rootApi);
    await settle();
    const rootInputs = rootMount.container.querySelectorAll<HTMLInputElement>(
      ".account-access-form input",
    );
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      set?.call(rootInputs[0], "dev@local.hoox");
      rootInputs[0]?.dispatchEvent(new Event("input", { bubbles: true }));
      set?.call(rootInputs[1], "secret12");
      rootInputs[1]?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      rootMount.container.querySelector<HTMLFormElement>(".account-access-form")?.requestSubmit(),
    );
    await waitForAssertion(() => {
      expect(rootMount.container.querySelector(".empty.primary h1")?.textContent).toBe(
        "准备好协作了吗？",
      );
    });
    await settle();
    expect(rootMount.container.querySelector(".thread.selected")).toBeNull();
    expect(rootApi.listLatestRuns).not.toHaveBeenCalled();
  });

  it("侧栏展示运行中标识（个人、折叠团队与手机端抽屉按钮），点入可接续并在完成后清除", async () => {
    vi.useFakeTimers();
    let personalRunning = true;
    let teamRunning = true;
    const runningPersonal = { ...thread("thread_running_personal"), title: "华东毛利深度核查" };
    const idlePersonal = { ...thread("thread_idle_personal"), title: "已完成周报" };
    const runningTeam = { ...thread("thread_running_team"), title: "团队合同审查" };
    const team: TeamSummary = {
      id: "team_running",
      displayName: "华东运营组",
      role: "member",
      joinedAt: "2026-10-12T08:00:00.000Z",
    };
    let liveRun: Run = { ...run("run_live_sidebar", runningPersonal.id), status: "running" };
    const apiClient = apiFixture({
      listTeams: vi.fn(async () => [team]),
      createTeam: vi.fn(async () => team),
      listTeamMembers: vi.fn(async () => []),
      changeTeamMemberRole: vi.fn(),
      removeTeamMember: vi.fn(),
      dissolveTeam: vi.fn(),
      listThreadsForTenant: vi.fn(async (teamId?: string) =>
        teamId === team.id
          ? [{ ...runningTeam, ...(teamRunning ? { hasActiveRun: true } : {}) }]
          : [
              { ...runningPersonal, ...(personalRunning ? { hasActiveRun: true } : {}) },
              idlePersonal,
            ],
      ),
      listLatestRuns: vi.fn(async (threadId: string) =>
        threadId === runningPersonal.id ? [liveRun] : [],
      ),
      getRun: vi.fn(async () => liveRun),
    });

    const { container } = mountAt("/app", apiClient);
    await settle();

    // 停留在根路径空白新会话时，侧栏能直接看出运行中的个人与团队会话，手机端菜单按钮带运行中提示点
    expect(container.querySelector(".empty.primary")).not.toBeNull();
    const personalRunningBtn = container.querySelector<HTMLButtonElement>(
      `nav[aria-label="个人任务列表"] button[aria-label="${runningPersonal.title}"]`,
    );
    const personalIdleBtn = container.querySelector<HTMLButtonElement>(
      `nav[aria-label="个人任务列表"] button[aria-label="${idlePersonal.title}"]`,
    );
    expect(
      personalRunningBtn?.querySelector('.thread-running-indicator[role="status"]'),
    ).not.toBeNull();
    expect(personalIdleBtn?.querySelector(".thread-running-indicator")).toBeNull();
    expect(
      container.querySelector(".team-sidebar-toggle .thread-running-indicator"),
    ).not.toBeNull();
    expect(container.querySelector(".mobile-nav-toggle.has-running")).not.toBeNull();

    // 后台团队任务完成后，15 秒低频刷新自动消除折叠团队的运行中标识
    teamRunning = false;
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    await settle();
    expect(container.querySelector(".team-sidebar-toggle .thread-running-indicator")).toBeNull();

    // 点击运行中的个人会话，进入 /app/threads/:id 接续查看
    await act(async () => personalRunningBtn?.click());
    await settle();
    expect(window.location.pathname).toBe(`/app/threads/${runningPersonal.id}`);
    expect(container.querySelector("h1")?.textContent).toBe(runningPersonal.title);
    expect(
      container.querySelector(
        `nav[aria-label="个人任务列表"] button[aria-label="${runningPersonal.title}"] .thread-running-indicator`,
      ),
    ).not.toBeNull();

    // 运行完成后立即清除侧栏与手机端按钮的运行中标识
    personalRunning = false;
    liveRun = { ...liveRun, status: "succeeded" };
    await act(async () => vi.advanceTimersByTimeAsync(1_200));
    await settle();
    expect(
      container.querySelector(
        `nav[aria-label="个人任务列表"] button[aria-label="${runningPersonal.title}"] .thread-running-indicator`,
      ),
    ).toBeNull();
    expect(container.querySelector(".mobile-nav-toggle.has-running")).toBeNull();
  });

  it("在根路径空白新会话打开定时任务弹窗时默认选中首个活跃会话", async () => {
    const existing = { ...thread("thread_for_schedule"), title: "每周渠道复盘" };
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [existing]),
      listScheduledTasks: vi.fn(async () => []),
      createScheduledTask: vi.fn(),
      updateScheduledTask: vi.fn(),
    });
    const { container } = mountAt("/app", apiClient);
    await settle();

    expect(container.querySelector(".thread.selected")).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>(".automation-entry")?.click());
    await settle();

    const threadSelect = container.querySelector<HTMLSelectElement>(
      ".automation-center-dialog select",
    );
    expect(threadSelect?.value).toBe(existing.id);
  });

  it("仅依据服务端 GET /v1/auth/me 返回的 canAccessAdmin 显示「进入管理后台」入口，拒绝客户端伪造", async () => {
    // 1. 即使本地会话被伪造 canAccessAdmin: true，只要服务端返回 false/缺失，就绝不展示后台入口
    localStorage.setItem(
      "hoox.auth-session.v2",
      JSON.stringify({
        ...developmentSession,
        profile: { ...developmentSession.profile, canAccessAdmin: true },
      }),
    );
    const regularApi = apiFixture({
      getCurrentAccount: vi.fn(async () => ({
        ...developmentSession.profile,
        canAccessAdmin: false,
      })),
    });
    const regular = mount(regularApi);
    await waitForAssertion(() => {
      expect(regularApi.getCurrentAccount).toHaveBeenCalled();
      expect(regular.container.querySelector(".workspace")).not.toBeNull();
    });
    await settle();
    expect(regular.container.querySelector('a[href="/admin/start"]')).toBeNull();

    // 2. 服务端接口失败时亦降级隐藏，不猜测管理员身份
    const failedApi = apiFixture({
      getCurrentAccount: vi.fn(async () => {
        throw new Error("network down");
      }),
    });
    const failed = mount(failedApi);
    await waitForAssertion(() => {
      expect(failedApi.getCurrentAccount).toHaveBeenCalled();
      expect(failed.container.querySelector(".workspace")).not.toBeNull();
    });
    await settle();
    act(() => failed.container.querySelector<HTMLButtonElement>(".account-menu-trigger")?.click());
    expect(failed.container.querySelector('a[href="/admin/start"]')).toBeNull();

    // 3. 服务端返回 canAccessAdmin: true 时，仅账号菜单展示 /admin/start 入口，侧栏底部不再有重复卡片
    const adminApi = apiFixture({
      getCurrentAccount: vi.fn(async () => ({
        ...developmentSession.profile,
        canAccessAdmin: true,
      })),
    });
    const admin = mount(adminApi);
    await settle();
    expect(admin.container.querySelector(".workbench-admin-bridge")).toBeNull();
    expect(admin.container.querySelectorAll('a[href="/admin/start"]')).toHaveLength(0);

    act(() => admin.container.querySelector<HTMLButtonElement>(".account-menu-trigger")?.click());
    const menuLink = admin.container.querySelector<HTMLAnchorElement>(
      '.account-menu-admin-link[href="/admin/start"]',
    );
    expect(menuLink).not.toBeNull();
    expect(admin.container.querySelectorAll('a[href="/admin/start"]')).toHaveLength(1);
  });

  it("已有消息或运行的会话恢复完成后不再渲染空状态，真·空会话按推荐问题配置展示或留空", async () => {
    const withMessages = { ...thread("thread_with_messages"), title: "Q3 华东渠道毛利复盘" };
    const emptyThread = { ...thread("thread_empty_only"), title: "2027 华北市场预算拆解" };
    const completedRun = { ...run("run_done", withMessages.id), status: "succeeded" as const };
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => [withMessages, emptyThread]),
      listLatestRuns: vi.fn(async (threadId: string) =>
        threadId === withMessages.id ? [completedRun] : [],
      ),
      getRun: vi.fn(async () => completedRun),
      listThreadContext: vi.fn(async (threadId: string) =>
        threadId === withMessages.id
          ? [
              {
                sequence: 1,
                role: "user" as const,
                runId: completedRun.id,
                text: "梳理华东渠道毛利变化",
                createdAt: completedRun.createdAt,
              },
              {
                sequence: 2,
                role: "assistant" as const,
                runId: completedRun.id,
                phase: "final_answer" as const,
                text: "华东区整体毛利率环比下降 2.4 个百分点。",
                createdAt: completedRun.updatedAt,
              },
            ]
          : [],
      ),
      getPublicUserApp: vi.fn(async () => ({
        status: "enabled" as const,
        agent: {
          id: "agent_default",
          displayName: "Hoox 默认 Agent",
          description: "Hoox 默认 Agent",
          suggestedQuestions: ["梳理本季度华东渠道的费用率与毛利变动"],
        },
      })),
    });
    const { container } = mountAt(`/app/threads/${withMessages.id}`, apiClient);
    await settle();

    // 已有消息和已完成运行的会话底部不应再渲染空状态
    expect(container.querySelector(".conversation-empty")).toBeNull();
    expect(container.querySelector(".thread-empty-clean")).toBeNull();
    expect(container.textContent).not.toContain("从一个明确的目标开始");
    expect(container.textContent).toContain("华东区整体毛利率环比下降 2.4 个百分点。");

    // 切换到无消息、无运行的真·空会话时，展示推荐问题且可填入输入框
    const emptyButton = [...container.querySelectorAll<HTMLButtonElement>(".thread")].find(
      (button) => button.textContent?.includes(emptyThread.title),
    );
    if (emptyButton === undefined) throw new Error("未找到空会话按钮");
    act(() => emptyButton.click());
    await settle();

    const suggestion = container.querySelector<HTMLButtonElement>(
      ".thread-empty-clean .suggested-question",
    );
    expect(suggestion?.textContent).toBe("梳理本季度华东渠道的费用率与毛利变动");
    act(() => suggestion?.click());
    expect(container.querySelector<HTMLTextAreaElement>(".composer textarea")?.value).toBe(
      "梳理本季度华东渠道的费用率与毛利变动",
    );
  });

  it("不再支持 /app?agent=<id> 预选，侧栏和对话顶栏不展示 Agent 名称", async () => {
    const previousUrl = window.location.pathname + window.location.search;
    window.history.replaceState({}, "", "/app?agent=agent_research");
    try {
      const existingThread = {
        ...thread("thread_existing"),
        title: "上一轮季度经营数据复盘记录",
        agentDefinitionId: "agent_legal",
      };
      const teamThread = {
        ...thread("thread_team_active"),
        title: "Q2 代理商返利结算",
        agentDefinitionId: "agent_legal",
      };
      const team: TeamSummary = {
        id: "tenant_ops",
        displayName: "华东运营分析组",
        role: "member",
        joinedAt: "2026-08-09T08:00:00.000Z",
      };
      const apiClient = apiFixture({
        listThreads: vi.fn(async () => [existingThread]),
        listThreadsForTenant: vi.fn(async (tenantId?: string) =>
          tenantId === team.id ? [teamThread] : [existingThread],
        ),
        listTeams: vi.fn(async () => [team]),
        createTeam: vi.fn(async () => team),
        listTeamMembers: vi.fn(async () => []),
        changeTeamMemberRole: vi.fn(),
        removeTeamMember: vi.fn(),
        dissolveTeam: vi.fn(),
        getPublicUserApp: vi.fn(async () => ({
          status: "enabled" as const,
          agent: {
            id: "agent_legal",
            displayName: "法务合规顾问",
            description: "审阅合同与合规条款",
            welcomeMessage: "请发送合同条款",
            suggestedQuestions: ["核查保密条款"],
          },
        })),
      });
      const { container } = mount(apiClient);
      await settle();

      // URL 带 ?agent= 不再触发预选，停留在空白新会话且不展示 Agent 选择器
      expect(container.querySelector(".thread.selected")).toBeNull();
      expect(container.querySelector('select[aria-label="选择 Agent"]')).toBeNull();

      // 点击已有个人会话后，侧栏个人会话、团队会话和对话顶栏均不展示 Agent 名称
      const personalThreadRow = container.querySelector<HTMLButtonElement>(
        '[aria-label="个人任务列表"] .thread',
      );
      expect(personalThreadRow?.querySelector(".thread-title")?.textContent).toContain(
        "上一轮季度经营数据复盘记录",
      );
      await act(async () => personalThreadRow?.click());
      await settle();
      expect(container.querySelector(".conversation-header")?.textContent).not.toContain(
        "法务合规顾问",
      );
      expect(container.textContent).not.toContain("法务合规顾问");

      await act(async () =>
        container.querySelector<HTMLButtonElement>(".team-sidebar-toggle")?.click(),
      );
      const teamThreadRow = container.querySelector(".team-task-list .thread");
      expect(teamThreadRow?.textContent).toBe(teamThread.title);
    } finally {
      window.history.replaceState({}, "", previousUrl || "/");
    }
  });

  it("用户端被关闭时渲染 404 提示页且不展示选择器", async () => {
    const apiClient = apiFixture({
      listThreads: vi.fn(async () => []),
      getPublicUserApp: vi.fn(async () => ({ status: "disabled" as const })),
    });
    const { container } = mount(apiClient);
    await settle();

    expect(container.querySelector('[aria-label="用户端未开启"]')?.textContent).toContain("404");
    expect(container.textContent).toContain("自带用户端已关闭");
  });

  it("拿不到用户端绑定信息时不调用 Agent 列表兜底，欢迎页保持干净居中", async () => {
    const firstAgent = {
      id: "agent_sales",
      displayName: "销售线索助手",
      description: "不应误展示的首项 Agent 简介",
      welcomeMessage: "不应误展示的首项欢迎语",
      suggestedQuestions: ["不应误展示的首项推荐问题"],
    };
    const listAvailableAgents = vi.fn(async () => [firstAgent]);

    const unavailableApi = apiFixture({
      listThreads: vi.fn(async () => []),
      getPublicUserApp: vi.fn().mockRejectedValue(new ApiError("依赖暂不可用", 503, true)),
      listAvailableAgents,
    });
    const unavailable = mount(unavailableApi);
    await waitForAssertion(() => {
      expect(unavailable.container.querySelector(".empty.primary h1")?.textContent).toBe(
        "准备好协作了吗？",
      );
      expect(unavailable.container.textContent).toContain("依赖暂不可用");
    });
    await settle();

    expect(listAvailableAgents).not.toHaveBeenCalled();
    expect(unavailable.container.querySelector(".empty.primary > p")).toBeNull();
    expect(unavailable.container.querySelector(".new-thread-agent-welcome")).toBeNull();
    expect(unavailable.container.querySelector('[aria-label="用户端未开启"]')).toBeNull();
    expect(unavailable.container.textContent).not.toContain(firstAgent.displayName);
    expect(unavailable.container.textContent).not.toContain(firstAgent.description);
    expect(unavailable.container.textContent).not.toContain("不应误展示的首项推荐问题");

    // 2. 旧客户端未提供 getPublicUserApp 时也不渲染 Agent 名称或推荐问题
    const existingThread = {
      ...thread("thread_legacy_agent"),
      title: "历史线索复盘",
      agentDefinitionId: firstAgent.id,
    };
    const legacyApi = apiFixture({
      listThreads: vi.fn(async () => [existingThread]),
      listAvailableAgents,
    });
    const legacy = mount(legacyApi);
    await settle();

    expect(listAvailableAgents).not.toHaveBeenCalled();
    expect(legacy.container.querySelector(".thread .thread-meta")).toBeNull();
    act(() => legacy.container.querySelector<HTMLButtonElement>(".new-thread-button")?.click());
    await settle();
    expect(legacy.container.querySelector(".empty.primary h1")?.textContent).toBe(
      "准备好协作了吗？",
    );
    expect(legacy.container.querySelector(".empty.primary > p")).toBeNull();
    expect(legacy.container.querySelector(".new-thread-agent-welcome")).toBeNull();
  });

  it("五个用户端功能开关关闭时隐藏对应入口，且功能路由 404 不被当作团队已启用", async () => {
    const team: TeamSummary = {
      id: "team_east",
      displayName: "华东渠道运营部",
      role: "owner",
      joinedAt: "2026-10-12T08:00:00.000Z",
    };
    const commonApis = {
      listTeams: vi.fn(async () => [team]),
      createTeam: vi.fn(async () => team),
      listTeamMembers: vi.fn(async () => []),
      changeTeamMemberRole: vi.fn(),
      removeTeamMember: vi.fn(),
      dissolveTeam: vi.fn(),
      getPersonalPersonalization: vi.fn(async () => ({
        content: "",
        applyToTeamTasks: true,
        version: 1,
      })),
      updatePersonalPersonalization: vi.fn(),
      listSkills: vi.fn(async () => ({ items: [] })),
      listInstalledSkills: vi.fn(async () => []),
      installSkill: vi.fn(),
      setSkillEnabled: vi.fn(),
      uninstallSkill: vi.fn(),
      listScheduledTasks: vi.fn(async () => []),
      createScheduledTask: vi.fn(),
      updateScheduledTask: vi.fn(),
      listHistoryFiles: vi.fn(async () => ({
        items: [],
        range: {},
        hasMore: false,
        hasOlder: false,
      })),
      downloadHistoryFile: vi.fn(async () => "https://example.invalid/file"),
    };

    const featuresApi = new RuntimeApi(
      vi.fn(async () =>
        Response.json({
          version: "v1",
          requestId: "request_feature_policy",
          data: {
            teams: false,
            personalization: false,
            cloudDrive: false,
            scheduledTasks: false,
            skillCenter: false,
          },
        }),
      ),
    );
    const allOff = mount(
      apiFixture({
        ...commonApis,
        getPublicUserAppFeatures: featuresApi.getPublicUserAppFeatures.bind(featuresApi),
      }),
      {
        ...DEFAULT_BRANDING,
        hiddenModules: [],
      },
    );
    await settle();

    const findButtonByAccessibleName = (
      rootNode: ParentNode,
      name: string,
    ): HTMLButtonElement | undefined =>
      Array.from(rootNode.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => (button.getAttribute("aria-label") ?? button.textContent ?? "").trim() === name,
      );

    expect(findButtonByAccessibleName(allOff.container, "个性化")).toBeUndefined();
    expect(findButtonByAccessibleName(allOff.container, "技能中心")).toBeUndefined();
    expect(findButtonByAccessibleName(allOff.container, "定时任务")).toBeUndefined();
    expect(findButtonByAccessibleName(allOff.container, "云盘")).toBeUndefined();
    expect(
      allOff.container.querySelector('section[aria-label="当前团队：华东渠道运营部"]'),
    ).toBeNull();
    const accountTrigger =
      allOff.container.querySelector<HTMLButtonElement>("button[aria-expanded]");
    expect(accountTrigger).not.toBeNull();
    act(() => accountTrigger?.click());
    expect(allOff.container.querySelector('section[aria-label="我的团队与邀请"]')).toBeNull();

    // 新路由返回 unavailable（例如 404）时不得把团队当作已启用
    const unavailable = mount(
      apiFixture({
        ...commonApis,
        getPublicUserAppFeatures: vi.fn(async () => ({ status: "unavailable" as const })),
      }),
    );
    await settle();
    expect(
      unavailable.container.querySelector('section[aria-label="当前团队：华东渠道运营部"]'),
    ).toBeNull();
    expect(findButtonByAccessibleName(unavailable.container, "个性化")).toBeDefined();
  });

  it("账号 A 通过 /join 进入团队后退出再登录账号 B，B 的首次请求不携带 A 的 X-Tenant-ID 且不残留暂存令牌", async () => {
    const token = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopB";
    window.history.replaceState(null, "", `/join#invite=${token}`);
    let currentTenantId: string | undefined;
    const tenantHeaderAtListThreads: (string | undefined)[] = [];
    const setTenantId = vi.fn((tenantId: string | undefined) => {
      currentTenantId = tenantId;
    });
    const sessionA = {
      accessToken: "token_account_a",
      expiresAt: "2099-01-01T00:00:00.000Z",
      profile: {
        id: "user_lin",
        displayName: "林知夏",
        email: "lin.zhixia@qinghe-ops.cn",
      },
    };
    const sessionB = {
      accessToken: "token_account_b",
      expiresAt: "2099-01-01T00:00:00.000Z",
      profile: {
        id: "user_shen",
        displayName: "沈青松",
        email: "shen.qingsong@qinghe-ops.cn",
      },
    };
    let activeUser = "user_lin";
    const teamA: TeamSummary = {
      id: "team_east",
      displayName: "华东渠道运营部",
      role: "member",
      joinedAt: "2026-12-03T08:00:00.000Z",
    };

    window.localStorage.clear();
    persistAccountSession(window.localStorage, sessionA);

    const previewTeamInvitation = vi.fn(async () => ({
      teamDisplayName: teamA.displayName,
      inviterDisplayName: "周明远",
      role: "member" as const,
      expiresAt: "2026-12-10T08:00:00.000Z",
      status: "can_accept" as const,
    }));
    const acceptTeamInvitation = vi.fn(async () => ({
      team: teamA,
      membership: {
        membershipId: "mem_lin",
        userId: "user_lin",
        role: "member" as const,
        joinedAt: "2026-12-03T08:00:00.000Z",
        displayName: "林知夏",
        email: "lin.zhixia@qinghe-ops.cn",
      },
    }));

    const apiClient = apiFixture({
      setAccessToken: vi.fn((nextToken: string | undefined) => {
        if (nextToken === sessionB.accessToken) activeUser = "user_shen";
      }),
      setTenantId,
      getPublicUserAppFeatures: vi.fn(async () => ({
        status: "ready" as const,
        features: {
          teams: true,
          personalization: true,
          cloudDrive: true,
          scheduledTasks: true,
          skillCenter: true,
        },
      })),
      previewTeamInvitation,
      acceptTeamInvitation,
      listTeams: vi.fn(async () => (activeUser === "user_lin" ? [teamA] : [])),
      createTeam: vi.fn(async () => teamA),
      listTeamMembers: vi.fn(async () => []),
      changeTeamMemberRole: vi.fn(),
      removeTeamMember: vi.fn(async () => undefined),
      dissolveTeam: vi.fn(async () => undefined),
      listThreads: vi.fn(async () => {
        tenantHeaderAtListThreads.push(currentTenantId);
        return [];
      }),
      getIdentityConfiguration: vi.fn(async () => ({
        emailPasswordEnabled: true,
        emailVerificationEnabled: false,
        registrationEnabled: true,
        phoneEnabled: false,
        providers: [],
      })),
      signInWithEmail: vi.fn(async () => sessionB),
      loginAccount: vi.fn(async () => sessionB),
      logoutAccount: vi.fn(async () => undefined),
    });

    const { container, root } = mount(apiClient);
    await settle();

    // 已登录访问 /join 时不写入 sessionStorage，且 App 重渲染不会重复预览。
    expect(window.sessionStorage.getItem("hoox.team-invite.token.v1")).toBeNull();
    expect(previewTeamInvitation).toHaveBeenCalledTimes(1);

    // 账号 A 确认加入团队
    const confirmJoinBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.trim() === "确认加入团队",
    );
    expect(confirmJoinBtn).toBeDefined();
    await act(async () => confirmJoinBtn?.click());
    await settle();
    expect(container.textContent).toContain("已加入「华东渠道运营部」");

    // 触发父组件重渲染，验证 memoized invitePageApi 不会重新请求预览覆盖已加入状态
    act(() => root.render(<App apiClient={apiClient} />));
    await settle();
    expect(previewTeamInvitation).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("已加入「华东渠道运营部」");

    const enterTeamBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("进入团队空间"),
    );
    expect(enterTeamBtn).toBeDefined();
    await act(async () => enterTeamBtn?.click());
    await settle();
    expect(container.textContent).toContain("当前将在「华东渠道运营部」中创建新会话");
    expect(window.location.pathname + window.location.search).toBe("/app?team=team_east");
    expect(setTenantId).toHaveBeenLastCalledWith("team_east");
    expect(tenantHeaderAtListThreads).toEqual(["team_east"]);

    // 账号 A 退出登录
    const accountTrigger = container.querySelector<HTMLButtonElement>(".account-menu-trigger");
    expect(accountTrigger).not.toBeNull();
    act(() => accountTrigger?.click());
    const signOutBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("退出登录"),
    );
    expect(signOutBtn).toBeDefined();
    await act(async () => signOutBtn?.click());
    await settle();

    expect(window.sessionStorage.getItem("hoox.team-invite.token.v1")).toBeNull();
    setTenantId.mockClear();
    tenantHeaderAtListThreads.length = 0;

    // 登录账号 B
    const emailInput = container.querySelector<HTMLInputElement>('input[type="email"]');
    const passwordInput = container.querySelector<HTMLInputElement>('input[type="password"]');
    expect(emailInput).not.toBeNull();
    expect(passwordInput).not.toBeNull();
    act(() => {
      if (emailInput) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          emailInput,
          sessionB.profile.email,
        );
        emailInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (passwordInput) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          passwordInput,
          "SecretPass123!",
        );
        passwordInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await act(async () => {
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();

    // 账号 B 的首个请求绝不能带账号 A 的 X-Tenant-ID
    expect(tenantHeaderAtListThreads.length).toBeGreaterThan(0);
    expect(tenantHeaderAtListThreads[0]).toBeUndefined();
    expect(setTenantId).not.toHaveBeenCalledWith("team_east");
  });

  it("侧栏团队区块默认折叠，折叠态可直接新建对话，展开/折叠偏好按用户与团队持久化", async () => {
    const teamEast: TeamSummary = {
      id: "team_east",
      displayName: "华东渠道运营部",
      role: "owner",
      joinedAt: "2026-10-12T08:00:00.000Z",
    };
    const teamSouth: TeamSummary = {
      id: "team_south",
      displayName: "华南零售拓展组",
      role: "member",
      joinedAt: "2026-11-01T08:00:00.000Z",
    };
    const setTenantId = vi.fn();
    const makeWorkspaceApi = () =>
      apiFixture({
        setTenantId,
        listTeams: vi.fn(async () => [teamEast, teamSouth]),
        listThreadsForTenant: vi.fn(async (teamId?: string) => {
          if (teamId === teamEast.id) return [thread("east_thread")];
          if (teamId === teamSouth.id) return [thread("south_thread_1"), thread("south_thread_2")];
          return [thread("personal_thread")];
        }),
        createTeam: vi.fn(async () => teamEast),
        listTeamMembers: vi.fn(async () => []),
        changeTeamMemberRole: vi.fn(async () => {
          throw new Error("本测试不修改角色");
        }),
        removeTeamMember: vi.fn(async () => undefined),
        dissolveTeam: vi.fn(async () => undefined),
        loginAccount: vi.fn(async () => developmentSession),
      });

    const first = mount(makeWorkspaceApi());
    await settle();

    // 默认折叠成一行小条：显示团队名、对话数与 + 按钮，不显示团队对话列表
    const toggle = () => first.container.querySelector<HTMLButtonElement>(".team-sidebar-toggle");
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(first.container.querySelector(".team-sidebar-name")?.textContent).toBe("华东渠道运营部");
    expect(first.container.querySelector(".team-sidebar-count")?.textContent).toBe("1");
    expect(first.container.querySelector('nav[aria-label="团队对话列表"]')).toBeNull();

    // 折叠态直接点击 + 按钮发起团队对话，无需先展开
    await act(async () => {
      first.container
        .querySelector<HTMLButtonElement>('button[aria-label="在「华东渠道运营部」新建对话"]')
        ?.click();
    });
    await settle();
    expect(setTenantId).toHaveBeenLastCalledWith(teamEast.id);
    expect(first.container.textContent).toContain("当前将在「华东渠道运营部」中创建新会话");
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");

    // 点击小条展开华东团队
    await act(async () => toggle()?.click());
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(first.container.querySelector('nav[aria-label="团队对话列表"]')?.textContent).toContain(
      "会话 east_thread",
    );

    // 切换到华南团队：尚未手动操作过，遵循默认折叠规则
    await act(async () => {
      first.container.querySelector<HTMLButtonElement>(".account-menu-trigger")?.click();
    });
    const southTeamBtn = Array.from(
      first.container.querySelectorAll<HTMLButtonElement>(".account-menu-team-list button"),
    ).find((btn) => btn.textContent?.includes("华南零售拓展组"));
    await act(async () => southTeamBtn?.click());
    await settle();
    expect(first.container.querySelector(".team-sidebar-name")?.textContent).toBe("华南零售拓展组");
    expect(first.container.querySelector(".team-sidebar-count")?.textContent).toBe("2");
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");

    // 切回华东团队：记住此前手动展开状态
    await act(async () => {
      first.container.querySelector<HTMLButtonElement>(".account-menu-trigger")?.click();
    });
    const eastTeamBtn = Array.from(
      first.container.querySelectorAll<HTMLButtonElement>(".account-menu-team-list button"),
    ).find((btn) => btn.textContent?.includes("华东渠道运营部"));
    await act(async () => eastTeamBtn?.click());
    await settle();
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");

    // 退出并重新登录同一账号（同时验证刷新与重新登录后的持久化）
    await act(async () => {
      first.container.querySelector<HTMLButtonElement>(".account-menu-trigger")?.click();
    });
    const signOutBtn = Array.from(
      first.container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((btn) => btn.textContent?.includes("退出登录"));
    await act(async () => signOutBtn?.click());
    await settle();
    act(() => first.root.unmount());

    persistAccountSession(window.localStorage, developmentSession);
    const second = mount(makeWorkspaceApi());
    await settle();
    expect(
      second.container
        .querySelector<HTMLButtonElement>(".team-sidebar-toggle")
        ?.getAttribute("aria-expanded"),
    ).toBe("true");

    // 手动折叠后刷新仍保持折叠
    await act(async () => {
      second.container.querySelector<HTMLButtonElement>(".team-sidebar-toggle")?.click();
    });
    expect(
      second.container
        .querySelector<HTMLButtonElement>(".team-sidebar-toggle")
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
    act(() => second.root.unmount());

    const third = mount(makeWorkspaceApi());
    await settle();
    expect(
      third.container
        .querySelector<HTMLButtonElement>(".team-sidebar-toggle")
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
    act(() => third.root.unmount());

    // 另一用户登录不受前一用户偏好影响
    persistAccountSession(window.localStorage, {
      accessToken: "dev-user-b",
      expiresAt: "2099-12-31T23:59:59.000Z",
      profile: {
        id: "dev-user-b",
        displayName: "另一成员",
        email: "dev-user-b@local.hoox",
      },
    });
    const fourth = mount(makeWorkspaceApi());
    await settle();
    expect(
      fourth.container
        .querySelector<HTMLButtonElement>(".team-sidebar-toggle")
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("当前打开该团队对话且无手动偏好时自动展开，手动折叠后持续保持折叠", async () => {
    const teamEast: TeamSummary = {
      id: "team_east",
      displayName: "华东渠道运营部",
      role: "owner",
      joinedAt: "2026-10-12T08:00:00.000Z",
    };
    const personalThread = thread("personal_origin");
    const forkedTeamThread = thread("team_forked");
    const apiClient = apiFixture({
      listTeams: vi.fn(async () => [teamEast]),
      listThreadsForTenant: vi.fn(async (teamId?: string) =>
        teamId === teamEast.id ? [forkedTeamThread] : [personalThread],
      ),
      forkThread: vi.fn(async () => forkedTeamThread),
      createTeam: vi.fn(async () => teamEast),
      listTeamMembers: vi.fn(async () => []),
      changeTeamMemberRole: vi.fn(async () => {
        throw new Error("本测试不修改角色");
      }),
      removeTeamMember: vi.fn(async () => undefined),
      dissolveTeam: vi.fn(async () => undefined),
    });

    const { container } = mountAt(`/app/threads/${personalThread.id}`, apiClient);
    await settle();

    const toggle = () => container.querySelector<HTMLButtonElement>(".team-sidebar-toggle");
    // 初始停留在个人任务，未手动操作过团队区块 -> 默认折叠
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");

    // 发布当前个人任务到团队，确认后立即进入该团队对话 -> 命中例外规则自动展开
    const publishBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("发布到团队"),
    );
    expect(publishBtn).toBeDefined();
    await act(async () => publishBtn?.click());
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.action-dialog button[type="submit"]')?.click(),
    );
    await settle();

    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(
      container.querySelector('nav[aria-label="团队对话列表"] .thread.selected')?.textContent,
    ).toContain("会话 team_forked");

    // 未手动操作时切回个人任务 -> 回到默认折叠态
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          'nav[aria-label="个人任务列表"] button[aria-label="会话 personal_origin"]',
        )
        ?.click();
    });
    await settle();
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");

    // 再次进入团队对话并手动折叠 -> 记住折叠状态，即便仍在团队对话中也不反弹展开
    const publishBtnAgain = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((btn) => btn.textContent?.includes("发布到团队"));
    expect(publishBtnAgain).toBeDefined();
    await act(async () => publishBtnAgain?.click());
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.action-dialog button[type="submit"]')?.click(),
    );
    await settle();
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");

    await act(async () => toggle()?.click());
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('nav[aria-label="团队对话列表"]')).toBeNull();
  });
});
