import { AssistantMarkdown } from "@hoox/chat-ui/markdown";
import { UNTRUSTED_TOOL_RESULT_NOTICE } from "@hoox/protocol";
import { Checkbox, Input, Select } from "antd";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { operationDetail } from "./admin-error-message.js";
import { type AdminTranslate, localeOf, useAdminCopy } from "./i18n/copy.js";
import type { TraceStep } from "./run-trace-data.js";

export function traceDuration(value: number | undefined, t: AdminTranslate): string {
  if (value === undefined) return "";
  if (value < 1_000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1_000).toFixed(1)} s`;
  const seconds = Math.round(value / 1_000);
  return t("minutesSeconds", Math.floor(seconds / 60), seconds % 60);
}

const oneLine = (value: string) => value.replace(/\s+/gu, " ").trim().slice(0, 400);

function compact(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  const content = (value as { content?: unknown }).content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join(" ");
    if (text) return text;
  }
  return JSON.stringify(value);
}

// 工具结果开头给模型看的不可信提示会把结果挤出单行预览。
const UNTRUSTED_WEB_FIELDS = /^\{"trusted":false,"notice":"(?:\\.|[^"\\])*",?/u;

const resultPreview = (value: unknown) =>
  compact(value)
    .replace(`${UNTRUSTED_TOOL_RESULT_NOTICE}\n`, "")
    .replace(UNTRUSTED_WEB_FIELDS, "{");

function Chip({ step }: { readonly step: TraceStep }) {
  const { t } = useAdminCopy();
  const tone = step.isError ? "error" : step.kind;
  const label = {
    system: t("traceSystem"),
    input: t("traceUser"),
    model: t("model"),
    tool: t("tools"),
    note: t("traceNote"),
    error: t("traceError"),
  }[tone];
  return <span className={`trace-chip is-${tone}`}>{label}</span>;
}

const lanes = ["input", "model", "tool"] as const;
const maxBars = 160;
const buckets = 240;

interface Bar {
  readonly step: TraceStep;
  readonly left: number;
  readonly width: number;
  readonly isError: boolean;
  readonly isRunning: boolean;
  readonly selected: boolean;
}

/** 步骤很多时按固定格数合并，相邻格之间留缝，避免糊成一整条。 */
function laneBars(steps: readonly TraceStep[], total: number, selectedId: string | undefined) {
  const bars: Bar[] = steps.map((step) => ({
    step,
    left: Math.min(99.6, (step.offsetMs / total) * 100),
    width: step.kind === "input" ? 0 : ((step.durationMs ?? 0) / total) * 100,
    isError: step.isError,
    isRunning: step.isRunning,
    selected: step.id === selectedId,
  }));
  if (bars.length <= maxBars) return bars;
  const merged = new Map<number, Bar>();
  const size = 100 / buckets;
  for (const bar of bars) {
    const from = Math.floor(bar.left / size);
    const to = Math.min(buckets - 1, Math.floor((bar.left + bar.width) / size));
    for (let index = from; index <= to; index += 1) {
      const previous = merged.get(index);
      // 格内优先保留选中和出错的步骤。
      const keep = previous?.selected || (previous?.isError && !bar.selected) ? previous : bar;
      merged.set(index, {
        step: keep.step,
        left: index * size,
        width: size * 0.8,
        isError: bar.isError || previous?.isError === true,
        isRunning: bar.isRunning || previous?.isRunning === true,
        selected: bar.selected || previous?.selected === true,
      });
    }
  }
  return [...merged.values()];
}

export function TraceTrack({
  steps,
  durationMs,
  selectedId,
  onSelect,
}: {
  readonly steps: readonly TraceStep[];
  readonly durationMs: number;
  readonly selectedId: string | undefined;
  readonly onSelect: (id: string) => void;
}) {
  const { t } = useAdminCopy();
  const total = steps.reduce(
    (max, step) => Math.max(max, step.offsetMs + (step.durationMs ?? 0)),
    Math.max(durationMs, 1),
  );
  const names = { input: t("input"), model: t("model"), tool: t("tools") };
  return (
    <section className="trace-track" aria-label={t("traceTimeline")}>
      {lanes.map((lane) => (
        <div className="trace-lane" key={lane}>
          <span>{names[lane]}</span>
          <div className="trace-lane-bars">
            {laneBars(
              steps.filter((step) => step.kind === lane),
              total,
              selectedId,
            ).map((bar) => (
              <button
                type="button"
                // 键盘在步骤列表里走，时间轨只接指针。
                tabIndex={-1}
                key={`${bar.step.id}@${bar.left}`}
                className={`trace-bar is-${lane}${bar.isError ? " is-error" : ""}${bar.isRunning ? " is-running" : ""}${bar.selected ? " is-selected" : ""}`}
                style={{ left: `${bar.left}%`, width: `max(3px, calc(${bar.width}% - 1px))` }}
                aria-label={`${names[lane]} ${bar.step.name ?? oneLine(bar.step.text).slice(0, 40)}`}
                title={`${bar.step.name ?? names[lane]} ${traceDuration(bar.step.durationMs, t)}`}
                onClick={() => onSelect(bar.step.id)}
              />
            ))}
          </div>
        </div>
      ))}
      <div className="trace-lane trace-axis" aria-hidden="true">
        <span />
        <div className="trace-lane-bars">
          {[0, 0.25, 0.5, 0.75, 1].map((at) => (
            <i key={at} style={{ left: `${at * 100}%` }}>
              {at === 0 ? "0" : traceDuration(Math.round(total * at), t)}
            </i>
          ))}
        </div>
      </div>
    </section>
  );
}

type Row =
  | { readonly key: string; readonly height: number; readonly label: string }
  | { readonly key: string; readonly height: number; readonly step: TraceStep };

const rowHeight = 30;
const labelHeight = 26;
const overscan = 12;

export function TraceList({
  steps,
  selectedId,
  revealKey,
  jumps,
  short,
  footer,
  keepFooter,
  evidenceId,
  onSelect,
  onBrowse,
}: {
  readonly steps: readonly TraceStep[];
  readonly selectedId: string | undefined;
  /** 变化时把选中行滚进视野。 */
  readonly revealKey: string;
  /** 每次主动定位加一；目标被搜索或筛选挡住时清掉它们。 */
  readonly jumps: number;
  /** 步骤很少时每行展开多行正文。 */
  readonly short: boolean;
  readonly footer: ReactNode;
  /** 搜索和筛选时也保留列表尾部的说明。 */
  readonly keepFooter: boolean;
  readonly evidenceId: string | undefined;
  readonly onSelect: (id: string) => void;
  /** 用户自己滚动过列表。 */
  readonly onBrowse: () => void;
}) {
  const { t } = useAdminCopy();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [session, setSession] = useState<string>();
  const [view, setView] = useState({ top: 0, height: 700 });
  const scroller = useRef<HTMLDivElement>(null);
  const needle = query.trim().toLocaleLowerCase();
  const errors = steps.filter((step) => step.isError).length;
  const sessions = useMemo(() => [...new Set(steps.map((step) => step.sessionLabel))], [steps]);
  const searchText = useMemo(
    () =>
      needle
        ? new Map(
            steps.map((step) => [
              step.id,
              `${step.name ?? ""} ${step.text} ${step.errorCode ?? ""} ${JSON.stringify(step.raw ?? "")}`.toLocaleLowerCase(),
            ]),
          )
        : undefined,
    [needle, steps],
  );
  const filtering = needle !== "" || onlyErrors || session !== undefined;
  const shown = steps.filter(
    (step) =>
      (!onlyErrors || step.isError) &&
      (session === undefined || step.sessionLabel === session) &&
      (!needle || searchText?.get(step.id)?.includes(needle)),
  );
  const [seenJumps, setSeenJumps] = useState(jumps);
  if (jumps !== seenJumps) {
    setSeenJumps(jumps);
    if (!shown.some((step) => step.id === selectedId)) {
      setQuery("");
      setOnlyErrors(false);
      setSession(undefined);
    }
  }
  const sessionName = (thread: string) => (thread ? t("subtaskLabel", thread) : "");
  const rows: Row[] = [];
  let group = "";
  const multiTurn =
    new Set(
      steps
        .filter((step) => step.kind !== "system")
        .map((step) => `${step.sessionLabel}/${step.turn}`),
    ).size > 1;
  for (const step of shown) {
    const next = `${step.sessionLabel}/${step.turn}`;
    if (multiTurn && step.kind !== "system" && next !== group) {
      group = next;
      rows.push({
        key: `turn:${step.id}`,
        height: labelHeight,
        label: [sessionName(step.sessionLabel), t("traceTurn", step.turn)]
          .filter(Boolean)
          .join(" · "),
      });
    }
    for (const [index, label] of (step.milestones ?? []).entries()) {
      if (!filtering) rows.push({ key: `stage:${step.id}:${index}`, height: labelHeight, label });
    }
    rows.push({ key: step.id, height: rowHeight, step });
  }
  const offsets: number[] = [];
  let height = 0;
  for (const row of rows) {
    offsets.push(height);
    height += row.height;
  }
  let start = 0;
  let end = rows.length;
  if (!short) {
    while (start < rows.length - 1 && (offsets[start + 1] ?? 0) < view.top) start += 1;
    start = Math.max(0, start - overscan);
    end = start;
    while (end < rows.length && (offsets[end] ?? 0) < view.top + view.height) end += 1;
    end = Math.min(rows.length, end + overscan);
  }

  const reveal = () => {
    const element = scroller.current;
    const index = rows.findIndex((row) => row.key === selectedId);
    if (!element || index < 0) return;
    const top = offsets[index] ?? 0;
    const visible = element.clientHeight || view.height;
    if (top >= element.scrollTop && top + rowHeight <= element.scrollTop + visible) return;
    element.scrollTop = Math.max(0, top - visible / 2);
    setView({ top: element.scrollTop, height: visible });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在 revealKey 变化时滚动，刷新数据不移动列表。
  useLayoutEffect(reveal, [revealKey]);

  useEffect(() => {
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() =>
      setView({ top: element.scrollTop, height: element.clientHeight || 700 }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function move(event: KeyboardEvent) {
    const delta = { ArrowDown: 1, ArrowUp: -1, Home: -shown.length, End: shown.length }[event.key];
    if (delta === undefined || shown.length === 0) return;
    event.preventDefault();
    const index = shown.findIndex((step) => step.id === selectedId);
    const next = shown[Math.min(shown.length - 1, Math.max(0, index + delta))];
    if (!next) return;
    onSelect(next.id);
    const element = scroller.current;
    const at = rows.findIndex((row) => row.key === next.id);
    if (!element || at < 0) return;
    const top = offsets[at] ?? 0;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + rowHeight > element.scrollTop + element.clientHeight)
      element.scrollTop = top + rowHeight - element.clientHeight;
  }

  return (
    <section className="trace-left" aria-label={t("executionRecords")}>
      <div className="trace-tools">
        <span>{t("traceStepCount", steps.length.toLocaleString(localeOf(t)))}</span>
        <Checkbox
          checked={onlyErrors}
          disabled={errors === 0 && !onlyErrors}
          onChange={(event) => setOnlyErrors(event.target.checked)}
        >
          {t("traceOnlyErrors", errors || "").trim()}
        </Checkbox>
        {sessions.length > 1 && (
          <Select
            size="small"
            aria-label={t("traceSessions")}
            popupMatchSelectWidth={false}
            virtual={false}
            value={session ?? "*"}
            onChange={(value: string) => setSession(value === "*" ? undefined : value)}
            options={[
              { value: "*", label: t("traceAllSessions") },
              ...sessions.map((value) => ({
                value,
                label: sessionName(value) || t("traceMainSession"),
              })),
            ]}
          />
        )}
        <Input
          size="small"
          allowClear
          className="trace-search"
          aria-label={t("searchTrace")}
          placeholder={t("traceSearch")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div
        ref={scroller}
        className={`trace-list${short ? " is-short" : ""}`}
        role="listbox"
        tabIndex={0}
        aria-label={t("executionProcess")}
        aria-activedescendant={selectedId ? `${listId}-${selectedId}` : undefined}
        onKeyDown={move}
        onWheel={onBrowse}
        onPointerDown={onBrowse}
        onScroll={(event) =>
          setView({
            top: event.currentTarget.scrollTop,
            height: event.currentTarget.clientHeight || 700,
          })
        }
      >
        <div style={{ height: short ? 0 : offsets[start] }} />
        {rows.slice(start, end).map((row) =>
          "step" in row ? (
            // 键盘操作由列表容器处理。
            // biome-ignore lint/a11y/useKeyWithClickEvents: 见上。
            <div
              key={row.key}
              id={`${listId}-${row.key}`}
              role="option"
              tabIndex={-1}
              aria-selected={row.step.id === selectedId}
              data-step={row.step.id}
              className={`trace-row${row.step.id === selectedId ? " is-selected" : ""}`}
              onClick={() => onSelect(row.step.id)}
            >
              <span className="trace-row-kind">
                <Chip step={row.step} />
              </span>
              <RowBody step={row.step} />
              {row.step.id === evidenceId && (
                <span className="trace-evidence">{t("screeningEvidencePinnedBadge")}</span>
              )}
              <span className="trace-row-time">
                {row.step.isRunning ? t("traceRunning") : traceDuration(row.step.durationMs, t)}
              </span>
            </div>
          ) : (
            <div key={row.key} className="trace-label" role="presentation">
              {row.label}
            </div>
          ),
        )}
        <div style={{ height: short ? 0 : height - (offsets[end] ?? height) }} />
        {shown.length === 0 && steps.length > 0 && <p className="trace-end">{t("traceNoMatch")}</p>}
        {(!filtering || keepFooter) && <p className="trace-end">{footer}</p>}
      </div>
    </section>
  );
}

/** 试跑缺模拟值时工具没有被调用，错误码可能只在原始记录里。 */
const mockMissing = (step: TraceStep) =>
  step.isError &&
  `${step.errorCode ?? ""}${JSON.stringify(step.raw ?? "")}`.includes(
    "PLAYGROUND_MOCK_NOT_CONFIGURED",
  );

function RowBody({ step }: { readonly step: TraceStep }) {
  const { t } = useAdminCopy();
  if (step.kind === "tool") {
    return (
      <code className="trace-row-text">
        <b>{step.name}</b> {oneLine(compact(step.args))}
        {(step.isRunning || step.isError || step.result !== undefined) && (
          <span className="trace-arrow"> → </span>
        )}
        {step.isRunning ? (
          t("traceRunning")
        ) : mockMissing(step) ? (
          t("playgroundMockMissing")
        ) : step.isError ? (
          <span className="trace-bad">
            {oneLine(operationDetail(step.errorMessage ?? "", step.errorCode, t))}
          </span>
        ) : (
          oneLine(resultPreview(step.result))
        )}
      </code>
    );
  }
  const calls = step.calls?.map((call) => call.name).join("、");
  const text = step.kind === "system" ? t("traceSessionStart", step.text) : oneLine(step.text);
  return (
    <span className={`trace-row-text${step.isError ? " trace-bad" : ""}`}>
      {step.isRunning && !text ? t("traceGenerating") : text}
      {calls && !step.reply && step.text !== calls && (
        <span className="trace-row-calls">{t("traceCallNames", calls)}</span>
      )}
    </span>
  );
}

const jsonLimit = 60_000;

/** 上色只认 JSON.stringify 的固定写法；过大时不上色。 */
function Json({ value }: { readonly value: unknown }) {
  const text = useMemo(() => JSON.stringify(value, null, 2) ?? "", [value]);
  if (text.length > jsonLimit) return <pre className="trace-json">{text}</pre>;
  const parts = text.split(/("(?:\\.|[^"\\])*"(?:\s*:)?|-?\d+(?:\.\d+)?|true|false|null)/u);
  return (
    <pre className="trace-json">
      {parts.map((part, index) =>
        index % 2 === 0 ? (
          part
        ) : (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: 静态文本切片。
            key={index}
            className={
              part.startsWith('"')
                ? part.endsWith(":")
                  ? "trace-json-key"
                  : "trace-json-string"
                : "trace-json-literal"
            }
          >
            {part}
          </span>
        ),
      )}
    </pre>
  );
}

function CopyJson({ value }: { readonly value: unknown }) {
  const { t } = useAdminCopy();
  return (
    <button
      type="button"
      className="text-button trace-copy"
      onClick={() => {
        void navigator.clipboard?.writeText(JSON.stringify(value, null, 2)).catch(() => undefined);
      }}
    >
      {t("copyJson")}
    </button>
  );
}

export function TracePane({
  step,
  steps,
  runDurationMs,
  playground,
  isFinal,
  onSelect,
  failure,
  footer,
}: {
  readonly step: TraceStep | undefined;
  readonly steps: readonly TraceStep[];
  readonly runDurationMs: number;
  readonly playground: boolean;
  /** 整次运行最后的回复。 */
  readonly isFinal: boolean;
  readonly onSelect: (id: string) => void;
  /** 运行失败时出错步骤的错误码和模型失败原因。 */
  readonly failure?: ReactNode;
  readonly footer?: ReactNode;
}) {
  const { t } = useAdminCopy();
  const [chosen, setChosen] = useState<{ readonly id: string; readonly tab: string }>();
  if (!step) return <section className="trace-side">{footer}</section>;
  const tool = step.kind === "tool";
  const tabs = [
    ...(tool
      ? [
          ["args", t("traceArgs")],
          ["result", t("traceResult")],
          ["timing", t("traceTiming")],
        ]
      : [["content", t("traceContent")]]),
    ...(step.raw === undefined ? [] : [["raw", t("traceRaw")]]),
  ] as [string, string][];
  const tab = chosen?.id === step.id ? chosen.tab : tool && step.isError ? "result" : tabs[0]?.[0];
  const models = steps.filter((item) => item.kind === "model");
  const title = tool
    ? step.name
    : step.kind === "model"
      ? step.isError
        ? t("traceModelFailed")
        : isFinal
          ? t("traceLastReply")
          : t("traceModelCall", models.indexOf(step) + 1)
      : step.kind === "input"
        ? t("traceUserMessage")
        : step.kind === "system"
          ? t("traceSessionStart", step.text)
          : t("traceNote");
  const error = step.errorMessage && (
    <p className="trace-bad trace-error-text">
      {operationDetail(step.errorMessage, step.errorCode, t)}
    </p>
  );
  return (
    <section className="trace-side" aria-label={t("traceStepDetail")}>
      <header>
        <Chip step={step} />
        <strong>{title}</strong>
        <span>{step.isRunning ? t("traceRunning") : traceDuration(step.durationMs, t)}</span>
      </header>
      {tabs.length > 1 && (
        <div className="trace-tabs" role="tablist">
          {tabs.map(([key, label]) => (
            <button
              type="button"
              role="tab"
              aria-selected={key === tab}
              key={key}
              onClick={() => setChosen({ id: step.id, tab: key })}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {failure}
      <div className="trace-body">
        {playground && mockMissing(step) && <p>{t("playgroundMockMissing")}</p>}
        {tab === "raw" ? (
          <>
            <CopyJson value={step.raw} />
            <Json value={step.raw} />
          </>
        ) : tab === "args" ? (
          step.args === undefined ? (
            <p className="trace-muted">{t("traceNoArgs")}</p>
          ) : (
            <Json value={step.args} />
          )
        ) : tab === "result" ? (
          <>
            {error}
            {step.isRunning ? (
              <p className="trace-muted">{t("traceRunning")}</p>
            ) : step.result === undefined ? (
              !error && <p className="trace-muted">{t("traceNoResult")}</p>
            ) : (
              <Json value={step.result} />
            )}
          </>
        ) : tab === "timing" ? (
          <dl>
            <dt>{t("traceStart")}</dt>
            <dd>{traceDuration(step.offsetMs, t)}</dd>
            <dt>{t("duration")}</dt>
            <dd>{step.isRunning ? t("traceRunning") : traceDuration(step.durationMs, t) || "—"}</dd>
            {runDurationMs > 0 && step.durationMs !== undefined && (
              <>
                <dt>{t("traceShare")}</dt>
                <dd>{Math.min(100, Math.round((step.durationMs / runDurationMs) * 100))}%</dd>
              </>
            )}
          </dl>
        ) : step.kind === "model" ? (
          <>
            {step.thinking && (
              <details className="trace-thinking" open>
                <summary>{t("stepThinking")}</summary>
                <div>{step.thinking}</div>
              </details>
            )}
            {error}
            {step.reply ? (
              <div className="trace-reply">
                <AssistantMarkdown locale={localeOf(t)} text={step.reply} />
              </div>
            ) : (
              step.isRunning && <p className="trace-muted">{t("traceGenerating")}</p>
            )}
            {step.calls && step.calls.length > 0 && (
              <>
                <h4>{t("traceCalls", step.calls.length)}</h4>
                {step.calls.map((call) => {
                  const target = steps.find((item) => item.callId === call.callId);
                  return (
                    <button
                      type="button"
                      key={call.callId}
                      className={`trace-call${target?.isError ? " trace-bad" : ""}`}
                      disabled={!target}
                      onClick={() => target && onSelect(target.id)}
                    >
                      <code>
                        <b>{call.name}</b> {oneLine(compact(call.args))}
                      </code>
                      <span>{traceDuration(target?.durationMs, t)}</span>
                    </button>
                  );
                })}
              </>
            )}
          </>
        ) : (
          <>
            {error}
            <div className="trace-prose">{step.text}</div>
          </>
        )}
      </div>
      {footer}
    </section>
  );
}
