import type { UiLocale } from "@hoox/ui-theme/locale";
import { message, type Translate, useWorkspaceCopy, type Message } from "./i18n/copy.js";
import { CalendarClock, LoaderCircle, Pause, Play, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  apiErrorCopy,
  type CreateScheduledTaskInput,
  type RuntimeApi,
  type ScheduledTask,
  type Thread,
  type UpdateScheduledTaskInput,
} from "./api.js";

export type AutomationCenterApi = Pick<
  RuntimeApi,
  "listScheduledTasks" | "createScheduledTask" | "updateScheduledTask"
>;

export interface AutomationCenterDialogProps {
  readonly api: AutomationCenterApi;
  readonly threads: readonly Thread[];
  readonly initialThreadId?: string;
  readonly onClose: () => void;
}

function localDateTime(date: Date): string {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function scheduleText(task: ScheduledTask, t: Translate, locale: UiLocale): string {
  const next =
    task.nextRunAt === undefined
      ? t("noUpcomingRuns")
      : new Date(task.nextRunAt).toLocaleString(locale);
  if (task.rrule === undefined) return next;
  const match = /^FREQ=(MINUTELY|HOURLY|DAILY);INTERVAL=(\d+)$/u.exec(task.rrule);
  if (match === null) return `${next} · ${task.rrule}`;
  const period = match[1] === "MINUTELY" ? "minutes" : match[1] === "HOURLY" ? "hours" : "days";
  return t("recurringSchedule", next, t(period, Number(match[2])));
}

export function AutomationCenterDialog({
  api,
  threads,
  initialThreadId,
  onClose,
}: AutomationCenterDialogProps) {
  const { t, text, locale } = useWorkspaceCopy();
  const activeThreads = useMemo(
    () => threads.filter((thread) => thread.status === "active"),
    [threads],
  );
  const [tasks, setTasks] = useState<readonly ScheduledTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [mutating, setMutating] = useState<string>();
  const [error, setError] = useState<Message>();
  const [name, setName] = useState("");
  const [instruction, setInstruction] = useState("");
  const [threadId, setThreadId] = useState(initialThreadId ?? activeThreads[0]?.id ?? "");
  const [firstRunAt, setFirstRunAt] = useState(localDateTime(new Date(Date.now() + 3_600_000)));
  const [repeat, setRepeat] = useState<"none" | "hourly" | "daily">("none");

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      setTasks(await api.listScheduledTasks());
    } catch (reason) {
      setError(apiErrorCopy(reason, "scheduledTasksUnavailable"));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (threadId === "") {
      setError(message("selectExistingTask"));
      return;
    }
    setMutating("create");
    setError(undefined);
    const input: CreateScheduledTaskInput = {
      targetThreadId: threadId,
      name,
      instruction,
      firstRunAt: new Date(firstRunAt).toISOString(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      ...(repeat === "none"
        ? {}
        : { rrule: repeat === "hourly" ? "FREQ=HOURLY;INTERVAL=1" : "FREQ=DAILY;INTERVAL=1" }),
    };
    try {
      const created = await api.createScheduledTask(input);
      setTasks((current) => [created, ...current]);
      setName("");
      setInstruction("");
    } catch (reason) {
      setError(apiErrorCopy(reason, "createScheduledTaskError"));
    } finally {
      setMutating(undefined);
    }
  };

  const mutate = async (task: ScheduledTask, input: UpdateScheduledTaskInput) => {
    setMutating(task.id);
    setError(undefined);
    try {
      const updated = await api.updateScheduledTask(task.id, input);
      setTasks((current) =>
        input.action === "delete"
          ? current.filter((item) => item.id !== task.id)
          : current.map((item) => (item.id === task.id ? updated : item)),
      );
    } catch (reason) {
      setError(apiErrorCopy(reason, "updateScheduledTaskError"));
    } finally {
      setMutating(undefined);
    }
  };

  return (
    <div className="skill-center-backdrop automation-center-backdrop">
      <section
        className="skill-center-dialog automation-center-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="automation-center-title"
      >
        <header className="skill-center-header">
          <div>
            <h2 id="automation-center-title">{t("scheduledTasks")}</h2>
            <p>{t("scheduledTasksDescription")}</p>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label={t("closeScheduledTasks")}
          >
            <X size={18} />
          </button>
        </header>

        <form className="automation-create-form" onSubmit={(event) => void create(event)}>
          <label>
            {t("name")}
            <input
              required
              maxLength={120}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t("scheduledTaskNameExample")}
            />
          </label>
          <label>
            {t("targetTask")}
            <select required value={threadId} onChange={(event) => setThreadId(event.target.value)}>
              <option value="">{t("chooseOption")}</option>
              {activeThreads.map((thread) => (
                <option key={thread.id} value={thread.id}>
                  {t(
                    "scheduledTaskOption",
                    // 日期在前：窄屏下拉框截断的是尾部标题。
                    new Date(thread.createdAt).toLocaleString(locale, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }),
                    thread.title,
                    thread.id,
                  )}
                </option>
              ))}
            </select>
          </label>
          <label className="automation-instruction">
            {t("scheduledTaskInstructions")}
            <textarea
              required
              maxLength={16_384}
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
              placeholder={t("scheduledTaskInstructionsPlaceholder")}
            />
          </label>
          <label>
            {t("firstRun")}
            <input
              required
              type="datetime-local"
              value={firstRunAt}
              onChange={(event) => setFirstRunAt(event.target.value)}
            />
          </label>
          <label>
            {t("repeat")}
            <select
              value={repeat}
              onChange={(event) => setRepeat(event.target.value as typeof repeat)}
            >
              <option value="none">{t("once")}</option>
              <option value="hourly">{t("hourly")}</option>
              <option value="daily">{t("daily")}</option>
            </select>
          </label>
          <button type="submit" disabled={mutating === "create" || activeThreads.length === 0}>
            {mutating === "create" ? t("creating") : t("createScheduledTask")}
          </button>
        </form>

        {error !== undefined && (
          <div className="skill-center-error" role="alert">
            {text(error)}
          </div>
        )}
        <div className="automation-list">
          {loading ? (
            <div className="skill-center-empty">
              <LoaderCircle className="spin" size={20} />
              {t("loadingScheduledTasks")}
            </div>
          ) : tasks.length === 0 ? (
            <div className="skill-center-empty">
              <CalendarClock size={20} />
              {t("noScheduledTasks")}
            </div>
          ) : (
            tasks.map((task) => (
              <article className="automation-card" key={task.id}>
                <div>
                  <div className="automation-card-title">
                    <h3>{task.name}</h3>
                    <span data-status={task.executing ? "active" : task.status}>
                      {task.executing
                        ? t("running")
                        : task.status === "active"
                          ? t("scheduledTaskEnabled")
                          : task.status === "paused"
                            ? t("paused")
                            : t("completed")}
                    </span>
                  </div>
                  <p>{task.instruction}</p>
                  <small>{scheduleText(task, t, locale)}</small>
                </div>
                <div className="automation-card-actions">
                  {task.status === "active" && (
                    <button
                      type="button"
                      disabled={mutating === task.id}
                      onClick={() => void mutate(task, { action: "pause" })}
                    >
                      <Pause size={15} />
                      {t("pause")}
                    </button>
                  )}
                  {task.status === "paused" && (
                    <button
                      type="button"
                      disabled={mutating === task.id}
                      onClick={() => void mutate(task, { action: "resume" })}
                    >
                      <Play size={15} />
                      {t("resume")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="danger-text"
                    disabled={mutating === task.id}
                    onClick={() => void mutate(task, { action: "delete" })}
                  >
                    <Trash2 size={15} />
                    {t("delete")}
                  </button>
                </div>
              </article>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
