import { type ChatLocale, chatCopy } from "./chat-copy.js";
import type { Components } from "react-markdown";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { memo, useMemo, useRef, type ReactNode } from "react";
import type { Root, RootContent } from "mdast";
import { MarkdownStream, remarkTrimCjkAutolinks } from "./markdown-stream.js";
import { remarkCjkEmphasis } from "./remark-cjk-emphasis.js";
export { MarkdownStream, parseMarkdown } from "./markdown-stream.js";
export { remarkCjkEmphasis } from "./remark-cjk-emphasis.js";

function createMarkdownComponents(locale: ChatLocale): Components {
  const labels = chatCopy[locale];
  return {
    a: ({ node, href, children, ...props }) => {
      void node;
      if (!href) return <span className="markdown-invalid-link">{children}</span>;
      if (/(?:^|\/)resource_version_[a-z0-9]+(?:[?#].*)?$/iu.test(href))
        return <span className="markdown-artifact-reference">{children}</span>;
      const opensNewWindow = /^(?:https?:)?\/\//i.test(href);
      return (
        <a
          {...props}
          href={href}
          rel={opensNewWindow ? "noopener noreferrer" : undefined}
          target={opensNewWindow ? "_blank" : undefined}
        >
          {children}
        </a>
      );
    },
    img: ({ node, alt }) => {
      void node;
      return (
        <span className="markdown-image-alt">
          {labels.image(alt?.trim() || labels.unnamedImage)}
        </span>
      );
    },
    input: ({ node, type, checked, ...props }) => {
      void node;
      if (type !== "checkbox") return null;
      return (
        <input
          {...props}
          aria-label={checked ? labels.completedTask : labels.incompleteTask}
          checked={checked === true}
          disabled
          type="checkbox"
        />
      );
    },
  };
}

const markdownComponents = {
  "zh-CN": createMarkdownComponents("zh-CN"),
  en: createMarkdownComponents("en"),
};

const MarkdownPiece = memo(function MarkdownPiece({
  node,
  locale,
}: {
  readonly node: RootContent;
  readonly locale: ChatLocale;
}) {
  if (node.type === "code")
    return <CodeLines text={node.value} language={node.lang ?? undefined} />;
  const tree: Root = { type: "root", children: [node] };
  return (
    <ReactMarkdown
      components={markdownComponents[locale]}
      remarkPlugins={[() => () => tree]}
      skipHtml
      urlTransform={defaultUrlTransform}
    >
      {""}
    </ReactMarkdown>
  );
});

function CodeLines({
  text,
  language,
}: {
  readonly text: string;
  readonly language: string | undefined;
}) {
  const retained = useRef({ previous: "", offset: 0, groups: [] as ReactNode[] });
  const cached = retained.current;
  if (!text.startsWith(cached.previous)) {
    cached.offset = 0;
    cached.groups = [];
  }
  cached.previous = text;
  let cursor = cached.offset;
  for (let count = 0; ; ) {
    const newline = text.indexOf("\n", cursor);
    if (newline < 0) break;
    cursor = newline + 1;
    if (++count !== 32) continue;
    cached.groups = [
      ...cached.groups,
      <span key={cached.offset}>{text.slice(cached.offset, cursor)}</span>,
    ];
    cached.offset = cursor;
    count = 0;
  }
  return (
    <pre>
      <code className={language === undefined ? undefined : `language-${language}`}>
        {cached.groups}
        <span key={cached.offset}>{text.slice(cached.offset)}</span>
        {text.length > 0 ? "\n" : ""}
      </code>
    </pre>
  );
}

export const AssistantMarkdown = memo(function AssistantMarkdown({
  text,
  streaming = false,
  locale = "zh-CN",
}: {
  readonly text: string;
  readonly streaming?: boolean;
  readonly locale?: ChatLocale;
}) {
  const retained = useRef<MarkdownStream | undefined>(undefined);
  retained.current ??= new MarkdownStream();
  const blocks = useMemo(() => retained.current?.update(text, streaming), [text, streaming]);
  return (
    <div className="assistant-markdown">
      {blocks === undefined ? (
        <ReactMarkdown
          components={markdownComponents[locale]}
          remarkPlugins={[remarkGfm, remarkCjkEmphasis, remarkTrimCjkAutolinks]}
          skipHtml
          urlTransform={defaultUrlTransform}
        >
          {text}
        </ReactMarkdown>
      ) : (
        blocks.map((block) => <MarkdownPiece key={block.key} node={block.node} locale={locale} />)
      )}
    </div>
  );
});
