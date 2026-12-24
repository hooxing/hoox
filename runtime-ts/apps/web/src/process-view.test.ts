import { describe, expect, it } from "vitest";
import type { RunEvent } from "./api.js";
import { buildConversationBlocks, createConversationProjector } from "./event-view.js";
import { zh } from "./i18n/copy.js";
import { buildTimeline, type TimelineItem } from "./process-view.js";
import { isSafeDisplayText, latestSentence, tickerText } from "./ticker-text.js";

let sequence = 0;
function event(type: string, payload: Readonly<Record<string, unknown>> = {}): RunEvent {
  sequence += 1;
  return {
    eventId: `e${sequence}`,
    sequence,
    occurredAt: "2026-12-23T00:00:00.000Z",
    kind: "agent_event",
    type,
    payload,
  };
}

const think = (text: string) => [
  event("thinking.delta", { delta: text }),
  event("thinking.completed"),
];
const say = (text: string) => [event("message.delta", { delta: text }), event("message.completed")];
const tool = (callId: string, title: string) => [
  event("tool.started", {
    callId,
    name: "exec_command",
    presentation: { action: "command", title },
  }),
  event("tool.completed", { callId, name: "exec_command" }),
];
const node = (id: string, text: string) => [event("milestone.recorded", { id, text })];

const blocksOf = (events: readonly RunEvent[]) => createConversationProjector().append(events);

function shape(items: readonly TimelineItem[]) {
  return items.flatMap((item) =>
    item.type === "answer"
      ? [`回复:${item.block.text}`]
      : item.rows.map((row) =>
          row.milestone === undefined
            ? `过程:${row.process.map((block) => block.type).join("+")}`
            : `节点:${row.milestone.text}<${row.process.map((block) => block.type).join("+")}>`,
        ),
  );
}

const task = () => [
  ...think("先看规范。"),
  ...say("先按公文格式起草"),
  ...node("m1", "先按公文格式起草"),
  ...tool("c1", "查阅规范"),
  ...say("日期核对无误"),
  ...node("m2", "日期核对无误"),
  ...tool("c2", "生成文档"),
  ...say("通知已生成，请核对文号。"),
];

describe("时间轴分段", () => {
  it("重要节点档把节点之前的过程并进节点行，正文里的节点句不重复出现", () => {
    expect(shape(buildTimeline(blocksOf(task()), { level: "milestones", live: false }))).toEqual([
      "节点:先按公文格式起草<thinking>",
      "节点:日期核对无误<tool>",
      "过程:tool",
      "回复:通知已生成，请核对文号。",
    ]);
  });

  it("只看结果档收成一行，节点也在这一行里", () => {
    expect(shape(buildTimeline(blocksOf(task()), { level: "result", live: false }))).toEqual([
      "过程:thinking+milestone+tool+milestone+tool",
      "回复:通知已生成，请核对文号。",
    ]);
  });

  it("节点到达时沿用当前滚动行的 key", () => {
    const events = [...think("先看规范。"), ...tool("c1", "查阅规范")];
    const before = buildTimeline(blocksOf(events), { level: "milestones", live: true });
    const after = buildTimeline(blocksOf([...events, ...node("m1", "规范已确认")]), {
      level: "milestones",
      live: true,
    });
    const keys = (items: readonly TimelineItem[]) =>
      items.flatMap((item) => (item.type === "rows" ? item.rows.map((row) => row.key) : []));
    expect(keys(after)).toEqual(keys(before));
  });

  it("正在组织的工具调用留在节点之后的新行里", () => {
    const events = [
      ...tool("c1", "查阅规范"),
      event("activity.preparing", { action: "write" }),
      ...node("m1", "规范已确认"),
    ];
    expect(shape(buildTimeline(blocksOf(events), { level: "milestones", live: true }))).toEqual([
      "节点:规范已确认<tool>",
      "过程:signal",
    ]);
  });

  it("运行中最后的短说明先收着，结束后作为回复显示", () => {
    const events = [...tool("c1", "查阅规范"), ...say("我再核对一下日期。")];
    expect(shape(buildTimeline(blocksOf(events), { level: "result", live: true }))).toEqual([
      "过程:tool+answer",
    ]);
    expect(shape(buildTimeline(blocksOf(events), { level: "result", live: false }))).toEqual([
      "过程:tool",
      "回复:我再核对一下日期。",
    ]);
  });

  it("中间的长内容和带表格的内容直接显示", () => {
    const table = "| 项目 | 金额 |\n| --- | --- |\n| 会务 | 100 |";
    const events = [...say(table), ...tool("c1", "核对预算"), ...say("完成。")];
    expect(shape(buildTimeline(blocksOf(events), { level: "milestones", live: true }))).toEqual([
      `回复:${table}`,
      "过程:tool+answer",
    ]);
  });

  it("没有任何过程时，较长的直接回答边生成边显示", () => {
    const answer = "这是一段直接回答用户问题的话。".repeat(10);
    expect(
      shape(
        buildTimeline(blocksOf([event("message.delta", { delta: answer })]), {
          level: "milestones",
          live: true,
        }),
      ),
    ).toEqual([`回复:${answer}`]);
  });

  it("回复之后还有交付调用时，回复仍排在最后显示", () => {
    const events = [
      ...tool("c1", "生成文档"),
      ...say("通知已生成。"),
      event("tool.started", { callId: "d", name: "deliver_file" }),
      event("tool.completed", { callId: "d", name: "deliver_file" }),
    ];
    expect(shape(buildTimeline(blocksOf(events), { level: "result", live: false }))).toEqual([
      "过程:tool+tool",
      "回复:通知已生成。",
    ]);
  });

  it("一个节点都没有时用已完成的清单步骤当节点，有节点时不用", () => {
    const todo = (status: string) =>
      event("todo.updated", {
        snapshot: {
          schemaVersion: 1,
          version: 1,
          todos: [{ id: "draft", content: "起草通知正文", status }],
        },
      });
    const events = [
      todo("in_progress"),
      ...tool("c1", "起草"),
      todo("completed"),
      ...say("好了。"),
    ];
    expect(shape(buildTimeline(blocksOf(events), { level: "milestones", live: false }))).toEqual([
      "节点:起草通知正文<signal+tool>",
      "回复:好了。",
    ]);
    expect(
      shape(
        buildTimeline(blocksOf([...events, ...node("m1", "正文已起草")]), {
          level: "milestones",
          live: false,
        }),
      ).some((line) => line.startsWith("节点:起草通知正文")),
    ).toBe(false);
  });

  it("同一节点按标识去重，详细过程的通用投影不含滚动提示", () => {
    const events = [...node("m1", "已确认"), ...node("m1", "已确认"), event("activity.preparing")];
    expect(buildConversationBlocks(events).map((block) => block.type)).toEqual(["milestone"]);
  });
});

