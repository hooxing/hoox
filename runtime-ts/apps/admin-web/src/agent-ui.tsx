import { CheckOutlined, DownOutlined } from "@ant-design/icons";
import type { AdminAgentDefinitionList } from "@hoox/protocol";
import {
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { partitionFoldableRevisions, type RevisionSummaryItem } from "./agent-harness.js";
import {
  formatRevisionLabel,
  lookupRevisionLabel,
  type RevisionLabelEntry,
} from "./evaluation-revision-labels.js";
import { formatTimestamp } from "./format-time.js";
import { type AdminTranslate, localeOf, useAdminCopy, zh } from "./i18n/copy.js";

/**
 * 兼容后端接口约定的 Agent 列表项扩展字段（API PR 合并前先按约定读取，合并后无缝衔接）。
 */
export type AgentListItemWithSummary = AdminAgentDefinitionList["items"][number] & {
  readonly description?: string | undefined;
  readonly pendingDraftRevisionId?: string | null | undefined;
  readonly pendingDraftRevision?: number | null | undefined;
};

export function readAgentListDescription(item: AgentListItemWithSummary): string {
  const direct = item.description?.trim();
  if (direct) return direct;
  const fromRevision = (
    item.revision as { readonly description?: string } | undefined
  )?.description?.trim();
  if (fromRevision) return fromRevision;
  return "";
}

export function AgentAvatar({
  name,
  size = "md",
  className,
}: {
  readonly name: string;
  readonly size?: "sm" | "md" | "picker" | "lg" | undefined;
  readonly className?: string | undefined;
}) {
  const trimmed = name.trim();
  const initial = Array.from(trimmed)[0] ?? "A";
  const sizeClass =
    size === "lg" ? " is-lg" : size === "picker" ? " is-picker" : size === "sm" ? " is-sm" : "";
  return (
    <span
      className={`agent-avatar${sizeClass}${className ? ` ${className}` : ""}`}
      aria-hidden="true"
    >
      {initial}
    </span>
  );
}

export type AgentStatusTagTone = "neutral" | "green" | "alert" | "warn";

export function AgentStatusTag({
  tone = "neutral",
  dot = false,
  className,
  children,
}: {
  readonly tone?: AgentStatusTagTone | undefined;
  readonly dot?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  const toneClass = tone === "neutral" ? "" : ` is-${tone}`;
  return (
    <span className={`agent-status-tag${toneClass}${className ? ` ${className}` : ""}`}>
      {dot && <span className="agent-status-tag-dot" aria-hidden="true" />}
      <span>{children}</span>
    </span>
  );
}

export type AgentCardProps =
  | {
      readonly variant: "grid";
      readonly name: string;
      readonly description?: string | undefined;
      readonly badges?: ReactNode | undefined;
      readonly updatedAt?: string | undefined;
      readonly menu?: ReactNode | undefined;
      readonly isBound?: boolean | undefined;
      readonly onOpen: () => void;
    }
  | {
      readonly variant: "picker";
      readonly name: string;
      readonly description?: string | undefined;
      readonly badges?: ReactNode | undefined;
      readonly isCurrent?: boolean | undefined;
      readonly selected?: boolean | undefined;
      readonly onSelect: () => void;
    }
  | {
      readonly variant: "bound";
      readonly name: string;
      readonly description?: string | undefined;
      readonly badges?: ReactNode | undefined;
      readonly updatedAt?: string | undefined;
      readonly actions?: ReactNode | undefined;
    };

/**
 * 共用 Agent 卡片：Agent 列表（grid）、用户端当前绑定卡（bound）与更换弹窗（picker）统一使用。
 */
export function AgentCard(props: AgentCardProps) {
  const { t } = useAdminCopy();

  if (props.variant === "picker") {
    const isCurrent = props.isCurrent === true;
    const selected = props.selected === true;
    return (
      <button
        type="button"
        aria-pressed={selected}
        disabled={isCurrent}
        className={`agent-card-picker${selected ? " is-selected" : ""}${isCurrent ? " is-current" : ""}`}
        onClick={() => {
          if (!isCurrent) props.onSelect();
        }}
      >
        <AgentAvatar name={props.name} size="picker" />
        <div className="agent-card-picker-copy">
          <div className="agent-card-picker-head">
            <strong>{props.name}</strong>
            {props.badges}
          </div>
          {props.description && (
            <p className="agent-card-picker-desc" title={props.description}>
              {props.description}
            </p>
          )}
        </div>
        {!isCurrent && (
          <span className="agent-card-picker-radio" aria-hidden="true">
            {selected ? <CheckOutlined /> : null}
          </span>
        )}
      </button>
    );
  }

  if (props.variant === "bound") {
    return (
      <article className="agent-card-bound" aria-label={props.name}>
        <div className="agent-card-bound-main">
          <AgentAvatar name={props.name} size="lg" />
          <div className="agent-card-bound-copy">
            <div className="agent-card-bound-head">
              <strong>{props.name}</strong>
              {props.badges}
            </div>
            {props.description && <p className="agent-card-bound-desc">{props.description}</p>}
            {props.updatedAt && (
              <div className="agent-card-bound-meta">
                {t("updatedOnPrefix")}
                <time
                  dateTime={props.updatedAt}
                  title={formatTimestamp(props.updatedAt, localeOf(t))}
                >
                  {formatRelativeAgentTime(props.updatedAt, t)}
                </time>
              </div>
            )}
          </div>
        </div>
        {props.actions && <div className="agent-card-bound-actions">{props.actions}</div>}
      </article>
    );
  }

  return (
    <article
      className={`agent-card${props.isBound ? " is-bound" : ""}`}
      aria-label={props.name}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest(".agent-card-menu")) {
          return;
        }
        props.onOpen();
      }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          props.onOpen();
        }
      }}
    >
      <div className="agent-card-hd">
        <AgentAvatar name={props.name} size="lg" />
        <div className="agent-card-title-wrap">
          <h3 title={props.name}>
            <button
              type="button"
              className="agent-card-title-btn"
              title={props.name}
              onClick={(event) => {
                event.stopPropagation();
                props.onOpen();
              }}
            >
              <span>{props.name}</span>
            </button>
          </h3>
        </div>
        {props.menu && <div className="agent-card-menu">{props.menu}</div>}
      </div>

      {props.description && (
        <p className="agent-card-desc" title={props.description}>
          {props.description}
        </p>
      )}

      <div className="agent-card-ft">
        {props.badges}
        {props.updatedAt && (
          <time dateTime={props.updatedAt} title={formatTimestamp(props.updatedAt, localeOf(t))}>
            {formatRelativeAgentTime(props.updatedAt, t)}
          </time>
        )}
      </div>
    </article>
  );
}

