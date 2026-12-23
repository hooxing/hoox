import { AssistantMessage as ChatMessage } from "@hoox/chat-ui/assistant-message";
import { AssistantMarkdown as ChatMarkdown } from "@hoox/chat-ui/markdown";
import { useBranding } from "@hoox/ui-theme/branding";
import { useUiLocale } from "@hoox/ui-theme/locale";
import type { ComponentProps } from "react";

export function AssistantMarkdown(props: Omit<ComponentProps<typeof ChatMarkdown>, "locale">) {
  const { locale } = useUiLocale();
  return <ChatMarkdown {...props} locale={locale} />;
}

/** 回复头像：品牌 Logo；只改了产品名时取首字；默认品牌为「H」。 */
export function ReplyAvatar() {
  const { logoDataUrl, productName } = useBranding().configuration;
  if (logoDataUrl !== null) return <img src={logoDataUrl} alt="" />;
  return String.fromCodePoint(productName.codePointAt(0)!).toUpperCase();
}

export function AssistantMessage(
  props: Omit<ComponentProps<typeof ChatMessage>, "locale" | "avatar">,
) {
  const { locale } = useUiLocale();
  const { configuration } = useBranding();
  return (
    <ChatMessage
      label={configuration.productName}
      {...props}
      locale={locale}
      avatar={<ReplyAvatar />}
    />
  );
}
