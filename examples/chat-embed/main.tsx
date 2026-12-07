import { HooxClient } from "@hoox/sdk";
import { mount } from "@hoox/chat-ui";
import "@hoox/ui-theme/theme.css";
import "@hoox/chat-ui/styles.css";

declare const __HOOX_AGENT_ID__: string | undefined;

const agentDefinitionId =
  typeof __HOOX_AGENT_ID__ === "string" && __HOOX_AGENT_ID__.trim().length > 0
    ? __HOOX_AGENT_ID__.trim()
    : "agent_REPLACE_WITH_PUBLISHED_ID";

const client = new HooxClient({ baseUrl: `${location.origin}/hoox` });
const host = document.querySelector<HTMLElement>("#chat");
if (!host) throw new Error("找不到聊天容器");
const widget = mount(host, {
  client,
  agentDefinitionId,
  locale: "zh-CN",
  theme: { accentColor: "#315d51", borderRadius: "14px" },
  tools: {
    show_account_name: async () => "当前登录用户",
  },
});

const loginButton = document.querySelector<HTMLButtonElement>("#login");
const sessionStatus = document.querySelector<HTMLElement>("#session-status");

loginButton?.addEventListener("click", async () => {
  loginButton.disabled = true;
  try {
    const response = await fetch("/demo-session", { method: "POST", credentials: "same-origin" });
    if (response.ok) {
      widget.clearError();
      if (sessionStatus) {
        sessionStatus.textContent = "示例会话已建立";
        sessionStatus.className = "demo-session-badge is-ready";
      }
    } else if (sessionStatus) {
      sessionStatus.textContent = "建立会话失败";
      sessionStatus.className = "demo-session-badge is-error";
    }
  } catch {
    if (sessionStatus) {
      sessionStatus.textContent = "建立会话失败";
      sessionStatus.className = "demo-session-badge is-error";
    }
  } finally {
    loginButton.disabled = false;
  }
});
