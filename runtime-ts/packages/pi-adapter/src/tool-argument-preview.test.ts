import { describe, expect, it } from "vitest";
import { ToolArgumentPreview } from "./tool-argument-preview.js";

const preview = (name: string, args: Readonly<Record<string, unknown>>) =>
  new ToolArgumentPreview().update(0, name, args, 0);

describe("工具参数正文预览", () => {
  it("从正文、替换内容和脚本字符串里取完整的中文句子", () => {
    expect(preview("write", { path: "a.md", content: "# 通知\n各单位要按时参加培训。" })).toBe(
      "各单位要按时参加培训。",
    );
    expect(
      preview("edit", { edits: [{ oldText: "旧", newText: "报名截止时间为七月五日。" }] }),
    ).toBe("报名截止时间为七月五日。");
    expect(
      preview("exec_command", {
        cmd: `python3 - <<'EOF'\ndoc.add_paragraph("请各单位于7月5日前报送名单。")\nEOF`,
      }),
    ).toBe("请各单位于7月5日前报送名单。");
  });

  it("未写完的句子等到句末才放出", () => {
    const scanner = new ToolArgumentPreview();
    expect(scanner.update(0, "write", { content: "培训时间定于下周" }, 0)).toBeUndefined();
    expect(scanner.update(0, "write", { content: "培训时间定于下周三上午。" }, 10)).toBe(
      "培训时间定于下周三上午。",
    );
  });

  it("限速内不换句，之后只给最新一句", () => {
    const scanner = new ToolArgumentPreview();
    const first = "第一句正文内容。";
    const second = `${first}第二句正文内容。`;
    const third = `${second}第三句正文内容。`;
    expect(scanner.update(0, "write", { content: first }, 0)).toBe(first);
    expect(scanner.update(0, "write", { content: second }, 500)).toBeUndefined();
    expect(scanner.update(0, "write", { content: third }, 1_300)).toBe("第三句正文内容。");
  });

  it.each([
    "请访问 https://example.com 查看详细说明。",
    "系统登录密码另行通知各单位。",
    "联系电话是13800138000请拨打。",
    'password = "天王盖地虎宝塔镇河妖。"',
    "```\n这是代码块里面的中文内容。\n```",
    "运行脚本 build.py 生成公文文件。",
    "太短了。",
    "没有句末标点的一行注释文字",
  ])("整句丢弃：%s", (content) => {
    expect(preview("write", { content })).toBeUndefined();
  });

  it("其他工具的参数不预览", () => {
    expect(preview("send_message", { content: "这是发给协作任务的一段话。" })).toBeUndefined();
    expect(preview("edit", { edits: [{ oldText: "原文里的一整句话。" }] })).toBeUndefined();
  });
});
