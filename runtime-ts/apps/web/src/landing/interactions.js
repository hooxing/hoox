import { tr, onLocaleChange } from "./locale.js";
import { selectAgentTab } from "./previews.js";

const $ = (selector) => document.querySelector(selector);
function tabs(box, list, show) {
  let selected = 0;
  const buttons = list.map((item, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.role = "tab";
    button.onclick = () => pick(index);
    button.onkeydown = (event) => {
      const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (!direction) return;
      event.preventDefault();
      const next = (index + direction + list.length) % list.length;
      pick(next);
      buttons[next].focus();
    };
    box.append(button);
    return button;
  });
  function pick(index) {
    selected = index;
    buttons.forEach((button, position) => {
      button.textContent = tr(list[position][0]);
      button.setAttribute("aria-selected", position === index);
      button.tabIndex = position === index ? 0 : -1;
    });
    show(list[index]);
  }
  onLocaleChange(() => pick(selected));
  pick(0);
}
tabs(
  $("#adm"),
  [
    ["指令", "告诉 Agent 要做什么、怎么做。", "config"],
    ["工具与 Skill", "勾选内置工具，接上自家系统，装上 Skill。", "tools"],
    ["评测", "同一组题，新旧版本各做一遍，比完再发。", "evaluations"],
    ["版本与发布", "每次发布都留一版，随时发回旧版。", "versions"],
  ],
  (x) => {
    $("#admt").textContent = tr(x[1]);
    selectAgentTab(x[2]);
  },
);
const REF = "https://github.com/hooxing/hoox/blob/main/docs/reference/";
tabs(
  $("#cds"),
  [
    [
      "API",
      `curl "$HOOX_API_ORIGIN/v1/threads" \\
  -H "Authorization: Bearer $HOOX_API_KEY" \\
  -H "Hoox-End-User: customer:42" \\
  -H "Idempotency-Key: thread-0001" \\
  -H "Content-Type: application/json" \\
  -d '{"agentDefinitionId":"agent_work_assistant"}'`,
      "public-api.md",
    ],
    [
      "SDK",
      `const thread = await client.createThread(
  { title: "供应商调研", agentDefinitionId },
  { idempotencyKey: randomUUID() },
);

const run = await client.createRun(
  thread.id,
  { input: "对比这三个方案，写成备忘录" },
  { idempotencyKey: randomUUID() },
);`,
      "sdk-typescript.md",
    ],
    [
      "嵌入组件",
      `import { ChatWidget } from "@hoox/chat-ui";

<ChatWidget
  client={client}
  agentDefinitionId="agent_work_assistant"
  locale="zh-CN"
  theme={{ accentColor: "#0B3D2E" }}
/>`,
      "chat-embed.md",
    ],
  ],
  (x) => {
    const snippet = x[1]
      .replace("供应商调研", tr("供应商调研"))
      .replace("对比这三个方案，写成备忘录", tr("对比这三个方案，写成备忘录"))
      .replace('locale="zh-CN"', 'locale="' + document.documentElement.lang + '"');
    $("#cd").textContent = snippet;
    $("#cl").href = REF + x[2];
    $("#cl").textContent = tr("看 " + x[0] + " 文档");
  },
);
let copyLabel = "复制命令";
function updateCopy() {
  $("#copy").textContent = tr(copyLabel);
}
$("#copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("#cmd").textContent);
    copyLabel = "已复制";
  } catch {
    getSelection().selectAllChildren($("#cmd"));
    copyLabel = "已选中，请手动复制";
  }
  updateCopy();
};
onLocaleChange(updateCopy);
