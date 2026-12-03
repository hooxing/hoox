// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { previewFrameHtml, renderPreview } from "./file-preview-renderer.js";

function frameDocument(): Document {
  return new DOMParser().parseFromString(previewFrameHtml, "text/html");
}

describe("文件预览渲染", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("Markdown 预览返回时 React 已提交，之后追加的框选框不会被清除", async () => {
    // 模拟“帧回调先于 React 调度提交”的时序（浏览器中偶发出现）：帧回调在微任务中立即执行。
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      queueMicrotask(() => callback(0));
      return 0;
    });
    const doc = frameDocument();
    const text = `# 标题\n\n${Array.from({ length: 3000 }, (_, i) => `段落 ${i} **强调** 文字`).join("\n\n")}`;
    const data = new TextEncoder().encode(text).buffer as ArrayBuffer;
    const renderer = await renderPreview(data, "markdown", doc, new AbortController().signal);
    const element = renderer.pageElement();
    expect(element.querySelector("h1")?.textContent).toBe("标题");

    // 面板在 renderPreview 返回后立即按已保存的选区追加框选框；这里模拟同样的时序。
    const box = doc.createElement("div");
    box.id = "selection-box";
    element.append(box);
    // 给 React 调度器足够时间：若 React 之后才提交，它会清掉已追加的框选框。
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(doc.getElementById("selection-box")).not.toBeNull();
    renderer.dispose();
  });
});
