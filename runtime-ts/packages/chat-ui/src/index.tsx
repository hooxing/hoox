import { createRef } from "react";
import { createRoot } from "react-dom/client";
import { ChatWidget, type ChatWidgetHandle, type ChatWidgetProps } from "./chat-widget.js";

export { AssistantMarkdown } from "./markdown-view.js";
export { AssistantMessage } from "./assistant-message.js";
export { ChatWidget } from "./chat-widget.js";
export type { AssistantMessageProps } from "./assistant-message.js";
export type {
  ChatLocale,
  ChatMessage,
  ChatTheme,
  ChatWidgetHandle,
  ChatWidgetProps,
} from "./chat-widget.js";

export function mount(
  element: Element,
  options: ChatWidgetProps,
): ChatWidgetHandle & { unmount: () => void } {
  const root = createRoot(element);
  const handle = createRef<ChatWidgetHandle>();
  root.render(<ChatWidget {...options} ref={handle} />);
  return {
    unmount: () => root.unmount(),
    clearError: () => handle.current?.clearError(),
  };
}
