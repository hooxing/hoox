// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type HooxClient, HooxError, type RunStreamEvent } from "@hoox/sdk";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatWidget } from "../src/chat-widget.js";
import { mount as mountWidget } from "../src/index.js";
import { AssistantMarkdown } from "../src/markdown-view.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const hosts: HTMLElement[] = [];

function mount(element: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  hosts.push(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(element));
  return host;
}

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  for (const host of hosts.splice(0)) host.remove();
});

async function submitMessage(host: HTMLElement, value: string) {
  const textarea = host.querySelector("textarea");
  if (!textarea) throw new Error("缺少输入框");
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    valueSetter?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    host
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function runEvent(
  status: "running" | "waiting" | "succeeded" | "failed" | "cancelled",
  items: Extract<RunStreamEvent, { event: "run-events" }>["data"]["page"]["items"] = [],
): RunStreamEvent {
  return {
    event: "run-events",
    id: "attempt-0",
    data: {
      run: {
        id: "run_embed",
        threadId: "thread_embed",
        tenantId: "tenant_embed",
        status,
        createdAt: "",
        updatedAt: "",
      },
      page: { attemptId: "attempt", items },
    },
  };
}

describe("chat-ui Markdown", () => {
  it("拒绝原始 HTML、脚本、危险链接和远程图片", () => {
    const host = mount(
      <AssistantMarkdown
        text={
          '<img src=x onerror="alert(1)"><script>alert(1)</script> [x](javascript:alert(1)) ![p](https://tracker.invalid/p.png)'
        }
      />,
    );
    expect(host.querySelector("script, img")).toBeNull();
    expect(host.innerHTML).not.toContain("javascript:");
    expect(host.innerHTML).not.toContain("onerror");
    expect(host.textContent).toContain("图片：p");
  });

  it("裸 URL 自动识别不吞入中文/全角标点及后续文字，并保留合法中文路径与显式链接", () => {
    const sample = [
      "新闻：https://www.bjnews.com.cn/detail-1796294049168943.html、搜狐",
      "聚合：https://www.ndtv.com/topic/deepseek-ai（这个只是聚合页）",
      "多链接：https://a.example.com、https://b.example.com。",
      "简写：www.example.com/docs，见说明",
      "中文路径：https://zh.wikipedia.org/wiki/人工智能（AI）",
      "括号平衡：https://en.wikipedia.org/wiki/Rust_(programming_language)（英文）",
      "显式链接：[新闻](https://example.com/a、b)",
      "显式同文：[https://example.com/c、d](https://example.com/c、d)",
      "尖括号：<https://example.com/e、f>",
      "",
      "[ref]: https://ref.example.com",
    ].join("\n\n");

    const host = mount(
      <AssistantMarkdown text={sample.replace("\n\n[ref]: https://ref.example.com", "")} />,
    );
    const links = [...host.querySelectorAll<HTMLAnchorElement>("a")].map((a) => ({
      href: a.getAttribute("href"),
      text: a.textContent,
    }));
    expect(links).toEqual([
      {
        href: "https://www.bjnews.com.cn/detail-1796294049168943.html",
        text: "https://www.bjnews.com.cn/detail-1796294049168943.html",
      },
      {
        href: "https://www.ndtv.com/topic/deepseek-ai",
        text: "https://www.ndtv.com/topic/deepseek-ai",
      },
      { href: "https://a.example.com", text: "https://a.example.com" },
      { href: "https://b.example.com", text: "https://b.example.com" },
      { href: "http://www.example.com/docs", text: "www.example.com/docs" },
      {
        href: "https://zh.wikipedia.org/wiki/%E4%BA%BA%E5%B7%A5%E6%99%BA%E8%83%BD",
        text: "https://zh.wikipedia.org/wiki/人工智能",
      },
      {
        href: "https://en.wikipedia.org/wiki/Rust_(programming_language)",
        text: "https://en.wikipedia.org/wiki/Rust_(programming_language)",
      },
      { href: "https://example.com/a%E3%80%81b", text: "新闻" },
      { href: "https://example.com/c%E3%80%81d", text: "https://example.com/c、d" },
      { href: "https://example.com/e%E3%80%81f", text: "https://example.com/e、f" },
    ]);
    expect(host.textContent).toContain("、搜狐");
    expect(host.textContent).toContain("（这个只是聚合页）");
    expect(host.textContent).toContain("，见说明");

    // 含全局引用定义时走 ReactMarkdown 回退路径，同样不吞入中文标点。
    const fallbackHost = mount(<AssistantMarkdown text={sample} />);
    const firstFallback = fallbackHost.querySelector<HTMLAnchorElement>("a");
    expect(firstFallback?.getAttribute("href")).toBe(
      "https://www.bjnews.com.cn/detail-1796294049168943.html",
    );
  });

  it("增量呈现流式回复并接受主题 token 覆盖", () => {
    const host = document.createElement("div");
    document.body.append(host);
    hosts.push(host);
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(<AssistantMarkdown text="你好" streaming />));
    act(() => root.render(<AssistantMarkdown text="你好，世界" streaming />));
    expect(host.textContent).toContain("你好，世界");
    act(() =>
      root.render(
        <ChatWidget
          client={{} as HooxClient}
          agentDefinitionId="agent_demo"
          locale="en"
          theme={{ accentColor: "tomato", borderRadius: "20px" }}
        />,
      ),
    );
    expect(host.querySelector("textarea")?.getAttribute("placeholder")).toBe("Type a message…");
    expect(
      (host.querySelector(".hoox-chat") as HTMLElement).style.getPropertyValue(
        "--hoox-chat-accent",
      ),
    ).toBe("tomato");
  });
});

