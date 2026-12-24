import { describe, expect, it } from "vitest";
import { MilestoneScanner, milestoneId, scanMilestones } from "./milestone.js";

/** 按任意切分点分两段、再逐字喂入，结果都必须与整段扫描一致。 */
function assertSplitStable(input: string): ReturnType<typeof scanMilestones> {
  const expected = scanMilestones(input);
  const feed = (chunks: readonly string[]) => {
    const scanner = new MilestoneScanner();
    const scans = [...chunks.map((chunk) => scanner.push(chunk)), scanner.finish()];
    return {
      text: scans.map((scan) => scan.text).join(""),
      milestones: scans.flatMap((scan) => scan.milestones),
    };
  };
  for (let index = 0; index <= input.length; index += 1)
    expect(feed([input.slice(0, index), input.slice(index)])).toEqual(expected);
  expect(feed([...input])).toEqual(expected);
  return expected;
}

describe("节点标记扫描", () => {
  it("只去掉标记，节点句子留在正文里", () => {
    expect(assertSplitStable("我先看一下材料。\n【节点】核对完毕，日期无误。\n继续起草。")).toEqual(
      {
        text: "我先看一下材料。\n核对完毕，日期无误。\n继续起草。",
        milestones: ["核对完毕，日期无误。"],
      },
    );
  });

  it("同一行连写的多条拆开，标记前的普通文字照常保留", () => {
    expect(assertSplitStable("好的。【节点】任务已明确。【节点】日期核验无误。")).toEqual({
      text: "好的。\n任务已明确。\n日期核验无误。",
      milestones: ["任务已明确。", "日期核验无误。"],
    });
  });

  it("列表与加粗写法照样识别", () => {
    expect(assertSplitStable("- 【节点】通知草稿已排定\n**【节点】核对完毕**").milestones).toEqual([
      "通知草稿已排定",
      "核对完毕",
    ]);
  });

  it.each([
    "```\n【节点】代码块里的内容\n```",
    "~~~text\n【节点】代码块里的内容\n~~~",
    "用 `【节点】` 开头即可。",
    "> 【节点】引用别人写的话",
    "行首原样写“【节点】”两个字。",
    "这个「【节点】」标记不用删。",
    "    【节点】缩进代码",
    "【节】不是标记，【节点也不是",
  ])("提及或引用不删改：%s", (input) => {
    expect(assertSplitStable(input)).toEqual({ text: input, milestones: [] });
  });

  it("代码块结束后恢复识别", () => {
    expect(assertSplitStable("```\nx\n```\n【节点】继续处理").milestones).toEqual(["继续处理"]);
  });

  it.each([
    "【节点】已运行 build_report.py",
    "【节点】已用 exec_command 核对",
    "【节点】文件在 /workspace/a.docx",
    "【节点】正在用 python3 计算",
    "【节点】密码是 abc12345",
    `【节点】${"很长".repeat(200)}`,
  ])("不适合当节点的内容只留在正文：%s", (input) => {
    expect(scanMilestones(input)).toEqual({ text: input.slice(4), milestones: [] });
  });

  it("不完整的标记在结束时原样放出", () => {
    expect(assertSplitStable("末尾【节点")).toEqual({ text: "末尾【节点", milestones: [] });
  });

  it("标识只由运行与文字决定", () => {
    expect(milestoneId("run-a", "核对完毕")).toBe(milestoneId("run-a", "核对完毕"));
    expect(milestoneId("run-a", "核对完毕")).not.toBe(milestoneId("run-b", "核对完毕"));
    expect(milestoneId("run-a", "核对完毕")).toMatch(/^ms_[0-9a-f]{32}$/u);
  });
});
