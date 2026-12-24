import { Check, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { type Translate, useWorkspaceCopy, zh } from "./i18n/copy.js";
import type { TickerLine } from "./ticker-text.js";

/** 滚动行最快换句间隔；只跳到最新一句，不排队补播。 */
export const TICKER_INTERVAL_MS = 1_280;
export const TICKER_REDUCED_INTERVAL_MS = 2_400;
/** 节点超过这个数时只露最近几条。 */
const MILESTONE_FOLD_THRESHOLD = 5;
const MILESTONES_SHOWN = 4;
/** 超过约两行的节点可以点开看全。 */
const LONG_MILESTONE_LENGTH = 60;

/** 等待用时按这个粒度更新，不让滚动行每秒跳动。 */
const WAITING_STEP_SECONDS = 10;

export function elapsedLabel(seconds: number, t: Translate = zh): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0 ? t("elapsedMinutesAndSeconds", minutes, rest) : t("elapsedSeconds", rest);
}

export type TimelineRowView = {
  readonly key: string;
  /** 节点文字；没有时这一行是收着过程的滚动行。 */
  readonly milestone?: string;
  /** 运行中的滚动内容；undefined 表示保留上一句。 */
  readonly ticker?: TickerLine;
  /** 结束后滚动行的固定文字。 */
  readonly label?: string;
  readonly live: boolean;
  /** 展开内容；省略时这一行没有可看的过程。 */
  readonly panel?: () => ReactNode;
  readonly onOpen?: () => void;
};

function prefersReducedMotion(): boolean {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** 把等待阶段的已用时拼进滚动行；没有起始时间的句子原样显示。 */
function useTickerText(line: TickerLine | undefined): string | undefined {
  const { t } = useWorkspaceCopy();
  const since = line?.since === undefined ? Number.NaN : Date.parse(line.since);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (Number.isNaN(since)) return;
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(interval);
  }, [since]);
  if (line === undefined) return undefined;
  const waited =
    Math.floor((now - since) / 1_000 / WAITING_STEP_SECONDS) * WAITING_STEP_SECONDS || 0;
  const extras = [
    ...(waited > 0 ? [elapsedLabel(waited, t)] : []),
    ...(line.note === undefined ? [] : [line.note]),
  ];
  return extras.length === 0 ? line.text : [line.text.replace(/…$/u, ""), ...extras].join(" · ");
}

