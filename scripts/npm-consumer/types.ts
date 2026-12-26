import {
  AssistantMessage,
  ChatWidget,
  type ChatWidgetHandle,
  type ChatWidgetProps,
  mount,
} from "@hooxing/chat-ui";
import { AssistantMessage as Message } from "@hooxing/chat-ui/assistant-message";
import { AssistantMarkdown, MarkdownStream, parseMarkdown } from "@hooxing/chat-ui/markdown";
import { HooxClient, HooxError, type RunStreamEvent } from "@hooxing/sdk";
import { HooxAdminClient } from "@hooxing/sdk/admin";
import { verifyHttpToolSignature, verifyWebhookSignature } from "@hooxing/sdk/verify";
import "@hooxing/chat-ui/styles.css";

const client = new HooxClient({ baseUrl: "http://localhost/hoox" });
const props: ChatWidgetProps = { client, agentDefinitionId: "agent_test", locale: "en" };
const events: AsyncIterable<RunStreamEvent> = client.streamRunEvents("thread_test", "run_test");
const admin = new HooxAdminClient({ baseUrl: "http://localhost", token: "unused-placeholder" });
const parsed = parseMarkdown("hello");
const blocks = new MarkdownStream().update("hello", true);
const handle: ChatWidgetHandle & { unmount(): void } = mount(document.createElement("div"), props);

export {
  admin,
  AssistantMarkdown,
  AssistantMessage,
  blocks,
  ChatWidget,
  events,
  handle,
  HooxError,
  Message,
  parsed,
  verifyHttpToolSignature,
  verifyWebhookSignature,
};
