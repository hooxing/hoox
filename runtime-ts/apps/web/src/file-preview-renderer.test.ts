// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { previewFrameHtml, renderPreview } from "./file-preview-renderer.js";

function frameDocument(): Document {
  return new DOMParser().parseFromString(previewFrameHtml, "text/html");
}

function markdownData(): ArrayBuffer {
  // 足够长的文本让 React 的渲染需要跨越多个调度片段，与真实大文件的时序一致。
  const text = `# 标题\n\n${Array.from({ length: 3000 }, (_, index) => `段落 ${index} **强调** 文字`).join("\n\n")}`;
  return new TextEncoder().encode(text).buffer as ArrayBuffer;
}

describe("文件预览渲染", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("Markdown 预览返回时 React 已提交，之后追加的框选框不会被清除", async () => {
    // 模拟“帧回调先于 React 提交”的时序（浏览器中偶发出现）：帧回调在微任务中立即执行。
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      queueMicrotask(() => callback(0));
      return 0;
    });
    const doc = frameDocument();
    const renderer = await renderPreview(
      markdownData(),
      "markdown",
      doc,
      new AbortController().signal,
    );
    const element = renderer.pageElement();

    // 面板在 renderPreview 返回后立即按已保存的选区追加框选框；这里模拟同样的时序。
    const box = doc.createElement("div");
    box.id = "selection-box";
    element.append(box);
    // 给 React 调度器足够时间：若 React 之后才提交，它会清掉已追加的框选框。
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(doc.getElementById("selection-box")).not.toBeNull();
    expect(element.querySelector("h1")?.textContent).toBe("标题");
    renderer.dispose();
  });

  it("Markdown 渲染中途中止时结束等待，并以 AbortError 结束", async () => {
    const controller = new AbortController();
    const pending = renderPreview(markdownData(), "markdown", frameDocument(), controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("预览模板锁定纸张白底深字与浅色方案，暗色模式下不反色", () => {
    expect(previewFrameHtml).toContain(
      "#page{position:relative;background:#ffffff;color:#1c1d1c;color-scheme:light;",
    );
    expect(previewFrameHtml).toContain("mark{background:#ffe697;color:#1c1d1c}");
    expect(previewFrameHtml).not.toMatch(/filter\s*:\s*invert/iu);
  });
});
