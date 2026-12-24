import type { ThreadSearchResponse, ThreadSearchResult } from "@hoox/protocol";
import { foldSearchText, splitThreadSearchTerms } from "@hoox/protocol/thread-search-terms";
import { LoaderCircle, Search, SearchX, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { ApiError, type ThreadContextMessage } from "./api.js";
import { useWorkspaceCopy } from "./i18n/copy.js";
import "./thread-search.css";

export type ThreadSearchAnchor = NonNullable<ThreadSearchResult["message"]>["anchor"];

export type ThreadSearchItem = Pick<
  ThreadSearchResult,
  | "threadId"
  | "space"
  | "title"
  | "updatedAt"
  | "hasActiveRun"
  | "titleHighlight"
  | "titleHighlights"
  | "message"
>;

export type ThreadOpenOutcome = "opened" | "gone" | "failed";

export const searchDebounceMs = 250;

/**
 * 找到命中消息在对话里的序号。待处理的输入可能还没有 sequence，这时只在同一轮里按正文匹配；
 * 找不到就返回 undefined，不退而标出无关的消息。
 */
export function locateSearchMessage(
  messages: readonly ThreadContextMessage[],
  anchor: ThreadSearchAnchor,
  query: string,
  title = "",
): number | undefined {
  const own = messages.filter((item) => item.role === "user");
  const exact = own.find((item) => item.sequence === anchor.sequence);
  if (exact !== undefined) return exact.sequence;
  // 与服务端一致：标题里没有的词都在这条消息里，且消息至少含一个词。
  const terms = splitThreadSearchTerms(query).map(foldSearchText);
  const heading = foldSearchText(title);
  const required = terms.filter((term) => !heading.includes(term));
  return own.findLast((item) => {
    if (item.runId !== anchor.runId) return false;
    const text = foldSearchText(item.text);
    return (
      required.every((term) => text.includes(term)) && terms.some((term) => text.includes(term))
    );
  })?.sequence;
}

/** 命中位置靠后时裁掉前文，避免两行截断把关键词藏掉。偏移按 UTF-16 计算。 */
export function clipToHighlight(
  text: string,
  range: { readonly start: number; readonly end: number } | undefined,
  lead: number,
): { readonly before: string; readonly hit: string; readonly after: string } {
  if (range === undefined) return { before: text, hit: "", after: "" };
  let from = 0;
  if (range.start > lead + 8) {
    from = range.start - lead;
    const code = text.charCodeAt(from);
    if (code >= 0xdc00 && code <= 0xdfff) from -= 1;
  }
  return {
    before: `${from > 0 ? "…" : ""}${text.slice(from, range.start)}`,
    hit: text.slice(range.start, range.end),
    after: text.slice(range.end),
  };
}

function Highlighted({
  text,
  ranges,
  lead,
}: {
  readonly text: string;
  readonly ranges: readonly { readonly start: number; readonly end: number }[];
  readonly lead: number;
}) {
  const { before, hit, after } = clipToHighlight(text, ranges[0], lead);
  const parts: ReactNode[] = [before];
  if (hit) parts.push(<mark key={0}>{hit}</mark>);
  let rest = ranges[0]?.end ?? 0;
  if (ranges.length > 1) {
    for (const range of ranges.slice(1)) {
      parts.push(
        text.slice(rest, range.start),
        <mark key={range.start}>{text.slice(range.start, range.end)}</mark>,
      );
      rest = range.end;
    }
    parts.push(text.slice(rest));
  } else parts.push(after);
  return <>{parts}</>;
}

// 旧服务端只给单个高亮。
function highlightRanges<T>(many: readonly T[] | undefined, one: T | undefined): readonly T[] {
  return many ?? (one === undefined ? [] : [one]);
}

export function formatSearchTime(value: string, locale: string, now = new Date()): string {
  const date = new Date(value);
  const day = (item: Date) => new Date(item.getFullYear(), item.getMonth(), item.getDate());
  const days = Math.round((day(now).getTime() - day(date).getTime()) / 86_400_000);
  if (days === 0 || days === 1) {
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-days, "day");
    const time = new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date);
    return `${relative.charAt(0).toUpperCase()}${relative.slice(1)} ${time}`;
  }
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

export function isApplePlatform(): boolean {
  return /Mac|iPhone|iPad|iPod/u.test(navigator.platform);
}

