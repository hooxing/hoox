import { ChatWidget } from "@hooxing/chat-ui";
import { HooxClient } from "@hooxing/sdk";
import { createRoot } from "react-dom/client";
import "@hooxing/chat-ui/styles.css";

const host = document.querySelector<HTMLElement>("#chat");
if (!host) throw new Error("Missing #chat container");

const client = new HooxClient({ baseUrl: `${location.origin}/hoox` });
createRoot(host).render(
  <ChatWidget client={client} agentDefinitionId="agent_REPLACE_WITH_PUBLISHED_ID" locale="en" />,
);