export type VersionBadgeKind = "live" | "draft" | "plain" | "revoked";

export function versionKindFor(
  revision: Pick<RevisionSummaryItem, "id" | "status">,
  onlineRevisionId: string | undefined,
): VersionBadgeKind {
  if (revision.id === onlineRevisionId && revision.status === "published") return "live";
  if (revision.status === "draft") return "draft";
  if (revision.status === "revoked") return "revoked";
  return "plain";
}

export function VersionBadge({
  revision,
  kind,
  asButton = false,
  className,
  ...rest
}: {
  readonly revision: number;
  readonly kind: VersionBadgeKind;
  readonly asButton?: boolean | undefined;
  readonly className?: string | undefined;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type">) {
  const { t } = useAdminCopy();
  const suffix =
    kind === "live"
      ? t("verLiveSuffix")
      : kind === "draft"
        ? t("verDraftSuffix")
        : kind === "revoked"
          ? t("verRevokedSuffix")
          : "";
  const classes = `agent-ver${kind !== "plain" ? ` is-${kind}` : ""}${className ? ` ${className}` : ""}`;
  const label = (
    <>
      <span>{t("versionN", revision)}</span>
      {suffix && <em>{suffix}</em>}
      {asButton && (
        <span className="agent-ver-chevron" aria-hidden="true">
          <DownOutlined />
        </span>
      )}
    </>
  );
  if (asButton) {
    return (
      <button type="button" className={classes} {...rest}>
        {label}
      </button>
    );
  }
  return <span className={classes}>{label}</span>;
}

export function formatRelativeAgentTime(iso: string | undefined, t: AdminTranslate = zh): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return "—";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfTarget) / 86_400_000);
  const hhmm = date.toLocaleTimeString(localeOf(t), {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  if (diffDays === 0) return t("todayTime", hhmm);
  if (diffDays === 1) return t("yesterdayTime", hhmm);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  if (date.getFullYear() === now.getFullYear()) return `${month}-${day}`;
  return `${date.getFullYear()}-${month}-${day}`;
}

export interface DropdownSelectOption {
  readonly value: string;
  readonly label: string;
  readonly render?: ReactNode | undefined;
  readonly meta?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly group?: string | undefined;
}

export function AdminDropdownSelect({
  value,
  options,
  placeholder,
  disabled = false,
  ariaLabel,
  id,
  fullWidth = true,
  className,
  onChange,
}: {
  readonly value: string;
  readonly options: readonly DropdownSelectOption[];
  readonly placeholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly ariaLabel?: string | undefined;
  readonly id?: string | undefined;
  readonly fullWidth?: boolean | undefined;
  readonly className?: string | undefined;
  readonly onChange: (value: string) => void;
}) {
  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [coords, setCoords] = useState<{ left: number; top: number; minWidth: number }>({
    left: 0,
    top: 0,
    minWidth: 200,
  });

  const selectedOption = options.find((opt) => opt.value === value);

  const reposition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.max(rect.width, 200);
    const maxLeft = Math.max(12, window.innerWidth - width - 12);
    const estimatedHeight = Math.min(340, options.length * 38 + 20);
    const fitsBelow = rect.bottom + 4 + estimatedHeight <= window.innerHeight - 12;
    const top = fitsBelow ? rect.bottom + 4 : Math.max(12, rect.top - estimatedHeight - 4);
    setCoords({ left: Math.min(rect.left, maxLeft), top, minWidth: width });
  }, [options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
    const index = options.findIndex((opt) => opt.value === value && !opt.disabled);
    setActiveIndex(index >= 0 ? index : options.findIndex((opt) => !opt.disabled));
  }, [open, options, reposition, value]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleScrollOrResize = () => reposition();
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("resize", handleScrollOrResize);
    window.addEventListener("scroll", handleScrollOrResize, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("resize", handleScrollOrResize);
      window.removeEventListener("scroll", handleScrollOrResize, true);
    };
  }, [open, reposition]);

  const moveActive = (delta: number) => {
    if (options.length === 0) return;
    let next = activeIndex;
    for (let step = 0; step < options.length; step += 1) {
      next = (next + delta + options.length) % options.length;
      if (!options[next]?.disabled) {
        setActiveIndex(next);
        return;
      }
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) setOpen(true);
      else moveActive(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) setOpen(true);
      else moveActive(-1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        const picked = options[activeIndex];
        if (picked && !picked.disabled) {
          onChange(picked.value);
          setOpen(false);
        }
      }
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
    }
  };

  const renderedGroups = useMemo(() => {
    const nodes: ReactNode[] = [];
    let lastGroup: string | undefined;
    options.forEach((option, index) => {
      if (option.group && option.group !== lastGroup) {
        lastGroup = option.group;
        nodes.push(
          <div key={`group-${option.group}`} className="admin-dropdown-group-label">
            {option.group}
          </div>,
        );
      }
      const isSelected = option.value === value;
      const isActive = index === activeIndex;
      nodes.push(
        <button
          key={option.value}
          type="button"
          role="option"
          aria-selected={isSelected}
          disabled={option.disabled}
          className={`admin-dropdown-option${isSelected ? " is-selected" : ""}${isActive ? " is-active" : ""}`}
          onMouseEnter={() => {
            if (!option.disabled) setActiveIndex(index);
          }}
          onClick={() => {
            if (option.disabled) return;
            onChange(option.value);
            setOpen(false);
            triggerRef.current?.focus();
          }}
        >
          <span className="admin-dropdown-option-main">
            <span className="admin-dropdown-option-text">{option.render ?? option.label}</span>
          </span>
          {option.meta && <span className="admin-dropdown-option-meta">{option.meta}</span>}
          {isSelected && (
            <span className="admin-dropdown-option-check" aria-hidden="true">
              <CheckOutlined />
            </span>
          )}
        </button>,
      );
    });
    return nodes;
  }, [activeIndex, onChange, options, value]);

  return (
    <span
      className={`admin-dropdown-select${fullWidth ? " is-full" : ""}${className ? ` ${className}` : ""}`}
    >
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        disabled={disabled}
        className="admin-dropdown-trigger"
        onClick={() => {
          if (!disabled) setOpen((current) => !current);
        }}
        onKeyDown={handleKeyDown}
      >
        <span
          className={`admin-dropdown-trigger-value${!selectedOption ? " is-placeholder" : ""}`}
          title={selectedOption?.label ?? placeholder}
        >
          {selectedOption ? (selectedOption.render ?? selectedOption.label) : (placeholder ?? "")}
        </span>
        <span className="admin-dropdown-chevron" aria-hidden="true">
          <DownOutlined />
        </span>
      </button>
      {open &&
        createPortal(
          <div
            ref={popoverRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            className="admin-dropdown-popover"
            style={{ left: coords.left, top: coords.top, minWidth: coords.minWidth }}
          >
            {renderedGroups}
          </div>,
          document.body,
        )}
    </span>
  );
}

