import type { ChatLocale } from "./chat-copy.js";
import type { ReactNode } from "react";
import { AssistantMarkdown } from "./markdown-view.js";

export type AssistantMessageProps = {
  readonly text: string;
  readonly locale?: ChatLocale;
  readonly label?: string;
  readonly contentBefore?: ReactNode;
  /** 回复头像内容，白标宿主传入自己的 Logo。 */
  readonly avatar?: ReactNode;
};

export function AssistantMessage({
  text,
  label = "Hoox",
  contentBefore,
  avatar = "H",
  locale = "zh-CN",
}: AssistantMessageProps) {
  return (
    <article className="message assistant-message" aria-label={label}>
      <span className="message-avatar" aria-hidden="true">
        {avatar}
      </span>
      <div className="message-card">
        <span className="message-label">{label}</span>
        {contentBefore}
        {text.length > 0 && <AssistantMarkdown text={text} locale={locale} />}
      </div>
    </article>
  );
}
