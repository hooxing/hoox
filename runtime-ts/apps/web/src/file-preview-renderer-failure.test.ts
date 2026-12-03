// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

// 注入渲染期错误：ReactMarkdown 抛错时 renderPreview 必须以错误结束，而不是一直等待提交。
vi.mock("react-markdown", () => ({
  default: () => {
    throw new Error("渲染失败（测试注入）");
  },
}));

const { previewFrameHtml, renderPreview } = await import("./file-preview-renderer.js");

describe("文件预览渲染失败", () => {
  it("Markdown 渲染报错时 renderPreview 以该错误结束，而不是挂起", async () => {
    const doc = new DOMParser().parseFromString(previewFrameHtml, "text/html");
    const data = new TextEncoder().encode("# 标题").buffer as ArrayBuffer;
    await expect(
      renderPreview(data, "markdown", doc, new AbortController().signal),
    ).rejects.toThrow("渲染失败（测试注入）");
  });
});
