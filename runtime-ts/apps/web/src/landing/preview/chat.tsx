import "@hoox/ui-theme/theme.css";
import "@hoox/chat-ui/styles.css";
import "./chat.css";
import "@hoox/landing-demo/frame.css";
import { ChatWidget } from "@hoox/chat-ui";
import { HooxClient } from "@hoox/sdk";
import { createRoot } from "react-dom/client";
import { installGuards, locale, noWrite } from "@hoox/landing-demo/frame";
import { csvName, deliver, input, summary } from "@hoox/landing-demo/story";

installGuards();
const client = new HooxClient({ baseUrl: window.location.origin, fetch: noWrite });
createRoot(document.getElementById("root")!).render(
  <ChatWidget
    client={client}
    agentDefinitionId="workspace-default"
    threadId="bike-review"
    locale={locale}
    theme={{ accentColor: "#0B3D2E" }}
    initialMessages={[
      { role: "user", content: input + "\n📎 " + csvName },
      { role: "assistant", content: summary + "\n\n" + deliver },
    ]}
  />,
);