describe("滚动行文字", () => {
  it("只取写完整的最近一句，跳过代码块和含敏感样式的句子", () => {
    expect(latestSentence("先核对日期。正在写第二")).toBe("先核对日期。");
    expect(latestSentence("先核对日期。\n```python\nprint(1)。\n```\n")).toBe("先核对日期。");
    expect(latestSentence("版本是 3.5 版。")).toBe("版本是 3.5 版。");
    expect(latestSentence("格式没问题。脚本在 /workspace/gen.py。")).toBe("格式没问题。");
    expect(latestSentence("`ls`")).toBeUndefined();
  });

  it.each([
    "密钥是 sk-abcdef123456。",
    "请求头带 Bearer abc.def。",
    "password=hunter2",
    "运行 gen_notice.py",
    "读取 /resources/docx/SKILL.md",
    "打开 C:\\Users\\a",
    "调用 exec_command",
    "设置 DATABASE_URL",
    "访问 https://example.invalid/a?token=1",
    "cd /tmp && ls",
  ])("不显示：%s", (text) => {
    expect(isSafeDisplayText(text)).toBe(false);
  });

  it.each(["按 GB/T 9704-2012 排版。", "会议定于 2026/12/28 召开。", "正在核对 Word 页码。"])(
    "保留正常公文内容：%s",
    (text) => {
      expect(isSafeDisplayText(text)).toBe(true);
    },
  );

  it("按调用类别给说法：只露文件名，命令只露用途，参数预览显示正在写的句子", () => {
    const line = (events: readonly RunEvent[]) => tickerText(blocksOf(events), zh);
    const started = (name: string, action: string, title?: string) =>
      event("tool.started", {
        callId: name,
        name,
        presentation: { action, ...(title === undefined ? {} : { title }) },
      });
    expect(line([started("read", "read", "材料/预算明细表.xlsx")])).toBe(
      "正在阅读《预算明细表.xlsx》",
    );
    expect(line([started("write", "write", "gen_notice.py")])).toBe("正在编写内容…");
    expect(line([started("exec_command", "command")])).toBe("正在处理和核对");
    expect(line([started("web_search", "search")])).toBe("联网查找资料");
    expect(line([event("tool.arguments.preview", { text: "一、会议时间：12月28日。" })])).toBe(
      "正在写：一、会议时间：12月28日。",
    );
  });
});
