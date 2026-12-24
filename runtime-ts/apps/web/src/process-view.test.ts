import { createTranslator } from "@hoox/ui-theme/locale";
import { describe, expect, it } from "vitest";
import type { RunEvent } from "./api.js";
import { buildConversationBlocks, createConversationProjector } from "./event-view.js";
import { zh } from "./i18n/copy.js";
import { en } from "./i18n/en.js";
import type { MessageKey } from "./i18n/message.js";
import { buildTimeline, type TimelineItem } from "./process-view.js";
import { isSafeDisplayText, latestSentence, tickerText } from "./ticker-text.js";

const english = createTranslator<MessageKey>(en, "en");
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

type TodoItem = readonly [id: string, content: string, status: string];
const todoVersion = (version: number, ...items: readonly TodoItem[]) =>
  event("todo.updated", {
    snapshot: {
      schemaVersion: 1,
      version,
      todos: items.map(([id, content, status]) => ({ id, content, status })),
    },
  });
const todos = (...items: readonly TodoItem[]) => todoVersion(1, ...items);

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

  it("清单每完成一步补一个节点，运行中就显示，之后有别的节点也不消失", () => {
    const events = [
      todos(["draft", "起草通知正文", "in_progress"]),
      ...tool("c1", "起草"),
      todos(["draft", "起草通知正文", "completed"]),
    ];
    expect(shape(buildTimeline(blocksOf(events), { level: "milestones", live: true }))).toEqual([
      "节点:起草通知正文<signal+tool>",
    ]);
    const settled = [...events, ...say("好了。")];
    expect(shape(buildTimeline(blocksOf(settled), { level: "milestones", live: false }))).toEqual([
      "节点:起草通知正文<signal+tool>",
      "回复:好了。",
    ]);
    const later = [...events, ...node("m1", "正文已核对")];
    expect(shape(buildTimeline(blocksOf(later), { level: "milestones", live: true }))).toEqual([
      "节点:起草通知正文<signal+tool>",
      "节点:正文已核对<>",
    ]);
    expect(
      shape(buildTimeline(blocksOf(events), { level: "result", live: true })).some((line) =>
        line.startsWith("节点:"),
      ),
    ).toBe(false);
  });

  it("从清单中途开始的一段不重复补之前已完成的步骤", () => {
    const events = [
      todoVersion(3, ["draft", "起草通知正文", "completed"], ["check", "核对日期", "in_progress"]),
      ...tool("c1", "核对日期"),
      todoVersion(4, ["draft", "起草通知正文", "completed"], ["check", "核对日期", "completed"]),
    ];
    expect(shape(buildTimeline(blocksOf(events), { level: "milestones", live: true }))).toEqual([
      "节点:核对日期<signal+tool>",
    ]);
  });

  it("模型在这一步里写过节点时，清单完成不再补", () => {
    const events = [
      todos(["draft", "起草通知正文", "in_progress"], ["check", "核对日期", "pending"]),
      ...node("m1", "正文已起草，共四个部分"),
      todos(["draft", "起草通知正文", "completed"], ["check", "核对日期", "in_progress"]),
      ...tool("c1", "核对日期"),
      todos(["draft", "起草通知正文", "completed"], ["check", "核对日期", "completed"]),
    ];
    expect(
      shape(buildTimeline(blocksOf(events), { level: "milestones", live: true })).filter((line) =>
        line.startsWith("节点:"),
      ),
    ).toEqual(["节点:正文已起草，共四个部分<signal>", "节点:核对日期<signal+signal+tool>"]);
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
    const line = (events: readonly RunEvent[]) => tickerText(blocksOf(events), zh, "zh-CN")?.text;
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

  const decided = 'I decided "市人民政府办公室".';

  it.each([
    [decided, "en"],
    ["The user wants a formal notice.", "en"],
    ["需要按党政机关公文格式排版。", "zh-CN"],
    ["我用 Word 导出 PDF。", "zh-CN"],
    ["发文单位写“Municipal Government Office”。", "zh-CN"],
    ["先核对 Word 文档里的页码和版记。", "zh-CN"],
  ] as const)("滚动行只显示界面语言的思考和中间说明：%s", (sentence, language) => {
    for (const locale of ["zh-CN", "en"] as const) {
      expect(latestSentence(sentence, locale)).toBe(locale === language ? sentence : undefined);
    }
  });

  // 节点标记原文、技能内部名和复述指令的话。
  it.each([
    "【节点】先核对元旦和春节的星期顺序。",
    "Operator says Chinese service language.",
    "Rule 5 in harness: draft in formal style.",
    'The instructions say "使用简洁、庄重的书面语".',
    "Load gongwen-format-guide before drafting.",
    "规则说缺项一律标注待补充。",
    "系统提示要求使用书面语。",
    "根据规则：",
    "注意：节点不写工具名。",
    "节点行：",
    "接下来继续调用工具，可以写节点行。",
    "第一句直接进入内容，不以“已加载……”开头。",
    "节点：写一条“日期星期核验完成”。",
  ])("内部内容两种界面都不显示：%s", (sentence) => {
    expect(latestSentence(sentence, "zh-CN")).toBeUndefined();
    expect(latestSentence(sentence, "en")).toBeUndefined();
  });

  it.each([
    ["按照有关规定，请于节后报送。", "zh-CN"],
    ["本办法的规则说明见附件。", "zh-CN"],
    ["技能培训要求全员参加。", "zh-CN"],
    ["重要节点：时间节点核对完成。", "zh-CN"],
    ["根据有关规定，请于节后报送。", "zh-CN"],
    ["各节点行政审批时限已经核对。", "zh-CN"],
    ["系统已加载完毕后开始核对。", "zh-CN"],
    ["Checking the follow-up plan for a well-known issue.", "en"],
  ] as const)("普通句子不受内部内容过滤影响：%s", (sentence, locale) => {
    expect(latestSentence(sentence, locale)).toBe(sentence);
  });

  // 取自合成任务里实际进过滚动行的句子。
  it.each([
    "Yes, 除夕 2027-02-05.",
    "The 值班 covers 节假日期间 generally.",
    "Per rule 5, 缺项一律标【待补充：具体项】并附核对清单.",
    "Or safer: omit 版头 entirely and note that 版头（发文机关标志、发文字号）待补充.",
    "发文机关标志 is essential (居中, red, 小标宋, 推荐红色).",
    "Issuing unit: 市政务服务管理办公室",
    "Also 待补充.",
    "Mark 【待补充：报送方式（邮箱/传真/系统）】?",
    "Let me check 市人民政府办公室 format first.",
    "Line1: 关于召开2026年度政务服务",
    "页码 evenAndOddHeaders：",
    '" — conventionally written as "特此通知。',
  ])("夹着另一种语言行文的句子两种界面都不显示：%s", (sentence) => {
    expect(latestSentence(sentence, "zh-CN")).toBeUndefined();
    expect(latestSentence(sentence, "en")).toBeUndefined();
  });

  it.each([
    '("合计按期办结率","各类按期办结量合计 ÷ 办件量合计（加权）")',
    '"大厅五类高频事项第三季度办件量与按期办结率统计.xlsx".',
    '"前置服务", "严守业务办理合规底线."',
    '"长沙｜社保专区恢复运行日"',
    "J9 =目标值",
    "按期办结率 = 按期办结量 ÷ 办件量",
    "各窗口等权平均：G2:G6，=AVERAGE(H2:H6) 其中 H 是各窗口平均。",
  ])("引文列举、文件名和公式碎片不进滚动行：%s", (sentence) => {
    expect(latestSentence(`${sentence}\n`, "zh-CN")).toBeUndefined();
  });

  it.each([
    "“放管服”改革持续推进。",
    "“放管服”、“一网通办”改革持续推进。",
    '"坚持以人民为中心的发展思想，弘扬志愿精神".',
    "（一）指导思想.",
    "一次性告知=办理条件、所需材料一次说清；",
  ])("以引号或括号开头但成句的中文照常显示：%s", (sentence) => {
    expect(latestSentence(`${sentence}\n`, "zh-CN")).toBe(sentence);
  });

  it.each([
    "二、保留应急窗口，强化节日值班。",
    "页码用4号半角宋体阿拉伯数字，奇数页右空一字。",
    "版头字号一般推荐 22pt，间距 15mm。",
    "已对比 React 和 Vue 两种方案。",
    "按 GB/T 9704 核对版式。",
    "正在生成 Word 和 PDF 文件。",
    "Word 文件已经生成。",
  ])("缩写、产品名和计量单位不妨碍中文句显示：%s", (sentence) => {
    expect(latestSentence(sentence, "zh-CN")).toBe(sentence);
    expect(latestSentence(sentence, "en")).toBeUndefined();
  });

  it("正在思考又没有界面语言的句子时显示「正在思考」，不退回更早的步骤", () => {
    const earlier = [
      event("tool.started", {
        callId: "a",
        name: "web_search",
        presentation: { action: "search" },
      }),
      event("tool.completed", { callId: "a", name: "web_search", isError: false }),
      event("thinking.started"),
    ];
    const line = (events: readonly RunEvent[], locale: "zh-CN" | "en" = "zh-CN") =>
      tickerText(blocksOf([...earlier, ...events]), locale === "zh-CN" ? zh : english, locale)
        ?.text;
    const delta = (text: string) => event("thinking.delta", { delta: text });

    // 还没有任何文字。
    expect(line([])).toBe("正在思考");
    expect(line([delta(`${decided}\n`)])).toBe("正在思考");
    expect(line([delta(`${decided}\n`)], "en")).toBe(decided);
    expect(line([delta("需要按公文格式排版。")])).toBe("需要按公文格式排版。");
    expect(line([delta("需要按公文格式排版。")], "en")).toBe("Thinking");
    // 紧挨着的几句外文不打断当前句，连续八句后不再停在旧句子上。
    const chinese = "需要按公文格式排版。\n";
    expect(line([delta(`${chinese}${decided}\n${decided}\n`)])).toBe("需要按公文格式排版。");
    expect(line([delta(`${chinese}${`${decided}\n`.repeat(8)}`)])).toBe("正在思考");
    // 代码块没写完时不停在它之前的句子上，写完后照常取句子。
    expect(line([delta(`${chinese}\`\`\`\nprint(1)\n`)])).toBe("正在思考");
    expect(line([delta(`${chinese}\`\`\`\nprint(1)\n\`\`\`\n`)])).toBe("需要按公文格式排版。");
  });

  // 各种不成句的形状，内容为虚构。
  it.each([
    "d6: 甲早 乙晚",
    "国庆10月1...",
    "2031: 5月1日-3日 (Thu-Sat) 3天.",
    "增幅＝本季÷上季－1。",
    '增幅: "+0.0%;-0.0%;—"?',
    "一号窗口: 4月 120/110, 5月 130/121。",
    "甲组: d2晚, d5早, d20晚 → 1早2晚.",
    "内容结构：",
    "第八章 附则",
    "（二）做好资料归档工作。",
    "5.坚持分类管理。",
    '"及时整理会议资料，按期归档保存。',
    "但用户要求核对数量，应汇报结论）。",
    "编号占位与标题之间空？",
    "不行，这个写法不合适。",
    "节点提示：完成一份可用成果时写一条。",
    "不需要写节点（这是最终答复）。",
    "回复不提工具名。",
    "借阅人需登记姓名和归还日期；",
  ])("思考里不成句的片段不进滚动行：%s", (sentence) => {
    expect(latestSentence(`${sentence}\n`, "zh-CN", true)).toBeUndefined();
  });

  it.each([
    "先核对两个截止日的星期，再起草文稿。",
    "“放管服”改革持续推进。",
    "同级单位之间用顿号（不用逗号）。",
    "按 GB/T 9704 核对版式。",
    "接下来起草文稿并生成 Word。",
  ])("思考里的完整句子照常显示：%s", (sentence) => {
    expect(latestSentence(sentence, "zh-CN", true)).toBe(sentence);
  });

  it("思考里连续的片段不会让更早的句子一直挂着", () => {
    const sentence = "需要按公文格式排版。\n";
    expect(latestSentence(`${sentence}${"d1: 甲早\n".repeat(7)}`, "zh-CN", true)).toBe(
      "需要按公文格式排版。",
    );
    expect(latestSentence(`${sentence}${"d1: 甲早\n".repeat(8)}`, "zh-CN", true)).toBeUndefined();
  });

  describe("没有可显示的句子时说已经发生的事", () => {
    const at = "2026-12-23T00:00:00.000Z";
    const english = [
      event("thinking.started"),
      event("thinking.delta", { delta: "Let me see.\n" }),
    ];
    const line = (events: readonly RunEvent[], turn = events) =>
      tickerText(blocksOf(events), zh, "zh-CN", blocksOf(turn));
    const done = (name: string, action: string, title?: string) => [
      event("tool.started", {
        callId: name,
        name,
        presentation: { action, ...(title === undefined ? {} : { title }) },
      }),
      event("tool.completed", { callId: name, name, isError: false }),
    ];

    it("还没做过任何事时只给开始时间", () => {
      expect(line(english)).toEqual({ text: "正在思考", since: at });
      expect(line([event("activity.preparing", { action: "write" })])).toEqual({
        text: "正在编写内容…",
        since: at,
      });
    });

    it.each([
      [done("exec_command", "command", "核对各月合计"), "上一步：核对各月合计"],
      [done("read", "read", "材料/预算明细表.xlsx"), "已阅读《预算明细表.xlsx》"],
      [done("web_search", "search"), "上一步：联网查找资料"],
    ])("附上最近做完的一次操作：%#", (events, note) => {
      expect(line([...events, ...english])).toEqual({ text: "正在思考", since: at, note });
      // 节点之后另起一行，仍能说出节点之前做过的事。
      expect(line(english, [...events, ...node("m1", "合计相符"), ...english])).toMatchObject({
        note,
      });
    });

    it("没写用途、含脚本名、外文或失败的操作不拿来说", () => {
      const quiet = [
        ...done("a", "command"),
        ...done("b", "command", "运行 gen_notice.py"),
        ...done("c", "command", "Check the totals"),
        event("tool.started", {
          callId: "d",
          name: "read",
          presentation: { action: "read", title: "通知.docx" },
        }),
        event("tool.failed", { callId: "d", name: "read" }),
      ];
      expect(line([...quiet, ...english])).toEqual({ text: "正在思考", since: at });
    });

    it("有清单时说当前步骤，这一步完成后不再沿用", () => {
      const step = (status: string) => todos(["draft", "起草通知正文", status]);
      const before = done("exec_command", "command", "核对各月合计");
      expect(line([...before, step("in_progress"), ...english])?.note).toBe("起草通知正文");
      expect(line([...before, step("in_progress"), step("completed"), ...english])?.note).toBe(
        "上一步：核对各月合计",
      );
    });

    it("清单没跟上时，做完操作又写过节点就不再说清单里的旧步骤", () => {
      const step = todos(["draft", "起草通知正文", "in_progress"]);
      const drafted = done("exec_command", "command", "生成三份材料");
      const looked = done("web_search", "search");
      const reported = node("m1", "三份材料已生成");
      expect(line([step, ...drafted, ...reported, ...english])).toEqual({
        text: "正在思考",
        since: at,
      });
      const checked = done("read_back", "command", "读回文件核对版式");
      expect(line([step, ...drafted, ...reported, ...checked, ...english])?.note).toBe(
        "上一步：读回文件核对版式",
      );
      // 只查过资料，或节点写在动手之前，清单步骤仍然可信。
      expect(line([step, ...looked, ...reported, ...english])?.note).toBe("起草通知正文");
      expect(line([step, ...reported, ...drafted, ...english])?.note).toBe("起草通知正文");
      // 清单跟上之后照常说当前步骤。
      const next = todos(
        ["draft", "起草通知正文", "completed"],
        ["check", "核对三份材料", "in_progress"],
      );
      expect(line([step, ...drafted, ...reported, next, ...english])?.note).toBe("核对三份材料");
    });

    it("正在执行的调用给出开始时间，完成后不再计时", () => {
      const [start, end] = done("exec_command", "command", "核对各月合计") as [RunEvent, RunEvent];
      expect(line([start])).toEqual({ text: "核对各月合计", since: at });
      expect(line([start, end])).toEqual({ text: "核对各月合计" });
    });
  });

  it("英文的中间说明在中文界面不进滚动行，节点和参数预览不受限制", () => {
    const line = (events: readonly RunEvent[]) => tickerText(blocksOf(events), zh, "zh-CN")?.text;
    const thought = [event("thinking.started"), event("thinking.delta", { delta: "先核对日期。" })];
    expect(line([...thought, event("message.delta", { delta: "Checking the dates now." })])).toBe(
      "先核对日期。",
    );
    expect(line(node("m1", "Dates verified"))).toBe("Dates verified");
    expect(line([event("tool.arguments.preview", { text: "Meeting notice。" })])).toBe(
      "正在写：Meeting notice。",
    );
  });
});