/** 单行滚动：旧句上浮消隐，新句从下面浮上来。读屏不播报。 */
export function RollingLine({
  ticker,
  fallback,
}: {
  readonly ticker: TickerLine | undefined;
  readonly fallback: string;
}) {
  const text = useTickerText(ticker);
  const [line, setLine] = useState<{ seq: number; text: string; previous?: string }>(() => ({
    seq: 0,
    text: text ?? fallback,
  }));
  const shownAt = useRef(Date.now());
  useEffect(() => {
    if (text === undefined || text === line.text) return;
    const reduced = prefersReducedMotion();
    const interval = reduced ? TICKER_REDUCED_INTERVAL_MS : TICKER_INTERVAL_MS;
    const timer = setTimeout(
      () => {
        shownAt.current = Date.now();
        setLine((current) => ({
          seq: current.seq + 1,
          text,
          ...(reduced ? {} : { previous: current.text }),
        }));
      },
      Math.max(0, shownAt.current + interval - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [text, line.text]);
  return (
    <span className="pt-ticker" aria-hidden="true">
      {line.previous !== undefined && (
        <span key={line.seq - 1} className="pt-ticker-line is-leave">
          {line.previous}
        </span>
      )}
      <span key={line.seq} className={`pt-ticker-line${line.seq === 0 ? "" : " is-now"}`}>
        {line.text}
      </span>
    </span>
  );
}

/** 展开的过程限高滚动；停在末尾时才跟随新内容。 */
function ProcessPanel({
  id,
  caption,
  label,
  children,
}: {
  readonly id: string;
  readonly caption?: string;
  readonly label: string;
  readonly children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (follow.current && panel.current) panel.current.scrollTop = panel.current.scrollHeight;
  });
  return (
    <section
      ref={panel}
      id={id}
      className="pt-panel"
      aria-label={caption ?? label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: 限高滚动区需要能用键盘滚动。
      tabIndex={0}
      onScroll={(event) => {
        const area = event.currentTarget;
        follow.current = area.scrollHeight - area.scrollTop - area.clientHeight < 40;
      }}
    >
      {caption !== undefined && <p className="pt-caption">{caption}</p>}
      {children}
    </section>
  );
}

function TimelineRow({
  row,
  hidden,
  isNew,
  onOpenChange,
  open,
}: {
  readonly row: TimelineRowView;
  readonly hidden: boolean;
  readonly isNew: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { t } = useWorkspaceCopy();
  const panelId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const node = row.milestone !== undefined;
  const long = (row.milestone?.length ?? 0) > LONG_MILESTONE_LENGTH;
  const expandable = row.panel !== undefined || long;
  const kind = node ? "node" : row.live ? "live" : "done";
  const toggle = () => {
    if (!open) row.onOpen?.();
    onOpenChange(!open);
  };
  const content = (
    <>
      <span className="pt-marker" aria-hidden="true">
        {kind === "done" && <Check size={13} />}
      </span>
      {node ? (
        <span className="pt-node-text">{row.milestone}</span>
      ) : row.live ? (
        <RollingLine ticker={row.ticker} fallback={t("processingEllipsis")} />
      ) : (
        <span className="pt-label">{row.label}</span>
      )}
      {expandable && <ChevronRight className="pt-chevron" size={14} aria-hidden="true" />}
    </>
  );
  return (
    <li
      className={`pt-row${isNew ? " is-new" : ""}`}
      data-kind={kind}
      hidden={hidden}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        onOpenChange(false);
        button.current?.focus();
      }}
    >
      {expandable ? (
        <button
          ref={button}
          type="button"
          className="pt-line"
          aria-expanded={open}
          {...(open && row.panel !== undefined ? { "aria-controls": panelId } : {})}
          {...(kind === "live"
            ? {
                "aria-label": `${open ? t("hideProcess") : t("viewProcess")}, ${t("processInProgress")}`,
              }
            : {})}
          onClick={toggle}
        >
          {content}
        </button>
      ) : (
        <div className="pt-line">{content}</div>
      )}
      {open && row.panel !== undefined && (
        <ProcessPanel
          id={panelId}
          label={t("processDetails")}
          {...(node ? { caption: t("processBeforeMilestone") } : {})}
        >
          {row.panel()}
        </ProcessPanel>
      )}
    </li>
  );
}

/** 一段连续的时间轴。节点到达时沿用滚动行的 key，已展开的行保持展开。 */
export function ProcessTimeline({
  rows,
  settled,
}: {
  readonly rows: readonly TimelineRowView[];
  readonly settled: boolean;
}) {
  const { t } = useWorkspaceCopy();
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set());
  const [showEarlier, setShowEarlier] = useState(false);
  const nodes = rows.filter((row) => row.milestone !== undefined);
  // 挂载时就有的节点不做入场动效，也不重复播报。
  const initial = useRef<ReadonlySet<string>>(undefined);
  initial.current ??= new Set(nodes.map((row) => row.key));
  const arrived = nodes.filter((row) => !initial.current?.has(row.key));
  const folded =
    nodes.length > MILESTONE_FOLD_THRESHOLD
      ? new Set(nodes.slice(0, -MILESTONES_SHOWN).map((row) => row.key))
      : undefined;
  return (
    <div className="process-timeline" data-state={settled ? "done" : "running"}>
      <ol data-nodes={nodes.length > 0}>
        {folded !== undefined && (
          <li className="pt-row pt-earlier" data-kind="earlier">
            <button
              type="button"
              className="pt-line"
              aria-expanded={showEarlier}
              onClick={() => setShowEarlier((value) => !value)}
            >
              <span className="pt-marker" aria-hidden="true" />
              <span className="pt-label">
                {showEarlier ? t("hideEarlierMilestones") : t("earlierMilestones")}
              </span>
              <ChevronRight className="pt-chevron" size={14} aria-hidden="true" />
            </button>
          </li>
        )}
        {rows.map((row) => (
          <TimelineRow
            key={row.key}
            row={row}
            open={openRows.has(row.key)}
            hidden={!showEarlier && folded?.has(row.key) === true && !openRows.has(row.key)}
            isNew={row.milestone !== undefined && !initial.current?.has(row.key)}
            onOpenChange={(open) =>
              setOpenRows((current) => {
                const next = new Set(current);
                if (open) next.add(row.key);
                else next.delete(row.key);
                return next;
              })
            }
          />
        ))}
      </ol>
      <span className="sr-only" aria-live="polite">
        {arrived.at(-1)?.milestone ?? ""}
      </span>
    </div>
  );
}