it("发送纯附件并在请求失败后重试相同的上传与 Run 幂等键", async () => {
  const uploadResource = vi.fn<HooxClient["uploadResource"]>().mockResolvedValue({
    resourceId: "resource_embed",
    versionId: "version_embed",
    name: "周报.txt",
    path: "/resources/resource_embed/version_embed/周报.txt",
    sizeBytes: 8,
    mediaType: "text/plain",
  });
  const createRun = vi
    .fn<HooxClient["createRun"]>()
    .mockRejectedValueOnce(new Error("响应断开"))
    .mockResolvedValueOnce({
      id: "run_embed",
      threadId: "thread_embed",
      tenantId: "tenant_embed",
      status: "queued",
      createdAt: "",
      updatedAt: "",
    });
  const client = {
    uploadResource,
    createRun,
    async *streamRunEvents() {
      yield runEvent("succeeded");
    },
    listArtifacts: async () => ({ items: [] }),
  } as unknown as HooxClient;
  const host = mount(
    <ChatWidget client={client} agentDefinitionId="agent_demo" threadId="thread_embed" />,
  );
  const file = new File(["report"], "周报.txt", { type: "text/plain" });
  const input = host.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("缺少附件选择器");
  Object.defineProperty(input, "files", { value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await submitMessage(host, "");
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await submitMessage(host, "");
  expect(uploadResource).toHaveBeenCalledTimes(2);
  expect(uploadResource.mock.calls[0]?.[0]).toEqual({
    name: file.name,
    bytes: file,
    mediaType: file.type,
  });
  expect(uploadResource.mock.calls[0]?.[1].idempotencyKey).toBe(
    uploadResource.mock.calls[1]?.[1].idempotencyKey,
  );
  expect(createRun.mock.calls[0]?.[2].idempotencyKey).toBe(
    createRun.mock.calls[1]?.[2].idempotencyKey,
  );
  expect(createRun.mock.calls[1]?.[1]).toEqual({
    input: "",
    attachments: [{ resourceId: "resource_embed", versionId: "version_embed" }],
  });
  expect(host.querySelectorAll(".is-user")).toHaveLength(1);
  expect(host.querySelector(".is-user")?.textContent).toContain(file.name);
});

describe("ChatWidget 客户端工具", () => {
  it("转发工具调用给宿主处理器并显示流式回复", async () => {
    const toolHandler = vi.fn(async () => "账户已确认");
    const action = {
      threadId: "thread_embed",
      runId: "run_embed",
      callId: "call_embed",
      toolName: "account_lookup",
      arguments: { accountId: "42" },
      deadline: new Date(Date.now() + 60_000).toISOString(),
    };
    const event = (
      type: string,
      payload: Record<string, unknown>,
      status: "running" | "waiting" | "succeeded" = "running",
    ): RunStreamEvent => ({
      event: "run-events",
      id: "attempt_embed-0",
      data: {
        run: {
          id: "run_embed",
          threadId: "thread_embed",
          tenantId: "tenant_embed",
          status,
          createdAt: "",
          updatedAt: "",
        },
        page: {
          attemptId: "attempt_embed",
          items: [
            {
              eventId: `attempt_embed-${type}`,
              sequence: 0,
              type,
              kind: "agent_event",
              payload,
              occurredAt: "",
            },
          ],
        },
      },
    });
    let streamAttempt = 0;
    const client = {
      createThread: vi.fn(async () => ({ id: "thread_embed" })),
      createRun: vi.fn(async () => ({ id: "run_embed" })),
      streamRunEvents: vi.fn(async function* () {
        if (streamAttempt++ === 0) yield event("requires_action", action, "waiting");
        else yield event("message.delta", { delta: "已查询账户" }, "succeeded");
      }),
      submitToolResult: vi.fn(async () => ({ callId: "call_embed", accepted: true as const })),
      listArtifacts: vi.fn(async () => ({ items: [] })),
    } as unknown as HooxClient;
    const host = mount(
      <ChatWidget
        client={client}
        agentDefinitionId="agent_demo"
        tools={{ account_lookup: toolHandler }}
      />,
    );
    const textarea = host.querySelector("textarea");
    if (!textarea) throw new Error("缺少输入框");
    const valueSetter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    act(() => {
      valueSetter?.call(textarea, "查询账户");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    expect(toolHandler).toHaveBeenCalledWith(
      { accountId: "42" },
      expect.objectContaining({ callId: "call_embed" }),
    );
    expect(client.submitToolResult).toHaveBeenCalledWith(
      "thread_embed",
      "run_embed",
      {
        callId: "call_embed",
        outcome: "succeeded",
        result: "账户已确认",
      },
      expect.any(Object),
    );
    expect(host.textContent).toContain("已查询账户");
  });

  it("失败终态显示不含内部错误的状态提示", async () => {
    const client = {
      createThread: vi.fn(async () => ({ id: "thread_embed" })),
      createRun: vi.fn(async () => ({ id: "run_embed" })),
      streamRunEvents: vi.fn(async function* () {
        yield runEvent("failed");
      }),
      listArtifacts: vi.fn(async () => ({ items: [] })),
    } as unknown as HooxClient;
    const host = mount(<ChatWidget client={client} agentDefinitionId="agent_demo" />);
    await submitMessage(host, "触发失败");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("模型出错，请联系开发者");
    const root = roots.at(-1);
    act(() =>
      root?.render(<ChatWidget client={client} agentDefinitionId="agent_demo" locale="en" />),
    );
    expect(host.textContent).toContain("Model error. Please contact the developer.");
    expect(host.textContent).toContain("触发失败");
    expect(host.textContent).not.toContain("模型出错");
    expect(client.createRun).toHaveBeenCalledOnce();
  });

  it("同一订阅跟随 Attempt 接手，只保留已确认正文", async () => {
    let calls = 0;
    const client = {
      createThread: async () => ({ id: "thread_embed" }),
      createRun: async () => ({ id: "run_embed" }),
      listArtifacts: async () => ({ items: [] }),
      streamRunEvents: async function* () {
        calls += 1;
        for (const first of [true, false]) {
          const event = runEvent(
            first ? "running" : "succeeded",
            (first
              ? [
                  ["message.delta", "已确认结论"],
                  ["message.completed", ""],
                  ["tool.started", ""],
                  ["tool.completed", ""],
                  ["message.delta", "先前草稿"],
                ]
              : [["message.delta", "接手续写"]]
            ).map(([type, delta], sequence) => ({
              sequence,
              eventId: (first ? "old" : "fresh") + sequence,
              type: type ?? "",
              kind: "agent_event" as const,
              payload: { delta },
              occurredAt: "",
            })),
          );
          if (event.event !== "run-events") throw new Error("测试事件无效");
          yield {
            ...event,
            id: first ? "old-0" : "fresh-0",
            data: {
              ...event.data,
              page: { ...event.data.page, attemptId: first ? "old" : "fresh" },
            },
          };
        }
      },
    } as unknown as HooxClient;
    const host = mount(<ChatWidget client={client} agentDefinitionId="agent_demo" />);
    await submitMessage(host, "继续任务");
    expect(calls).toBe(1);
    expect(host.textContent).toContain("已确认结论");
    expect(host.textContent).not.toContain("先前草稿");
    expect(host.textContent).toContain("接手续写");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
  it("已创建的任务在流重试用尽后带原游标继续订阅", async () => {
    let calls = 0;
    const client = {
      createThread: async () => ({ id: "thread_embed" }),
      createRun: async () => ({ id: "run_embed" }),
      listArtifacts: async () => ({ items: [] }),
      streamRunEvents: async function* (_t: string, _r: string, options: { lastEventId?: string }) {
        if (calls++ === 0) {
          yield runEvent("running");
          throw new HooxError("暂时断线", "RECONNECT_LIMIT");
        }
        expect(options.lastEventId).toBe("attempt-0");
        yield runEvent("succeeded", [
          {
            eventId: "attempt-1",
            sequence: 1,
            type: "message.delta",
            kind: "agent_event",
            payload: { delta: "续订后的结果" },
            occurredAt: "",
          },
        ]);
      },
    } as unknown as HooxClient;
    const host = mount(<ChatWidget client={client} agentDefinitionId="agent_demo" />);
    await submitMessage(host, "长任务");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1150));
    });
    expect(calls).toBe(2);
    expect(host.textContent).toContain("续订后的结果");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
  it("失败 Run 的模型收尾回复保持为普通正文", async () => {
    const client = {
      createThread: async () => ({ id: "thread_embed" }),
      createRun: async () => ({ id: "run_embed" }),
      listArtifacts: async () => ({ items: [] }),
      streamRunEvents: async function* () {
        yield runEvent("failed", [
          {
            eventId: "attempt-0",
            sequence: 0,
            type: "message.delta",
            kind: "agent_event",
            payload: { delta: "已经检查了输入，文件还没有保存。" },
            occurredAt: "",
          },
          {
            eventId: "attempt-1",
            sequence: 1,
            type: "final_answer.committed",
            kind: "agent_event",
            payload: { callId: "run_embed/closing-answer" },
            occurredAt: "",
          },
        ]);
      },
    } as unknown as HooxClient;
    const host = mount(<ChatWidget client={client} agentDefinitionId="agent_demo" />);
    await submitMessage(host, "测试收尾");
    expect(host.textContent).toContain("文件还没有保存");
    expect(host.textContent).not.toContain("模型出错");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
  it("卸载时取消 Artifact 请求，且迟到结果不能覆盖较新的预览", async () => {
    const artifact = (id: string) => ({
      id,
      runId: "run_embed",
      threadId: "thread_embed",
      name: `${id}.txt`,
      mediaType: "text/plain",
      size: 1,
      createdAt: "",
    });
    let resolveFirst: ((value: { artifact: object; text: string }) => void) | undefined;
    let firstSignal: AbortSignal | undefined;
    const client = {
      createThread: vi.fn(async () => ({ id: "thread_embed" })),
      createRun: vi.fn(async () => ({ id: "run_embed" })),
      streamRunEvents: vi.fn(async function* () {
        yield runEvent("succeeded");
      }),
      listArtifacts: vi.fn(async () => ({ items: [artifact("one"), artifact("two")] })),
      previewArtifact: vi.fn(
        (_threadId: string, _runId: string, id: string, options?: { signal?: AbortSignal }) => {
          if (id === "one") {
            firstSignal = options?.signal;
            return new Promise<{ artifact: object; text: string }>((resolve) => {
              resolveFirst = resolve;
            });
          }
          return Promise.resolve({ artifact: {}, text: "second preview" });
        },
      ),
    } as unknown as HooxClient;
    const host = mount(<ChatWidget client={client} agentDefinitionId="agent_demo" />);
    await submitMessage(host, "完成任务");
    const previewButtons = host.querySelectorAll(".hoox-chat-artifacts button");
    await act(async () => {
      (previewButtons[0] as HTMLButtonElement).click();
      (previewButtons[2] as HTMLButtonElement).click();
      await Promise.resolve();
    });
    expect(firstSignal?.aborted).toBe(true);
    expect(host.textContent).toContain("second preview");
    await act(async () => {
      resolveFirst?.({ artifact: {}, text: "stale preview" });
      await Promise.resolve();
    });
    expect(host.textContent).not.toContain("stale preview");

    await act(async () => (previewButtons[0] as HTMLButtonElement).click());
    const unmountSignal = firstSignal;
    const root = roots.at(-1);
    if (!root) throw new Error("缺少 React root");
    await act(async () => root.unmount());
    roots.splice(roots.indexOf(root), 1);
    expect(unmountSignal?.aborted).toBe(true);
  });

  it("并发客户端工具全部结束前保持忙碌状态", async () => {
    let releaseFirst: (() => void) | undefined;
    let releaseSecond: (() => void) | undefined;
    const makeAction = (callId: string, sequence: number) => ({
      eventId: `attempt-${sequence}`,
      sequence,
      type: "requires_action",
      kind: "agent_event" as const,
      payload: {
        threadId: "thread_embed",
        runId: "run_embed",
        callId,
        toolName: "slow_action",
        arguments: { callId },
        deadline: new Date(Date.now() + 60_000).toISOString(),
      },
      occurredAt: "",
    });
    const client = {
      createThread: vi.fn(async () => ({ id: "thread_embed" })),
      createRun: vi.fn(async () => ({ id: "run_embed" })),
      streamRunEvents: vi.fn(async function* () {
        yield {
          ...runEvent("waiting"),
          data: {
            ...runEvent("waiting").data,
            page: { attemptId: "attempt", items: [makeAction("one", 0), makeAction("two", 1)] },
          },
        };
        yield runEvent("succeeded");
      }),
      submitToolResult: vi.fn(async () => ({ accepted: true as const })),
      listArtifacts: vi.fn(async () => ({ items: [] })),
    } as unknown as HooxClient;
    const host = mount(
      <ChatWidget
        client={client}
        agentDefinitionId="agent_demo"
        tools={{
          slow_action: async (args) =>
            new Promise<string>((resolve) => {
              if (args.callId === "one") releaseFirst = () => resolve("one");
              else releaseSecond = () => resolve("two");
            }),
        }}
      />,
    );
    await submitMessage(host, "并发操作");
    expect(host.textContent).toContain("正在处理页面操作");
    await act(async () => {
      releaseFirst?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(host.textContent).toContain("正在处理页面操作");
    await act(async () => {
      releaseSecond?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(host.textContent).not.toContain("正在处理页面操作");
  });
});

describe("ChatWidget 交付物、流式分段、附件与错误提示", () => {
  it("仅对可预览类型展示预览按钮，点击下载直接触发下载", async () => {
    const items = [
      {
        id: "art_csv",
        runId: "run_embed",
        threadId: "thread_embed",
        name: "summary.csv",
        mediaType: "text/csv; charset=utf-8",
        sizeBytes: 120,
        createdAt: "",
      },
      {
        id: "art_md",
        runId: "run_embed",
        threadId: "thread_embed",
        name: "周报.md",
        mediaType: "application/octet-stream",
        sizeBytes: 512,
        createdAt: "",
      },
      {
        id: "art_json",
        runId: "run_embed",
        threadId: "thread_embed",
        name: "result.json",
        mediaType: "application/json",
        sizeBytes: 64,
        createdAt: "",
      },
      {
        id: "art_gbk",
        runId: "run_embed",
        threadId: "thread_embed",
        name: "legacy.txt",
        mediaType: "text/plain; charset=gbk",
        sizeBytes: 64,
        createdAt: "",
      },
      {
        id: "art_zip",
        runId: "run_embed",
        threadId: "thread_embed",
        name: "archive.zip",
        mediaType: "application/zip",
        sizeBytes: 1024,
        createdAt: "",
      },
      {
        id: "art_huge",
        runId: "run_embed",
        threadId: "thread_embed",
        name: "huge.txt",
        mediaType: "text/plain; charset=utf-8",
        sizeBytes: 2 * 1024 * 1024,
        createdAt: "",
      },
    ];
    const client = {
      createThread: vi.fn(async () => ({ id: "thread_embed" })),
      createRun: vi.fn(async () => ({ id: "run_embed" })),
      streamRunEvents: vi.fn(async function* () {
        yield runEvent("succeeded");
      }),
      listArtifacts: vi.fn(async () => ({ items })),
      downloadArtifact: vi.fn(async () => ({
        artifact: items[0],
        url: "https://storage.example.invalid/summary.csv?sig=placeholder",
        expiresInSeconds: 300,
        disposition: "download" as const,
      })),
    } as unknown as HooxClient;
    const host = mount(<ChatWidget client={client} agentDefinitionId="agent_demo" />);
    await submitMessage(host, "生成报告");

    const rows = Array.from(host.querySelectorAll(".hoox-chat-artifacts li"));
    expect(rows).toHaveLength(6);
    const hasPreview = (index: number) =>
      Array.from(rows[index]?.querySelectorAll("button") ?? []).some(
        (btn) => btn.textContent === "预览",
      );
    expect(hasPreview(0)).toBe(true); // text/csv; charset=utf-8
    expect(hasPreview(1)).toBe(true); // .md + application/octet-stream
    expect(hasPreview(2)).toBe(true); // application/json
    expect(hasPreview(3)).toBe(false); // non-UTF-8 charset=gbk
    expect(hasPreview(4)).toBe(false); // application/zip
    expect(hasPreview(5)).toBe(false); // > 1 MiB text

    const clickedAnchors: { href: string; download: string }[] = [];
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clickedAnchors.push({ href: this.href, download: this.download });
    });
    try {
      const downloadBtn = Array.from(rows[0]?.querySelectorAll("button") ?? []).find(
        (btn) => btn.textContent === "下载",
      );
      if (!downloadBtn) throw new Error("缺少下载按钮");
      await act(async () => {
        downloadBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(clickedAnchors).toEqual([
        {
          href: "https://storage.example.invalid/summary.csv?sig=placeholder",
          download: "summary.csv",
        },
      ]);
      expect(host.textContent).not.toContain("打开文件");
    } finally {
      clickSpy.mockRestore();
    }
  });

  it("在 message.completed 处为多段 message.delta 增加段落分隔并忽略 thinking.delta", async () => {
    const client = {
      createThread: vi.fn(async () => ({ id: "thread_embed" })),
      createRun: vi.fn(async () => ({ id: "run_embed" })),
      streamRunEvents: vi.fn(async function* () {
        yield {
          event: "run-events",
          id: "attempt-4",
          data: {
            run: {
              id: "run_embed",
              threadId: "thread_embed",
              tenantId: "tenant_embed",
              status: "succeeded",
              createdAt: "",
              updatedAt: "",
            },
            page: {
              attemptId: "attempt",
              items: [
                {
                  eventId: "attempt-0",
                  sequence: 0,
                  type: "thinking.delta",
                  kind: "agent_event",
                  payload: { type: "thinking.delta", delta: "internal reasoning" },
                  occurredAt: "",
                },
                {
                  eventId: "attempt-1",
                  sequence: 1,
                  type: "message.delta",
                  kind: "agent_event",
                  payload: { type: "message.delta", delta: "第一段说明。" },
                  occurredAt: "",
                },
                {
                  eventId: "attempt-2",
                  sequence: 2,
                  type: "message.completed",
                  kind: "agent_event",
                  payload: { type: "message.completed", stopReason: "toolUse" },
                  occurredAt: "",
                },
                {
                  eventId: "attempt-3",
                  sequence: 3,
                  type: "message.delta",
                  kind: "agent_event",
                  payload: { type: "message.delta", delta: "第二段结论。" },
                  occurredAt: "",
                },
                {
                  eventId: "attempt-4",
                  sequence: 4,
                  type: "message.completed",
                  kind: "agent_event",
                  payload: { type: "message.completed", stopReason: "stop" },
                  occurredAt: "",
                },
              ],
            },
          },
        } as RunStreamEvent;
      }),
      listArtifacts: vi.fn(async () => ({ items: [] })),
    } as unknown as HooxClient;
    const host = mount(<ChatWidget client={client} agentDefinitionId="agent_demo" />);
    await submitMessage(host, "汇总数据");
    const paragraphs = Array.from(host.querySelectorAll(".is-assistant p")).map(
      (p) => p.textContent,
    );
    expect(paragraphs).toEqual(["第一段说明。", "第二段结论。"]);
    expect(host.textContent).not.toContain("internal reasoning");
  });

  it("中文附件选择按钮展示待发送文件列表并支持移除", async () => {
    const host = mount(
      <ChatWidget client={{} as HooxClient} agentDefinitionId="agent_demo" locale="zh-CN" />,
    );
    const attachButton = host.querySelector<HTMLButtonElement>(".hoox-chat-attach-button");
    expect(attachButton?.textContent).toContain("选择附件");
    const input = host.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("缺少附件选择器");
    const fileA = new File(["hello"], "销量表.csv", { type: "text/csv" });
    const fileB = new File(["world!"], "备注.txt", { type: "text/plain" });
    Object.defineProperty(input, "files", { value: [fileA, fileB], configurable: true });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));

    const chips = host.querySelectorAll(".hoox-chat-file-chip");
    expect(chips).toHaveLength(2);
    expect(host.textContent).toContain("销量表.csv");
    expect(host.textContent).toContain("备注.txt");
    expect(host.textContent).toContain("已选 2 个附件");

    const removeBtn = host.querySelector<HTMLButtonElement>('[aria-label="移除附件 销量表.csv"]');
    if (!removeBtn) throw new Error("缺少移除按钮");
    await act(async () => removeBtn.click());
    expect(host.querySelectorAll(".hoox-chat-file-chip")).toHaveLength(1);
    expect(host.textContent).not.toContain("销量表.csv");
    expect(host.textContent).toContain("备注.txt");
  });

  it("清错后保留已有消息、草稿和 Thread，并可继续发送", async () => {
    const createThread = vi.fn(async () => ({ id: "thread_embed" }));
    const createRun = vi
      .fn<(...args: Parameters<HooxClient["createRun"]>) => Promise<{ id: string }>>()
      .mockResolvedValueOnce({ id: "run_embed" })
      .mockRejectedValueOnce(new HooxError("未认证", "UNAUTHORIZED", 401))
      .mockResolvedValueOnce({ id: "run_embed" });
    const client = {
      createThread,
      createRun,
      streamRunEvents: vi.fn(async function* () {
        yield runEvent("succeeded", [
          {
            eventId: "attempt-1",
            sequence: 1,
            kind: "agent_event",
            type: "message.delta",
            payload: { delta: "已收到消息" },
            occurredAt: "",
          },
        ]);
      }),
      listArtifacts: vi.fn(async () => ({ items: [] })),
    } as unknown as HooxClient;

    const container = document.createElement("div");
    document.body.append(container);
    hosts.push(container);
    let handle: ReturnType<typeof mountWidget> | undefined;
    act(() => {
      handle = mountWidget(container, { client, agentDefinitionId: "agent_demo" });
    });
    if (!handle) throw new Error("聊天组件未挂载");
    const widget = handle;
    try {
      await submitMessage(container, "第一条消息");
      await submitMessage(container, "第二条消息");
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("未认证");
      const messages = container.querySelector(".hoox-chat-messages");
      const composer = container.querySelector("form");
      const draft = container.querySelector("textarea");
      draft?.focus();

      await act(async () => widget.clearError());

      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(container.querySelector(".hoox-chat-messages")).toBe(messages);
      expect(container.querySelector("form")).toBe(composer);
      expect(document.activeElement).toBe(draft);
      expect(messages?.textContent).toContain("第一条消息");
      expect(messages?.textContent).toContain("已收到消息");
      expect(draft?.value).toBe("第二条消息");

      await act(async () => {
        composer?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(createThread).toHaveBeenCalledOnce();
      expect(createRun).toHaveBeenNthCalledWith(
        3,
        "thread_embed",
        { input: "第二条消息" },
        expect.any(Object),
      );
      expect(createRun.mock.calls[2]?.[2].idempotencyKey).toBe(
        createRun.mock.calls[1]?.[2].idempotencyKey,
      );
      expect(messages?.textContent).toContain("第二条消息");
    } finally {
      act(() => widget.unmount());
    }
  });

  it("对 401/413/422/服务故障给出区分化提示文案", async () => {
    const previewArtifact = vi
      .fn<HooxClient["previewArtifact"]>()
      .mockRejectedValueOnce(new HooxError("不可预览", "INVALID_STATE", 422));
    const createThread = vi
      .fn<HooxClient["createThread"]>()
      .mockRejectedValueOnce(new HooxError("未认证", "UNAUTHORIZED", 401))
      .mockRejectedValueOnce(new HooxError("过大", "PAYLOAD_TOO_LARGE", 413))
      .mockRejectedValueOnce(new HooxError("上游异常", "DEPENDENCY_UNAVAILABLE", 502))
      .mockResolvedValueOnce({
        id: "thread_embed",
        tenantId: "tenant_embed",
        agentDefinitionId: "agent_demo",
        title: "测试",
        status: "active",
        createdAt: "",
        updatedAt: "",
      });
    const client = {
      createThread,
      createRun: vi.fn(async () => ({ id: "run_embed" })),
      streamRunEvents: vi.fn(async function* () {
        yield runEvent("succeeded");
      }),
      listArtifacts: vi.fn(async () => ({
        items: [
          {
            id: "art_1",
            runId: "run_embed",
            threadId: "thread_embed",
            name: "note.txt",
            mediaType: "text/plain; charset=utf-8",
            sizeBytes: 10,
            createdAt: "",
          },
        ],
      })),
      previewArtifact,
    } as unknown as HooxClient;

    const container = document.createElement("div");
    document.body.append(container);
    hosts.push(container);
    let handle!: ReturnType<typeof mountWidget>;
    act(() => {
      handle = mountWidget(container, { client, agentDefinitionId: "agent_demo" });
    });
    try {
      await submitMessage(container, "未登录发送");
      const msg401 = container.querySelector('[role="alert"]')?.textContent ?? "";
      expect(msg401).toContain("未认证");

      await submitMessage(container, "上传超大文件");
      const msg413 = container.querySelector('[role="alert"]')?.textContent ?? "";
      expect(msg413).toContain("16 MiB");

      await submitMessage(container, "触发服务故障");
      const msg502 = container.querySelector('[role="alert"]')?.textContent ?? "";
      expect(msg502).toContain("服务暂时不可用");

      await submitMessage(container, "正常完成");
      const previewBtn = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".hoox-chat-artifacts button"),
      ).find((btn) => btn.textContent === "预览");
      if (!previewBtn) throw new Error("缺少预览按钮");
      await act(async () => {
        previewBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const msg422 = container.querySelector('[role="alert"]')?.textContent ?? "";
      expect(msg422).toContain("暂不支持在线预览");

      expect(new Set([msg401, msg413, msg502, msg422]).size).toBe(4);
    } finally {
      act(() => handle.unmount());
    }
  });

  it("输入框禁掉拖拽手柄并随内容增高，禁用态发送按钮使用独立高对比样式类", () => {
    const css = readFileSync(resolve(import.meta.dirname, "../styles.css"), "utf8");
    expect(css).toMatch(/\.hoox-chat-composer textarea\s*\{[^}]*resize:\s*none;/u);
    expect(css).toMatch(/\.hoox-chat-composer textarea\s*\{[^}]*overflow-y:\s*auto;/u);
    expect(css).toMatch(/\.hoox-chat \.hoox-chat-send-button:disabled\s*\{[^}]*opacity:\s*1;/u);

    const host = mount(<ChatWidget client={{} as HooxClient} agentDefinitionId="agent_demo" />);
    const textarea = host.querySelector<HTMLTextAreaElement>("textarea");
    const sendButton = host.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!textarea || !sendButton) throw new Error("缺少输入框或发送按钮");

    expect(sendButton.classList.contains("hoox-chat-send-button")).toBe(true);
    expect(sendButton.disabled).toBe(true);

    Object.defineProperty(textarea, "scrollHeight", { value: 120, configurable: true });
    const valueSetter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    act(() => {
      valueSetter?.call(textarea, "第一行\n第二行\n第三行");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(textarea.style.height).toBe("120px");
    expect(sendButton.disabled).toBe(false);

    act(() => {
      valueSetter?.call(textarea, "");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(textarea.style.height).toBe("");
    expect(sendButton.disabled).toBe(true);
  });
});
