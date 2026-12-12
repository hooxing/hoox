import { tr, onLocaleChange } from "./locale.js";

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
const REF = "https://github.com/hooxing/hoox/blob/main/docs/reference/";
tabs(
  $("#cds"),
  [
    [
      "API",
      `curl "$HOOX_API_ORIGIN/v1/threads" \\
  -H "Authorization: Bearer $HOOX_API_KEY" \\
  -H "Hoox-End-User: $HOOX_END_USER" \\
  -H "Idempotency-Key: $HOOX_IDEMPOTENCY_KEY" \\
  -H "Content-Type: application/json" \\
  -d "{\\"agentDefinitionId\\":\\"$HOOX_AGENT_ID\\"}"`,
      "public-api.md",
    ],
    [
      "SDK",
      `const thread = await client.createThread(
  { title: "共享单车运营复盘", agentDefinitionId },
  { idempotencyKey: randomUUID() },
);

const run = await client.createRun(
  thread.id,
  { input: "比较两年的租借数据，写一份带图的 Word 报告。" },
  { idempotencyKey: randomUUID() },
);`,
      "sdk-typescript.md",
    ],
    [
      "嵌入组件",
      `import { ChatWidget } from "@hoox/chat-ui";

<ChatWidget
  client={client}
  agentDefinitionId={agentDefinitionId}
  locale="zh-CN"
  theme={{ accentColor: "#0B3D2E" }}
/>`,
      "chat-embed.md",
    ],
  ],
  (x) => {
    const snippet = x[1]
      .replace("共享单车运营复盘", tr("共享单车运营复盘"))
      .replace(
        "比较两年的租借数据，写一份带图的 Word 报告。",
        tr("比较两年的租借数据，写一份带图的 Word 报告。"),
      )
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
