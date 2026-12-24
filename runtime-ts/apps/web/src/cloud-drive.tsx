import type { UiLocale } from "@hoox/ui-theme/locale";
import { message, type Translate, useWorkspaceCopy, type Message } from "./i18n/copy.js";
import { FileTypeIcon } from "./file-type-icon.js";
import { ChevronDown, ChevronRight, Download, LoaderCircle, Plus, Search, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { apiErrorCopy, type HistoryFile, type HistoryFilePage, type RuntimeApi } from "./api.js";
import { downloadResolvedUrl } from "./download.js";
import { MAX_ATTACHMENTS_PER_INPUT } from "@hoox/protocol/upload-limits";
import { formatArtifactSize, formatArtifactType, formatDateTime } from "./workspace-view.js";

export type CloudDriveApi = Pick<RuntimeApi, "listHistoryFiles" | "downloadHistoryFile">;

export type TeamCloudDriveSource = Readonly<{
  readonly id: string;
  readonly name: string;
  readonly api: CloudDriveApi;
  readonly selectable?: boolean;
}>;

type CloudDriveSearchScope = "all" | "personal" | "teams" | `team:${string}`;

type CloudDriveSearchSource = Readonly<{
  readonly id: string;
  readonly name: string;
  readonly api: CloudDriveApi;
  readonly onSelectFile?: (file: HistoryFile) => void;
}>;

const DIALOG_FOCUSABLE_SELECTOR =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

function isTopmostModal(dialog: HTMLElement | null): boolean {
  if (dialog === null) return false;
  const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
  const topmost = dialogs.item(dialogs.length - 1);
  return topmost === null || topmost === dialog;
}

function handleEscapeClose(
  event: Pick<KeyboardEvent, "key" | "defaultPrevented" | "preventDefault" | "stopPropagation">,
  isComposing: boolean,
  dialog: HTMLElement | null,
  onClose: () => void,
): boolean {
  if (event.key !== "Escape" || event.defaultPrevented || isComposing || !isTopmostModal(dialog)) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  onClose();
  return true;
}

export function CloudDriveDialog({
  api,
  teams = [],
  selectedTeamId,
  selectedFiles = [],
  attachmentSlotsFull = false,
  onSelectFile: addFile,
  onSelectTeamFile: addTeamFile,
  onSwitchTeam,
  onClose,
}: {
  readonly api: CloudDriveApi;
  readonly teams?: readonly TeamCloudDriveSource[];
  readonly selectedTeamId?: string;
  readonly selectedFiles?: readonly HistoryFile[];
  /** 输入框附件已达单条消息上限。 */
  readonly attachmentSlotsFull?: boolean;
  readonly onSelectFile?: (file: HistoryFile) => void;
  readonly onSelectTeamFile?: (teamId: string, file: HistoryFile) => void;
  readonly onSwitchTeam?: (teamId: string) => void;
  readonly onClose: () => void;
}) {
  const { t } = useWorkspaceCopy();
  const [activeTab, setActiveTab] = useState<"personal" | "team">("personal");
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [searchScope, setSearchScope] = useState<CloudDriveSearchScope>("all");
  const dialogRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [rejected, setRejected] = useState(false);
  const slotsFullRef = useRef(attachmentSlotsFull);
  slotsFullRef.current = attachmentSlotsFull;
  // 满额时点「添加」要说明原因，不能没有反应。
  const onSelectFile = useMemo(
    () =>
      addFile === undefined
        ? undefined
        : (file: HistoryFile) => {
            setRejected(slotsFullRef.current);
            if (!slotsFullRef.current) addFile(file);
          },
    [addFile],
  );
  const onSelectTeamFile = useMemo(
    () =>
      addTeamFile === undefined
        ? undefined
        : (teamId: string, file: HistoryFile) => {
            setRejected(slotsFullRef.current);
            if (!slotsFullRef.current) addTeamFile(teamId, file);
          },
    [addTeamFile],
  );

  useEffect(() => {
    const previousFocus = document.activeElement;
    dialogRef.current?.focus();
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, []);

  useEffect(() => {
    const closeIfTopmost = (event: KeyboardEvent) =>
      handleEscapeClose(event, event.isComposing, dialogRef.current, onCloseRef.current);
    const handleDocumentCapture = (event: KeyboardEvent) => {
      // 对话框内部子控件的 Escape 交由其自身和冒泡链路优先处理，确保输入法或嵌套层先关闭。
      if (
        event.target instanceof Node &&
        dialogRef.current?.contains(event.target) &&
        event.target !== dialogRef.current
      ) {
        return;
      }
      closeIfTopmost(event);
    };
    document.addEventListener("keydown", handleDocumentCapture, true);
    window.addEventListener("keydown", closeIfTopmost);
    return () => {
      document.removeEventListener("keydown", handleDocumentCapture, true);
      window.removeEventListener("keydown", closeIfTopmost);
    };
  }, []);

  const hasTeams = teams.length > 0;
  const selectedTeam = teams.find((team) => team.id === selectedTeamId) ?? teams[0];
  const searchSources = useMemo<readonly CloudDriveSearchSource[]>(
    () => [
      {
        id: "personal",
        name: "",
        api,
        ...(onSelectFile === undefined ? {} : { onSelectFile }),
      },
      ...teams.map((team) => ({
        id: `team:${team.id}`,
        name: team.name,
        api: team.api,
        ...(team.selectable !== true || onSelectTeamFile === undefined
          ? {}
          : { onSelectFile: (file: HistoryFile) => onSelectTeamFile(team.id, file) }),
      })),
    ],
    [api, onSelectFile, onSelectTeamFile, teams],
  );
  const scopedSearchSources = useMemo(() => {
    if (searchScope === "all") return searchSources;
    if (searchScope === "personal")
      return searchSources.filter((source) => source.id === "personal");
    if (searchScope === "teams") return searchSources.filter((source) => source.id !== "personal");
    return searchSources.filter((source) => source.id === searchScope);
  }, [searchScope, searchSources]);

  const selectTab = (tab: "personal" | "team") => {
    setActiveTab(tab);
    setQuery("");
    setSubmittedQuery("");
  };

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (
      handleEscapeClose(event, event.nativeEvent.isComposing, dialogRef.current, onCloseRef.current)
    ) {
      return;
    }
    if (event.key !== "Tab") return;
    const controls = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR),
    ];
    if (controls.length === 0) {
      event.preventDefault();
      return;
    }
    const first = controls[0];
    const last = controls.at(-1);
    if (
      event.shiftKey &&
      (document.activeElement === first ||
        document.activeElement === event.currentTarget ||
        !event.currentTarget.contains(document.activeElement))
    ) {
      event.preventDefault();
      last?.focus();
    } else if (
      !event.shiftKey &&
      (document.activeElement === last || !event.currentTarget.contains(document.activeElement))
    ) {
      event.preventDefault();
      first?.focus();
    }
  };

  return (
    <div className="skill-center-backdrop">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="skill-center-dialog cloud-drive-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cloud-drive-title"
        onKeyDown={handleDialogKeyDown}
      >
        <header className="skill-center-header">
          <div>
            <h2 id="cloud-drive-title">{t("drive")}</h2>
            <p>{hasTeams ? t("allDrivesDescription") : t("personalDriveDescription")}</p>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label={t("closeDrive")}
          >
            <X size={18} />
          </button>
        </header>
        <form
          className={`cloud-drive-global-search${hasTeams ? "" : " is-personal-only"}`}
          onSubmit={(event) => {
            event.preventDefault();
            setSubmittedQuery(query.trim());
          }}
        >
          <div className="cloud-drive-search-query">
            <Search size={17} aria-hidden="true" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={hasTeams ? t("searchPersonalAndTeamFiles") : t("searchPersonalFiles")}
              aria-label={hasTeams ? t("searchPersonalAndTeamFiles") : t("searchPersonalFiles")}
            />
            <button type="submit">{t("search")}</button>
          </div>
          {hasTeams && (
            <label className="cloud-drive-search-scope">
              <span>{t("searchScope")}</span>
              <select
                value={searchScope}
                aria-label={t("searchScope")}
                onChange={(event) => setSearchScope(event.target.value as CloudDriveSearchScope)}
              >
                <option value="all">{t("allWorkspaces")}</option>
                <option value="personal">{t("personalDriveOnly")}</option>
                <option value="teams">{t("allTeams")}</option>
                {teams.map((team) => (
                  <option key={team.id} value={`team:${team.id}`}>
                    {team.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </form>
        {hasTeams && (
          <div className="cloud-drive-tabs" role="tablist" aria-label={t("driveWorkspaces")}>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "personal" && !submittedQuery}
              className={activeTab === "personal" && !submittedQuery ? "is-active" : undefined}
              onClick={() => selectTab("personal")}
            >
              {t("personalDrive")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "team" && !submittedQuery}
              className={activeTab === "team" && !submittedQuery ? "is-active" : undefined}
              onClick={() => selectTab("team")}
            >
              {t("teamDrive")}
            </button>
            {submittedQuery && <span>{t("searchResultsFor", submittedQuery)}</span>}
          </div>
        )}
        {rejected && attachmentSlotsFull && (
          <div className="composer-rejected cloud-drive-rejected" role="alert">
            <p>{t("attachmentCountExceeded", MAX_ATTACHMENTS_PER_INPUT, 1)}</p>
          </div>
        )}
        <div className="cloud-drive-content">
          {submittedQuery ? (
            <CloudDriveSearchResults
              query={submittedQuery}
              sources={scopedSearchSources}
              selectedFiles={selectedFiles}
            />
          ) : activeTab === "personal" || selectedTeam === undefined ? (
            <CloudDrivePanel
              api={api}
              showSearch={false}
              ariaLabel={t("personalDriveHistory")}
              selectedFiles={selectedFiles}
              {...(onSelectFile === undefined ? {} : { onSelectFile })}
            />
          ) : (
            <section className="cloud-drive-team-view">
              <label className="cloud-drive-team-selector">
                <span>{t("currentTeam")}</span>
                <select
                  value={selectedTeam.id}
                  aria-label={t("selectTeam")}
                  onChange={(event) => onSwitchTeam?.(event.target.value)}
                >
                  {teams.map((team) => (
                    <option key={team.id} value={team.id}>
                      {team.name}
                    </option>
                  ))}
                </select>
              </label>
              <CloudDrivePanel
                api={selectedTeam.api}
                showSearch={false}
                ariaLabel={t("namedDriveHistory", selectedTeam.name)}
                selectedFiles={selectedFiles}
                {...(selectedTeam.selectable !== true || onSelectTeamFile === undefined
                  ? {}
                  : {
                      onSelectFile: (file: HistoryFile) => onSelectTeamFile(selectedTeam.id, file),
                    })}
              />
            </section>
          )}
        </div>
      </section>
    </div>
  );
}

export function CloudDrivePanel({
  api,
  selectedFiles = [],
  onSelectFile,
  showSearch = true,
  ariaLabel,
}: {
  readonly api: CloudDriveApi;
  readonly selectedFiles?: readonly HistoryFile[];
  readonly onSelectFile?: (file: HistoryFile) => void;
  readonly showSearch?: boolean;
  readonly ariaLabel?: string;
}) {
  const { t, text, locale } = useWorkspaceCopy();
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [page, setPage] = useState<HistoryFilePage>();
  const [tasks, setTasks] = useState<HistoryFilePage["items"]>([]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<Message>();

  const load = useCallback(
    async (options: Parameters<CloudDriveApi["listHistoryFiles"]>[0], append: boolean) => {
      append ? setLoadingMore(true) : setLoading(true);
      setError(undefined);
      try {
        const incoming = await api.listHistoryFiles({ ...options, limit: 24 });
        setPage(incoming);
        setTasks((current) => (append ? mergeTasks(current, incoming.items) : incoming.items));
        if (!append) setExpanded(new Set(incoming.items.slice(0, 1).map((task) => task.threadId)));
      } catch (reason) {
        setError(apiErrorCopy(reason, "fileHistoryUnavailable"));
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void load({ query: submittedQuery }, false);
  }, [load, submittedQuery]);

  const groups = useMemo(() => groupTasksByMonth(tasks), [tasks]);
  const selected = useMemo(
    () => new Set(selectedFiles.map((file) => historyFileKey(file))),
    [selectedFiles],
  );

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    setSubmittedQuery(query.trim());
  };

  const loadMore = () => {
    if (page?.next !== undefined) {
      void load(
        {
          query: submittedQuery,
          ...page.range,
          before: page.next,
        },
        true,
      );
      return;
    }
    if (page?.hasOlder && page.range.activeAfter !== undefined) {
      void load({ query: submittedQuery, activeBefore: page.range.activeAfter }, true);
    }
  };

  const canLoadMore =
    page?.next !== undefined || (page?.hasOlder && page.range.activeAfter !== undefined);

  return (
    <section className="cloud-drive-panel" aria-label={ariaLabel ?? t("driveHistory")}>
      {showSearch && (
        <form className="skill-search cloud-drive-search" onSubmit={submitSearch}>
          <Search size={17} aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("searchTasksOrFiles")}
            aria-label={t("searchFileHistory")}
          />
          <button type="submit">{t("search")}</button>
        </form>
      )}
      <div className="cloud-drive-summary">
        <span>
          {page?.range.activeBefore === undefined ? t("recentTaskWindow") : t("browsingOlderTasks")}
        </span>
        <span>
          {t(
            "fileCount",
            tasks.reduce((sum, task) => sum + task.files.length, 0),
          )}
        </span>
      </div>
      {error !== undefined && (
        <div className="skill-center-error" role="alert">
          {text(error)}
        </div>
      )}
      <div className="cloud-drive-list">
        {loading ? (
          <div className="skill-center-empty">
            <LoaderCircle className="spin" size={20} />
            {t("loadingFileHistory")}
          </div>
        ) : tasks.length === 0 ? (
          <div className="skill-center-empty">
            <div>
              <div>{submittedQuery ? t("noMatchingHistoryFiles") : t("noRecentFiles")}</div>
              {!submittedQuery && error === undefined && <small>{t("missingFileHint")}</small>}
            </div>
          </div>
        ) : (
          groups.map((group) => (
            <section className="cloud-drive-month" key={group.key}>
              <h3>{monthLabel(group.key, locale, t)}</h3>
              {group.tasks.map((task) => {
                const isExpanded = expanded.has(task.threadId);
                return (
                  <article className="cloud-task" key={task.threadId}>
                    <button
                      type="button"
                      className="cloud-task-header"
                      aria-expanded={isExpanded}
                      onClick={() => setExpanded(toggleSet(expanded, task.threadId))}
                    >
                      {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                      <span>
                        <strong>{task.name}</strong>
                        <small>
                          {t("datedFileCount", formatDate(task.lastFileAt, locale), task.fileCount)}
                        </small>
                      </span>
                    </button>
                    {isExpanded && (
                      <ul className="cloud-file-list">
                        {task.files.map((file) => {
                          const isSelected = selected.has(historyFileKey(file));
                          return (
                            <li key={historyFileKey(file)}>
                              <FileTypeIcon name={file.entryName} mediaType={file.mediaType} />
                              <span className="cloud-file-meta">
                                <strong>
                                  <button
                                    type="button"
                                    className="cloud-file-name"
                                    title={t("downloadNamedFile", file.entryName)}
                                    onClick={() =>
                                      void downloadResolvedUrl(() =>
                                        api.downloadHistoryFile(file),
                                      ).catch(() => setError(message("downloadHistoryFileError")))
                                    }
                                  >
                                    {file.entryName}
                                  </button>
                                </strong>
                                <small>
                                  {formatArtifactType(file.mediaType, file.entryName, t)} ·{" "}
                                  {formatArtifactSize(file.sizeBytes, locale)}
                                  {" · "}
                                  <time dateTime={file.attachedAt}>
                                    {formatDateTime(file.attachedAt, locale)}
                                  </time>
                                </small>
                              </span>
                              <button
                                type="button"
                                className="cloud-file-action"
                                aria-label={t("downloadNamedFile", file.entryName)}
                                onClick={() =>
                                  void downloadResolvedUrl(() =>
                                    api.downloadHistoryFile(file),
                                  ).catch(() => setError(message("downloadHistoryFileError")))
                                }
                              >
                                <Download size={15} />
                              </button>
                              {onSelectFile !== undefined && (
                                <button
                                  type="button"
                                  className="cloud-file-action is-primary"
                                  aria-label={t("addNamedFileToComposer", file.entryName)}
                                  disabled={isSelected}
                                  onClick={() => onSelectFile(file)}
                                >
                                  <Plus size={15} />
                                  {isSelected ? t("added") : t("add")}
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </article>
                );
              })}
            </section>
          ))
        )}
      </div>
      {canLoadMore && (
        <button
          type="button"
          className="cloud-drive-more"
          disabled={loadingMore}
          onClick={loadMore}
        >
          {loadingMore ? t("loading") : page?.next !== undefined ? t("moreTasks") : t("olderTasks")}
        </button>
      )}
    </section>
  );
}

function searchSourceName(source: CloudDriveSearchSource, t: Translate): string {
  return source.id === "personal" ? t("personalDrive") : t("namedDrive", source.name);
}

function CloudDriveSearchResults({
  query,
  sources,
  selectedFiles,
}: {
  readonly query: string;
  readonly sources: readonly CloudDriveSearchSource[];
  readonly selectedFiles: readonly HistoryFile[];
}) {
  const { t, locale } = useWorkspaceCopy();
  const [results, setResults] = useState<
    readonly Readonly<{
      readonly source: CloudDriveSearchSource;
      readonly page?: HistoryFilePage;
      readonly error?: Message;
    }>[]
  >([]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const requestVersionRef = useRef(0);
  const tasks = useMemo(
    () =>
      results
        .flatMap((result) =>
          (result.page?.items ?? []).map((task) => ({ source: result.source, task })),
        )
        .sort((left, right) => right.task.lastFileAt.localeCompare(left.task.lastFileAt)),
    [results],
  );
  const groups = useMemo(() => {
    const byMonth = new Map<string, typeof tasks>();
    for (const task of tasks) {
      const key = task.task.lastFileAt.slice(0, 7);
      byMonth.set(key, [...(byMonth.get(key) ?? []), task]);
    }
    return [...byMonth.entries()].map(([key, items]) => ({
      key,

      tasks: items,
    }));
  }, [tasks]);
  const selected = useMemo(
    () => new Set(selectedFiles.map((file) => historyFileKey(file))),
    [selectedFiles],
  );

  useEffect(() => {
    let stopped = false;
    const requestVersion = ++requestVersionRef.current;
    setLoading(true);
    setLoadingMore(false);
    setResults([]);
    setExpanded(new Set());
    void Promise.all(
      sources.map(async (source) => {
        try {
          return {
            source,
            page: await source.api.listHistoryFiles({ query, limit: 24 }),
          };
        } catch (reason) {
          return {
            source,
            error: apiErrorCopy(reason, "searchUnavailable"),
          };
        }
      }),
    ).then((incoming) => {
      if (stopped || requestVersionRef.current !== requestVersion) return;
      setResults(incoming);
      setExpanded(
        new Set(
          incoming
            .flatMap((result) =>
              (result.page?.items ?? [])
                .slice(0, 1)
                .map((task) => `${result.source.id}:${task.threadId}`),
            )
            .slice(0, 3),
        ),
      );
      setLoading(false);
    });
    return () => {
      stopped = true;
    };
  }, [query, sources]);

  if (sources.length === 0) {
    return <div className="skill-center-empty">{t("noSearchableWorkspaces")}</div>;
  }
  const failed = results.filter((result) => result.error !== undefined);
  const fileCount = tasks.reduce((sum, item) => sum + item.task.files.length, 0);
  const canLoadMore = results.some(
    (result) =>
      result.page?.next !== undefined ||
      (result.page?.hasOlder === true && result.page.range.activeAfter !== undefined),
  );
  const loadMore = async () => {
    if (loadingMore) return;
    const requestVersion = requestVersionRef.current;
    setLoadingMore(true);
    const incoming = await Promise.all(
      results.map(async (result) => {
        const current = result.page;
        if (current === undefined) return result;
        const options =
          current.next !== undefined
            ? { query, ...current.range, before: current.next, limit: 24 }
            : current.hasOlder && current.range.activeAfter !== undefined
              ? { query, activeBefore: current.range.activeAfter, limit: 24 }
              : undefined;
        if (options === undefined) return result;
        try {
          const nextPage = await result.source.api.listHistoryFiles(options);
          return {
            source: result.source,
            page: {
              ...nextPage,
              items: mergeTasks(current.items, nextPage.items),
            },
          };
        } catch (reason) {
          return {
            ...result,
            error: apiErrorCopy(reason, "moreSearchResultsError"),
          };
        }
      }),
    );
    if (requestVersionRef.current === requestVersion) {
      setResults(incoming);
      setLoadingMore(false);
    }
  };
  return (
    <section className="cloud-drive-search-results" aria-label={t("crossWorkspaceSearchResults")}>
      <div className="cloud-drive-search-summary">
        <span>{t("searchedWorkspaceCount", sources.length)}</span>
        <span>{t("fileCount", fileCount)}</span>
      </div>
      {failed.length > 0 && (
        <div className="skill-center-error" role="alert">
          {failed
            .map(({ source }) => searchSourceName(source, t))
            .join(locale === "zh-CN" ? "、" : ", ")}
          {t("partialSearchError")}
        </div>
      )}
      <div className="cloud-drive-search-list">
        {loading ? (
          <div className="skill-center-empty">
            <LoaderCircle className="spin" size={20} />
            {t("searchingFiles")}
          </div>
        ) : tasks.length === 0 ? (
          <div className="skill-center-empty">{t("noMatchingFilesInScope")}</div>
        ) : (
          groups.map((group) => (
            <section className="cloud-drive-month" key={group.key}>
              <h3>{monthLabel(group.key, locale, t)}</h3>
              {group.tasks.map(({ source, task }) => {
                const taskKey = `${source.id}:${task.threadId}`;
                const isExpanded = expanded.has(taskKey);
                return (
                  <article className="cloud-task" key={taskKey}>
                    <button
                      type="button"
                      className="cloud-task-header"
                      aria-expanded={isExpanded}
                      onClick={() => setExpanded(toggleSet(expanded, taskKey))}
                    >
                      {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                      <span>
                        <strong>{task.name}</strong>
                        <small>
                          {t(
                            "scopedDatedFileCount",
                            searchSourceName(source, t),
                            formatDate(task.lastFileAt, locale),
                            task.fileCount,
                          )}
                        </small>
                      </span>
                    </button>
                    {isExpanded && (
                      <ul className="cloud-file-list">
                        {task.files.map((file) => {
                          const isSelected = selected.has(historyFileKey(file));
                          return (
                            <li key={`${source.id}:${historyFileKey(file)}`}>
                              <FileTypeIcon name={file.entryName} mediaType={file.mediaType} />
                              <span className="cloud-file-meta">
                                <strong>
                                  <button
                                    type="button"
                                    className="cloud-file-name"
                                    title={t(
                                      "downloadWorkspaceFile",
                                      searchSourceName(source, t),
                                      file.entryName,
                                    )}
                                    onClick={() =>
                                      void downloadResolvedUrl(() =>
                                        source.api.downloadHistoryFile(file),
                                      )
                                    }
                                  >
                                    {file.entryName}
                                  </button>
                                </strong>
                                <small>
                                  {formatArtifactType(file.mediaType, file.entryName, t)} ·{" "}
                                  {formatArtifactSize(file.sizeBytes, locale)}
                                  {" · "}
                                  <time dateTime={file.attachedAt}>
                                    {formatDateTime(file.attachedAt, locale)}
                                  </time>
                                </small>
                              </span>
                              <button
                                type="button"
                                className="cloud-file-action"
                                aria-label={t(
                                  "downloadWorkspaceFile",
                                  searchSourceName(source, t),
                                  file.entryName,
                                )}
                                onClick={() =>
                                  void downloadResolvedUrl(() =>
                                    source.api.downloadHistoryFile(file),
                                  )
                                }
                              >
                                <Download size={15} />
                              </button>
                              {source.onSelectFile !== undefined && (
                                <button
                                  type="button"
                                  className="cloud-file-action is-primary"
                                  aria-label={t(
                                    "addWorkspaceFileToComposer",
                                    searchSourceName(source, t),
                                    file.entryName,
                                  )}
                                  disabled={isSelected}
                                  onClick={() => source.onSelectFile?.(file)}
                                >
                                  <Plus size={15} />
                                  {isSelected ? t("added") : t("add")}
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </article>
                );
              })}
            </section>
          ))
        )}
      </div>
      {canLoadMore && (
        <button
          type="button"
          className="cloud-drive-more"
          disabled={loadingMore}
          onClick={() => void loadMore()}
        >
          {loadingMore ? t("loading") : t("moreSearchResults")}
        </button>
      )}
    </section>
  );
}

export function historyFileKey(file: Pick<HistoryFile, "resourceId" | "versionId">): string {
  return `${file.resourceId}\0${file.versionId}`;
}

function mergeTasks(
  current: HistoryFilePage["items"],
  incoming: HistoryFilePage["items"],
): HistoryFilePage["items"] {
  const byId = new Map(current.map((task) => [task.threadId, task]));
  for (const task of incoming) byId.set(task.threadId, task);
  return [...byId.values()].sort((left, right) => right.lastFileAt.localeCompare(left.lastFileAt));
}

function toggleSet(current: ReadonlySet<string>, value: string): ReadonlySet<string> {
  const next = new Set(current);
  next.has(value) ? next.delete(value) : next.add(value);
  return next;
}

function groupTasksByMonth(tasks: HistoryFilePage["items"]) {
  const groups = new Map<string, HistoryFilePage["items"]>();
  for (const task of tasks) {
    const key = task.lastFileAt.slice(0, 7);
    groups.set(key, [...(groups.get(key) ?? []), task]);
  }
  return [...groups.entries()].map(([key, items]) => ({
    key,

    tasks: items,
  }));
}

function monthLabel(key: string, locale: UiLocale, t: Translate): string {
  if (locale === "zh-CN") {
    const [year, month] = key.split("-");
    return t("monthAndYear", year, Number(month));
  }
  return new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${key}-01T00:00:00Z`));
}

function formatDate(value: string, locale: UiLocale): string {
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(
    new Date(value),
  );
}
