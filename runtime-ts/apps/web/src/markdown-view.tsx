import { AssistantMessage as ChatMessage } from "@hoox/chat-ui/assistant-message";
import { AssistantMarkdown as ChatMarkdown } from "@hoox/chat-ui/markdown";
import { useUiLocale } from "@hoox/ui-theme/locale";
import type { ComponentProps } from "react";

export function AssistantMarkdown(props: Omit<ComponentProps<typeof ChatMarkdown>, "locale">) {
  const { locale } = useUiLocale();
  return <ChatMarkdown {...props} locale={locale} />;
}

export function AssistantMessage(props: Omit<ComponentProps<typeof ChatMessage>, "locale">) {
  const { locale } = useUiLocale();
  return <ChatMessage {...props} locale={locale} />;
}