/**
 * 统一的版本选择下拉框：自动折叠中间未评测草稿，支持在下拉内按需展开；
 * 同时具备自定义非原生下拉样式与完整键盘导航。
 */
export function RevisionSelect({
  items,
  definitionId,
  revisionMap,
  onlineRevisionId,
  pendingDraftId,
  value,
  emptyLabel,
  placeholder,
  disabled = false,
  disableRevoked = false,
  excludeIds,
  ariaLabel,
  fullWidth = true,
  className,
  onChange,
}: {
  readonly items: readonly RevisionSummaryItem[];
  readonly definitionId: string;
  readonly revisionMap?: ReadonlyMap<string, RevisionLabelEntry> | undefined;
  readonly onlineRevisionId?: string | undefined;
  readonly pendingDraftId?: string | undefined;
  readonly value: string;
  readonly emptyLabel?: string | undefined;
  readonly placeholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly disableRevoked?: boolean | undefined;
  readonly excludeIds?: readonly (string | undefined)[] | undefined;
  readonly ariaLabel: string;
  readonly fullWidth?: boolean | undefined;
  readonly className?: string | undefined;
  readonly onChange: (revisionId: string) => void;
}) {
  const { t } = useAdminCopy();
  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [coords, setCoords] = useState<{ left: number; top: number; minWidth: number }>({
    left: 0,
    top: 0,
    minWidth: 240,
  });

  const excluded = useMemo(
    () => new Set((excludeIds ?? []).filter((entry): entry is string => Boolean(entry))),
    [excludeIds],
  );
  const filteredItems = useMemo(
    () => items.filter((item) => !excluded.has(item.id)),
    [excluded, items],
  );
  const partitioned = useMemo(
    () =>
      partitionFoldableRevisions(filteredItems, {
        pendingDraftId,
        keepIds: [value],
      }),
    [filteredItems, pendingDraftId, value],
  );

  const labelFor = useCallback(
    (item: RevisionSummaryItem) => {
      const info = revisionMap
        ? lookupRevisionLabel(revisionMap, definitionId, item.id)
        : undefined;
      if (info) {
        return formatRevisionLabel({ info, fallbackStatus: item.status }, t);
      }
      return t("versionOptionLabel", item.revision, t(item.status));
    },
    [definitionId, revisionMap, t],
  );

  const selectedItem = filteredItems.find((item) => item.id === value);

  const reposition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.max(rect.width, 240);
    const maxLeft = Math.max(12, window.innerWidth - width - 12);
    const fitsBelow = rect.bottom + 4 + 300 <= window.innerHeight - 12;
    const top = fitsBelow ? rect.bottom + 4 : Math.max(12, rect.top - 300);
    setCoords({ left: Math.min(rect.left, maxLeft), top, minWidth: width });
  }, []);

  useLayoutEffect(() => {
    if (open) reposition();
  }, [open, reposition]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open, reposition]);

  const renderItemButton = (item: RevisionSummaryItem) => {
    const isSelected = item.id === value;
    const isDisabled = disableRevoked && item.status === "revoked";
    const kind = versionKindFor(item, onlineRevisionId);
    const note = item.versionNotes?.trim();
    return (
      <button
        key={item.id}
        type="button"
        role="option"
        aria-selected={isSelected}
        disabled={isDisabled}
        className={`admin-dropdown-option${isSelected ? " is-selected" : ""}`}
        onClick={() => {
          if (isDisabled) return;
          onChange(item.id);
          setOpen(false);
          triggerRef.current?.focus();
        }}
      >
        <span className="admin-dropdown-option-main">
          <VersionBadge revision={item.revision} kind={kind} />
          {note && <span className="admin-dropdown-option-text">{note}</span>}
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

  return (
    <span
      className={`admin-dropdown-select${fullWidth ? " is-full" : ""}${className ? ` ${className}` : ""}`}
    >
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        disabled={disabled}
        className="admin-dropdown-trigger"
        onClick={() => {
          if (!disabled) setOpen((current) => !current);
        }}
      >
        <span
          className={`admin-dropdown-trigger-value${!selectedItem && !emptyLabel ? " is-placeholder" : ""}`}
          title={selectedItem ? labelFor(selectedItem) : (emptyLabel ?? placeholder)}
        >
          {selectedItem ? (
            <span className="admin-dropdown-option-main">
              <VersionBadge
                revision={selectedItem.revision}
                kind={versionKindFor(selectedItem, onlineRevisionId)}
              />
              {selectedItem.versionNotes?.trim() && (
                <span className="admin-dropdown-option-text">
                  {selectedItem.versionNotes.trim()}
                </span>
              )}
            </span>
          ) : (
            (emptyLabel ?? placeholder ?? "")
          )}
        </span>
        <span className="admin-dropdown-chevron" aria-hidden="true">
          <DownOutlined />
        </span>
      </button>
      {open &&
        createPortal(
          <div
            ref={popoverRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            className="admin-dropdown-popover"
            style={{ left: coords.left, top: coords.top, minWidth: coords.minWidth }}
          >
            {emptyLabel !== undefined && (
              <button
                type="button"
                role="option"
                aria-selected={value === ""}
                className={`admin-dropdown-option${value === "" ? " is-selected" : ""}`}
                onClick={() => {
                  onChange("");
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                <span className="admin-dropdown-option-text">{emptyLabel}</span>
                {value === "" && (
                  <span className="admin-dropdown-option-check" aria-hidden="true">
                    <CheckOutlined />
                  </span>
                )}
              </button>
            )}
            {partitioned.entries.map((entry) => {
              if (entry.kind === "item") return renderItemButton(entry.item);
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
                  {expanded && entry.items.map(renderItemButton)}
                </div>
              );
            })}
          </div>,
          document.body,
        )}
    </span>
  );
}