/** 苹果设备只认 ⌘K：Ctrl+K 在输入框里是系统自带的删至行尾。 */
export function isSearchShortcut(
  event: Pick<
    globalThis.KeyboardEvent,
    "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "isComposing"
  >,
  apple = isApplePlatform(),
): boolean {
  return (
    event.key.toLowerCase() === "k" &&
    (apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.shiftKey &&
    !event.altKey &&
    !event.isComposing
  );
}

type Loaded =
  | { readonly status: "loading"; readonly key: string }
  | { readonly status: "done"; readonly key: string; readonly page: ThreadSearchResponse }
  | { readonly status: "error" | "limited"; readonly key: string };

export function ThreadSearchDialog({
  search,
  loadRecent,
  onOpen,
  onClose,
}: {
  readonly search: (query: string, signal: AbortSignal) => Promise<ThreadSearchResponse>;
  readonly loadRecent: () => Promise<readonly ThreadSearchItem[]>;
  /** isCurrent 为假表示面板已关闭或又选了别的结果，这次打开必须放弃。 */
  readonly onOpen: (
    item: ThreadSearchItem,
    query: string,
    isCurrent: () => boolean,
  ) => Promise<ThreadOpenOutcome>;
  readonly onClose: () => void;
}) {
  const { t, locale } = useWorkspaceCopy();
  const id = useId();
  const [input, setInput] = useState("");
  const [composing, setComposing] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>();
  const [active, setActive] = useState(0);
  const [openError, setOpenError] = useState<"gone" | "failed">();
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const openRequest = useRef(0);
  const loadRecentRef = useRef(loadRecent);
  loadRecentRef.current = loadRecent;
  const query = input.trim();

  useEffect(() => {
    inputRef.current?.focus();
    return () => {
      openRequest.current += 1;
    };
  }, []);

  useEffect(() => {
    // 组字中的拼音不是搜索词。
    if (composing) return;
    const key = `${retry}:${query}`;
    const controller = new AbortController();
    const run = async () => {
      setLoaded({ status: "loading", key });
      try {
        const page =
          query === ""
            ? { items: [...(await loadRecentRef.current())], hasMore: false }
            : await search(query, controller.signal);
        if (controller.signal.aborted) return;
        setLoaded({ status: "done", key, page });
        setActive(0);
      } catch (reason) {
        if (controller.signal.aborted) return;
        const limited = reason instanceof ApiError && reason.status === 429;
        setLoaded({ status: limited ? "limited" : "error", key });
      }
    };
    const timer = window.setTimeout(() => void run(), query === "" ? 0 : searchDebounceMs);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [composing, query, retry, search]);

  // 只认当前输入对应的结果；组字时沿用上一次的列表。
  const current = composing || loaded?.key === `${retry}:${query}` ? loaded : undefined;
  const page = current?.status === "done" ? current.page : undefined;
  const items = page?.items ?? [];
  const optionId = (index: number) => `${id}-option-${index}`;

  useEffect(() => {
    document.getElementById(`${id}-option-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, id]);

  const open = async (item: ThreadSearchItem) => {
    const request = ++openRequest.current;
    setOpenError(undefined);
    const outcome = await onOpen(item, query, () => request === openRequest.current);
    if (request !== openRequest.current) return;
    if (outcome !== "opened") setOpenError(outcome);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "Tab") {
      const focusable = [
        ...(dialogRef.current?.querySelectorAll<HTMLElement>("input, button:not(:disabled)") ?? []),
      ].filter((element) => element.getClientRects().length > 0);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
      return;
    }
    if (event.target !== inputRef.current || items.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((value) => (value + step + items.length) % items.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = items[active];
      if (item !== undefined) void open(item);
    }
  };

  let status: ReactNode;
  if (current === undefined || current.status === "loading") {
    status = (
      <div className="thread-search-state">
        <LoaderCircle className="spin" size={20} aria-hidden="true" />
        <p>{query === "" ? t("loadingConversations") : t("searching")}</p>
      </div>
    );
  } else if (current.status === "error" || current.status === "limited") {
    status = (
      <div className="thread-search-state" role="alert">
        <p>{current.status === "limited" ? t("searchTooOften") : t("searchFailed")}</p>
        <button
          type="button"
          onClick={() => {
            setRetry((value) => value + 1);
            inputRef.current?.focus();
          }}
        >
          {t("retry")}
        </button>
      </div>
    );
  } else if (items.length === 0) {
    status = (
      <div className="thread-search-state">
        <SearchX size={22} aria-hidden="true" />
        <p>{query === "" ? t("noRecentConversations") : t("searchNothing")}</p>
        {query !== "" && <small>{t("searchNothingHint")}</small>}
      </div>
    );
  }

  const count =
    query === "" || items.length === 0
      ? ""
      : t(page?.hasMore ? "searchTopCount" : "searchResultCount", items.length);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 点击遮罩只是关闭按钮与 Esc 之外的补充。
    <div
      className="thread-search-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className="thread-search-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("searchConversations")}
        onKeyDown={onKeyDown}
      >
        <header className="thread-search-header">
          <Search size={18} aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label={t("searchConversations")}
            aria-expanded={items.length > 0}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            {...(items.length > 0 ? { "aria-activedescendant": optionId(active) } : {})}
            enterKeyHint="search"
            autoComplete="off"
            maxLength={120}
            placeholder={t("searchConversationsPlaceholder")}
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setOpenError(undefined);
              openRequest.current += 1;
            }}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
          />
          {input !== "" && (
            <button
              type="button"
              className="thread-search-clear"
              onClick={() => {
                setInput("");
                inputRef.current?.focus();
              }}
            >
              {t("clearSearch")}
            </button>
          )}
          <button
            type="button"
            className="thread-search-close"
            aria-label={t("closeSearch")}
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
            <span>{t("cancel")}</span>
          </button>
        </header>
        {openError !== undefined && (
          <p className="thread-search-notice" role="alert">
            {t(openError === "gone" ? "conversationGone" : "conversationOpenFailed")}
          </p>
        )}
        <div className="thread-search-body" aria-busy={current?.status === "loading"}>
          {items.length > 0 && (
            <div className="thread-search-heading">
              <span>{query === "" ? t("recentConversations") : t("searchResults")}</span>
              <span>{count}</span>
            </div>
          )}
          {status}
          <div
            className="thread-search-list"
            id={`${id}-list`}
            role="listbox"
            aria-label={query === "" ? t("recentConversations") : t("searchResults")}
          >
            {items.map((item, index) => (
              // biome-ignore lint/a11y/useKeyWithClickEvents: 键盘操作由组合框统一处理。
              <div
                key={`${item.space.kind === "team" ? item.space.teamId : ""}:${item.threadId}`}
                id={optionId(index)}
                role="option"
                tabIndex={-1}
                aria-selected={index === active}
                className="thread-search-option"
                onMouseMove={() => setActive(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void open(item)}
              >
                <strong>
                  <Highlighted
                    text={item.title}
                    ranges={highlightRanges(item.titleHighlights, item.titleHighlight)}
                    lead={24}
                  />
                </strong>
                {item.message !== undefined && (
                  <p>
                    <Highlighted
                      text={item.message.excerpt}
                      ranges={highlightRanges(item.message.highlights, item.message.highlight)}
                      lead={18}
                    />
                  </p>
                )}
                <span className="thread-search-meta">
                  {item.space.kind === "team" ? (
                    <span className="thread-search-space">
                      <span className="thread-search-badge" aria-hidden="true">
                        {Array.from(item.space.displayName)[0]}
                      </span>
                      <span>{item.space.displayName}</span>
                    </span>
                  ) : (
                    <span className="thread-search-space">{t("personal")}</span>
                  )}
                  {item.hasActiveRun && (
                    <span className="thread-search-running">{t("running")}</span>
                  )}
                  <time dateTime={item.updatedAt}>{formatSearchTime(item.updatedAt, locale)}</time>
                </span>
              </div>
            ))}
          </div>
        </div>
        <span className="thread-search-announce" role="status">
          {count}
          {query !== "" && page !== undefined && items.length === 0 ? t("searchNothing") : ""}
        </span>
        <footer className="thread-search-footer">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd>
            {t("searchKeySelect")}
          </span>
          <span>
            <kbd>↵</kbd>
            {t("searchKeyOpen")}
          </span>
          <span>
            <kbd>Esc</kbd>
            {t("searchKeyClose")}
          </span>
          <span className="thread-search-scope">{t("searchScopeHint")}</span>
        </footer>
      </section>
    </div>
  );
}
