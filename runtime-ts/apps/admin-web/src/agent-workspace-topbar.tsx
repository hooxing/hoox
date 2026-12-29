import {
  ApiOutlined,
  CheckOutlined,
  CopyOutlined,
  DownOutlined,
  EllipsisOutlined,
  ExportOutlined,
  FileTextOutlined,
  HistoryOutlined,
  ImportOutlined,
  LeftOutlined,
  StopOutlined,
} from "@ant-design/icons";
import { Tooltip } from "antd";
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { AgentCliMenuAction } from "./agent-cli-controls.js";
import { partitionFoldableRevisions, type RevisionSummaryItem } from "./agent-harness.js";
import { AgentAvatar, formatRelativeAgentTime, VersionBadge, versionKindFor } from "./agent-ui.js";
import { AgentWorkspaceShellContext } from "./agent-workspace-shell.js";
import { useAdminCopy } from "./i18n/copy.js";

export type WorkspaceTabKey = "config" | "verify" | "runs" | "delivery";

export function AgentWorkspaceTopbar({
  agentName,
  creating = false,
  readOnly,
  isRevoked = false,
  isDirty,
  saving,
  saveDisabled,
  saveDisabledTitle,
  hasSavedVersion,
  items = [],
  onlineRevision,
  latestDraft,
  viewingRevision,
  activeTab,
  narrowChatOpen = false,
  showPlaygroundToggle = false,
  versionNotes,
  onChangeVersionNotes,
  onBack,
  backOverride,
  onSelectTab,
  onToggleNarrowChat,
  onSelectVersion,
  onOpenAllVersions,
  onSave,
  publishButton,
  onCopyId,
  cliActions = [],
  onExportYaml,
  onImportYaml,
  onDisableAgent,
  extraMoreDisabled = false,
}: {
  readonly agentName: string;
  readonly creating?: boolean | undefined;
  readonly readOnly: boolean;
  readonly isRevoked?: boolean | undefined;
  readonly isDirty: boolean;
  readonly saving: boolean;
  readonly saveDisabled: boolean;
  readonly saveDisabledTitle?: string | undefined;
  readonly hasSavedVersion: boolean;
  readonly items?: readonly RevisionSummaryItem[] | undefined;
  readonly onlineRevision?: RevisionSummaryItem | undefined;
  readonly latestDraft?: RevisionSummaryItem | undefined;
  readonly viewingRevision?: RevisionSummaryItem | undefined;
  readonly activeTab: WorkspaceTabKey;
  readonly narrowChatOpen?: boolean | undefined;
  readonly showPlaygroundToggle?: boolean | undefined;
  readonly versionNotes: string;
  readonly onChangeVersionNotes: (notes: string) => void;
  readonly onBack: () => void;
  /** 页签内的下层页替换返回按钮的去处和文字。 */
  readonly backOverride?: { readonly label: string; readonly onClick: () => void } | undefined;
  readonly onSelectTab: (tab: WorkspaceTabKey) => void;
  readonly onToggleNarrowChat?: ((open: boolean) => void) | undefined;
  readonly onSelectVersion?: ((revisionId: string) => void) | undefined;
  readonly onOpenAllVersions?: (() => void) | undefined;
  readonly onSave: () => void;
  readonly publishButton?: ReactNode;
  readonly onCopyId?: (() => void) | undefined;
  readonly cliActions?: readonly AgentCliMenuAction[] | undefined;
  readonly onExportYaml?: (() => void) | undefined;
  readonly onImportYaml?: (() => void) | undefined;
  readonly onDisableAgent?: (() => void) | undefined;
  readonly extraMoreDisabled?: boolean | undefined;
}) {
  const { t } = useAdminCopy();
  const shell = useContext(AgentWorkspaceShellContext);
  const [verMenuOpen, setVerMenuOpen] = useState(false);
  const [noteMenuOpen, setNoteMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [nameTruncated, setNameTruncated] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const nameRef = useRef<HTMLSpanElement>(null);
  const verAnchorRef = useRef<HTMLDivElement>(null);
  const verPopRef = useRef<HTMLDivElement>(null);
  const noteAnchorRef = useRef<HTMLButtonElement>(null);
  const notePopRef = useRef<HTMLDivElement>(null);
  const moreAnchorRef = useRef<HTMLButtonElement>(null);
  const morePopRef = useRef<HTMLDivElement>(null);
  const [verCoords, setVerCoords] = useState({ left: 0, top: 0 });
  const [noteCoords, setNoteCoords] = useState({ left: 0, top: 0 });
  const [moreCoords, setMoreCoords] = useState({ left: 0, top: 0 });

  const onlineRevisionId = onlineRevision?.id;
  const partitioned = useMemo(
    () =>
      partitionFoldableRevisions(items, {
        pendingDraftId: latestDraft?.id,
        keepIds: [viewingRevision?.id],
      }),
    [items, latestDraft?.id, viewingRevision?.id],
  );

  const positionPopover = useCallback(
    (
      anchor: HTMLElement | null,
      width: number,
      setter: (pos: { left: number; top: number }) => void,
    ) => {
      const rect = anchor?.getBoundingClientRect();
      if (!rect) return;
      const maxLeft = Math.max(12, window.innerWidth - width - 12);
      setter({ left: Math.min(rect.left, maxLeft), top: rect.bottom + 6 });
    },
    [],
  );

  useLayoutEffect(() => {
    if (verMenuOpen) positionPopover(verAnchorRef.current, 260, setVerCoords);
  }, [positionPopover, verMenuOpen]);

  useLayoutEffect(() => {
    if (noteMenuOpen) positionPopover(noteAnchorRef.current, 300, setNoteCoords);
  }, [noteMenuOpen, positionPopover]);

  useLayoutEffect(() => {
    if (moreMenuOpen) positionPopover(moreAnchorRef.current, 210, setMoreCoords);
  }, [moreMenuOpen, positionPopover]);

  useEffect(() => {
    if (!verMenuOpen && !noteMenuOpen && !moreMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        verMenuOpen &&
        !verAnchorRef.current?.contains(target) &&
        !verPopRef.current?.contains(target)
      ) {
        setVerMenuOpen(false);
      }
      if (
        noteMenuOpen &&
        !noteAnchorRef.current?.contains(target) &&
        !notePopRef.current?.contains(target)
      ) {
        setNoteMenuOpen(false);
      }
      if (
        moreMenuOpen &&
        !moreAnchorRef.current?.contains(target) &&
        !morePopRef.current?.contains(target)
      ) {
        setMoreMenuOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setVerMenuOpen(false);
        setNoteMenuOpen(false);
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKey);
    };
  }, [moreMenuOpen, noteMenuOpen, verMenuOpen]);

  const tabs: readonly { key: WorkspaceTabKey; label: string }[] = [
    { key: "config", label: t("configuration") },
    { key: "verify", label: t("tabEval") },
    { key: "runs", label: t("runsTab") },
    { key: "delivery", label: t("agentPublishDelivery") },
  ];

  type MoreMenuItem =
    | { readonly kind: "divider"; readonly key: string }
    | {
        readonly kind: "action";
        readonly key: string;
        readonly icon: ReactNode;
        readonly label: string;
        readonly danger?: boolean | undefined;
        readonly disabled?: boolean | undefined;
        readonly onClick: () => void;
      };
  const moreMenuItems: MoreMenuItem[] = [];
  if (onCopyId) {
    moreMenuItems.push({
      kind: "action",
      key: "copy-id",
      icon: <CopyOutlined />,
      label: t("copyAgentId"),
      onClick: onCopyId,
    });
  }
  for (const action of cliActions) {
    moreMenuItems.push({
      kind: "action",
      key: `cli-${action.key}`,
      icon: <ApiOutlined />,
      label: action.label,
      disabled: extraMoreDisabled,
      onClick: action.trigger,
    });
  }
  if (onExportYaml) {
    moreMenuItems.push({
      kind: "action",
      key: "export-yaml",
      icon: <ExportOutlined />,
      label: t("exportThisVersionYaml"),
      disabled: extraMoreDisabled,
      onClick: onExportYaml,
    });
  }
  if (onImportYaml) {
    moreMenuItems.push({
      kind: "action",
      key: "import-yaml",
      icon: <ImportOutlined />,
      label: t("importYamlAsDraft"),
      disabled: extraMoreDisabled,
      onClick: onImportYaml,
    });
  }
  if (onDisableAgent) {
    if (moreMenuItems.length > 0) moreMenuItems.push({ kind: "divider", key: "sep-disable" });
    moreMenuItems.push({
      kind: "action",
      key: "disable",
      icon: <StopOutlined />,
      label: t("disableAgent"),
      danger: true,
      disabled: extraMoreDisabled,
      onClick: onDisableAgent,
    });
  }

  const displayTitle = agentName.trim() || t("newAgent");
  const showSaveState = !readOnly && !isRevoked && (hasSavedVersion || isDirty);

  const renderVersionMenuRow = (item: RevisionSummaryItem) => {
    const kind = versionKindFor(item, onlineRevisionId);
    const isSelected = viewingRevision
      ? viewingRevision.id === item.id
      : (latestDraft?.id ?? onlineRevision?.id ?? items[0]?.id) === item.id;
    return (
      <button
        key={item.id}
        type="button"
        className={`admin-dropdown-option${isSelected ? " is-selected" : ""}`}
        onClick={() => {
          setVerMenuOpen(false);
          onSelectVersion?.(item.id);
        }}
      >
        <span className="admin-dropdown-option-main">
          <VersionBadge revision={item.revision} kind={kind} />
          {item.versionNotes?.trim() && (
            <span className="admin-dropdown-option-text">{item.versionNotes.trim()}</span>
          )}
        </span>
        <span className="admin-dropdown-option-meta">
          {formatRelativeAgentTime(item.createdAt, t)}
        </span>
        {isSelected && (
          <span className="admin-dropdown-option-check" aria-hidden="true">
            <CheckOutlined />
          </span>
        )}
      </button>
    );
  };

  useLayoutEffect(() => {
    const check = () => {
      const el = nameRef.current;
      setNameTruncated(Boolean(displayTitle && el && el.scrollWidth > el.clientWidth + 1));
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [displayTitle]);

  const bar = (
    <header className="agent-workspace-bar">
      <button
        type="button"
        className="agent-ebar-back"
        aria-label={backOverride?.label ?? t("backToAgentList")}
        onClick={backOverride?.onClick ?? onBack}
      >
        <LeftOutlined aria-hidden="true" />
        <span className="agent-ebar-back-full">{backOverride?.label ?? t("backToAgentList")}</span>
        <span className="agent-ebar-back-short">{t("backShort")}</span>
      </button>

      <AgentAvatar name={displayTitle} size="md" />
      <Tooltip title={nameTruncated ? displayTitle : undefined} mouseEnterDelay={0.15}>
        <span
          ref={nameRef}
          className="agent-ebar-name"
          title={nameTruncated ? undefined : displayTitle}
        >
          {displayTitle}
        </span>
      </Tooltip>

      {!creating && items.length > 0 && (
        <div ref={verAnchorRef} className="agent-ebar-versions">
          {viewingRevision ? (
            <VersionBadge
              asButton
              revision={viewingRevision.revision}
              kind={versionKindFor(viewingRevision, onlineRevisionId)}
              aria-expanded={verMenuOpen}
              aria-haspopup="menu"
              onClick={() => {
                setNoteMenuOpen(false);
                setVerMenuOpen((open) => !open);
              }}
            />
          ) : (
            <>
              {onlineRevision && (
                <VersionBadge
                  asButton
                  revision={onlineRevision.revision}
                  kind="live"
                  aria-expanded={verMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => {
                    setNoteMenuOpen(false);
                    setVerMenuOpen((open) => !open);
                  }}
                />
              )}
              {latestDraft && (
                <VersionBadge
                  asButton
                  revision={latestDraft.revision}
                  kind="draft"
                  aria-expanded={verMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => {
                    setNoteMenuOpen(false);
                    setVerMenuOpen((open) => !open);
                  }}
                />
              )}
              {!onlineRevision && !latestDraft && items[0] && (
                <VersionBadge
                  asButton
                  revision={items[0].revision}
                  kind={versionKindFor(items[0], onlineRevisionId)}
                  aria-expanded={verMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => {
                    setNoteMenuOpen(false);
                    setVerMenuOpen((open) => !open);
                  }}
                />
              )}
            </>
          )}
        </div>
      )}

      <div className="agent-ebar-tabs" role="tablist" aria-label={t("agentDetailSections")}>
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            disabled={creating && tab.key !== "config"}
            aria-selected={activeTab === tab.key}
            tabIndex={activeTab === tab.key ? 0 : -1}
            className={activeTab === tab.key ? "is-active" : undefined}
            onKeyDown={(event) => {
              if (creating) return;
              const index = tabs.indexOf(tab);
              const nextIndex = {
                ArrowRight: (index + 1) % tabs.length,
                ArrowLeft: (index + tabs.length - 1) % tabs.length,
                Home: 0,
                End: tabs.length - 1,
              }[event.key];
              if (nextIndex === undefined) return;
              const next = tabs[nextIndex];
              if (!next) return;
              event.preventDefault();
              event.currentTarget.parentElement
                ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                [nextIndex]?.focus();
              onSelectTab(next.key);
            }}
            onClick={() => onSelectTab(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === "config" && showPlaygroundToggle && onToggleNarrowChat && (
        <div className="agent-ebar-tabs agent-ebar-narrow-sw">
          <button
            type="button"
            className={!narrowChatOpen ? "is-active" : undefined}
            onClick={() => onToggleNarrowChat(false)}
          >
            {t("switchToConfig")}
          </button>
          <button
            type="button"
            className={narrowChatOpen ? "is-active" : undefined}
            onClick={() => onToggleNarrowChat(true)}
          >
            {t("switchToPlayground")}
          </button>
        </div>
      )}

      <div className="agent-ebar-actions">
        {showSaveState && (
          <span className={`agent-save-state${isDirty ? " is-dirty" : ""}`} role="status">
            <i aria-hidden="true" />
            <span>{isDirty ? t("saveStateUnsaved") : t("saveStateSaved")}</span>
          </span>
        )}

        {!readOnly && !isRevoked && (
          <span className="agent-save-split">
            <button
              type="button"
              className="admin-btn admin-btn-outline agent-save-main"
              disabled={saveDisabled || saving || !isDirty}
              title={saveDisabledTitle}
              onClick={onSave}
            >
              {t("saveButton")}
            </button>
            <button
              ref={noteAnchorRef}
              type="button"
              className="agent-icon-btn agent-save-note-btn"
              aria-label={t("versionNote")}
              title={t("versionNote")}
              aria-expanded={noteMenuOpen}
              disabled={saveDisabled || saving}
              onClick={() => {
                setVerMenuOpen(false);
                setNoteMenuOpen((open) => !open);
              }}
            >
              <DownOutlined aria-hidden="true" />
            </button>
          </span>
        )}

        {publishButton}

        {moreMenuItems.length > 0 && (
          <button
            ref={moreAnchorRef}
            type="button"
            className="agent-icon-btn"
            aria-label={t("moreActions")}
            title={t("moreActions")}
            aria-expanded={moreMenuOpen}
            aria-haspopup="menu"
            onClick={() => {
              setVerMenuOpen(false);
              setNoteMenuOpen(false);
              setMoreMenuOpen((open) => !open);
            }}
          >
            <EllipsisOutlined aria-hidden="true" />
          </button>
        )}

        {shell.themeSwitchNode}
      </div>

      {verMenuOpen &&
        createPortal(
          <div
            ref={verPopRef}
            className="admin-dropdown-popover agent-ver-menu"
            role="menu"
            aria-label={t("versionHistory")}
            style={{
              left: verCoords.left,
              top: verCoords.top,
              minWidth: 320,
              maxWidth: "min(380px, calc(100vw - 24px))",
            }}
          >
            {partitioned.entries.map((entry) => {
              if (entry.kind === "item") return renderVersionMenuRow(entry.item);
              const expanded = expandedGroups.has(entry.key);
              return (
                <div key={entry.key}>
                  <button
                    type="button"
                    className="admin-dropdown-fold-toggle"
                    aria-expanded={expanded}
                    onClick={() =>
                      setExpandedGroups((prev) => {
                        const next = new Set(prev);
                        if (next.has(entry.key)) next.delete(entry.key);
                        else next.add(entry.key);
                        return next;
                      })
                    }
                  >
                    <span>
                      {expanded ? "▾" : "▸"}{" "}
                      {expanded
                        ? t("hideFoldedDrafts", entry.items.length)
                        : t("foldedIntermediateDraftsToggle", entry.items.length)}
                    </span>
                  </button>
                  {expanded && entry.items.map(renderVersionMenuRow)}
                </div>
              );
            })}
            {onOpenAllVersions && (
              <>
                <div className="admin-dropdown-sep" />
                <button
                  type="button"
                  className="admin-dropdown-option"
                  onClick={() => {
                    setVerMenuOpen(false);
                    onOpenAllVersions();
                  }}
                >
                  <span className="admin-dropdown-option-main">
                    <HistoryOutlined aria-hidden="true" />
                    <span className="admin-dropdown-option-text">{t("allVersionsAndCompare")}</span>
                  </span>
                </button>
              </>
            )}
          </div>,
          document.body,
        )}

      {moreMenuOpen &&
        createPortal(
          <div
            ref={morePopRef}
            className="admin-dropdown-popover"
            role="menu"
            aria-label={t("moreActions")}
            style={{ left: moreCoords.left, top: moreCoords.top, minWidth: 210 }}
          >
            {moreMenuItems.map((item) =>
              item.kind === "divider" ? (
                <div key={item.key} className="admin-dropdown-sep" />
              ) : (
                <button
                  key={item.key}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  className={`admin-dropdown-option${item.danger ? " is-danger" : ""}`}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    item.onClick();
                  }}
                >
                  <span className="admin-dropdown-option-main">
                    {item.icon}
                    <span className="admin-dropdown-option-text">{item.label}</span>
                  </span>
                </button>
              ),
            )}
          </div>,
          document.body,
        )}

      {noteMenuOpen &&
        createPortal(
          <div
            ref={notePopRef}
            className="admin-dropdown-popover agent-note-pop"
            role="dialog"
            aria-label={t("versionNote")}
            style={{ left: noteCoords.left, top: noteCoords.top, width: 300 }}
          >
            <div className="agent-note-pop-head">
              <strong>{t("versionNote")}</strong>
              <small className="agent-muted-text">{t("versionNoteBackendOnly")}</small>
            </div>
            <input
              type="text"
              className="admin-input"
              aria-label={t("versionNote")}
              maxLength={2000}
              placeholder={t("versionNotePlaceholderShort")}
              value={versionNotes}
              onChange={(event) => onChangeVersionNotes(event.target.value)}
            />
            <div className="agent-note-pop-foot">
              <button
                type="button"
                className="admin-btn admin-btn-primary admin-btn-sm"
                disabled={saveDisabled || saving || (!isDirty && !versionNotes.trim())}
                onClick={() => {
                  setNoteMenuOpen(false);
                  onSave();
                }}
              >
                <FileTextOutlined aria-hidden="true" />
                <span>{t("saveWithNote")}</span>
              </button>
            </div>
          </div>,
          document.body,
        )}
    </header>
  );

  return shell.headerSlot ? createPortal(bar, shell.headerSlot) : bar;
}
