import {
  message,
  useWorkspaceCopy,
  type Message,
  LocalError,
  type MessageKey,
} from "./i18n/copy.js";
import { FileTypeIcon } from "./file-type-icon.js";
import { useUiTheme } from "@hoox/ui-theme/theme";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  filePreviewKind,
  type FileSource,
  type FileSelection,
} from "@hoox/protocol/file-references";
import { apiErrorCopy, ApiError } from "./api.js";
import { fileReferenceLabel, type DraftFileReference } from "./file-reference-view.js";
import { previewFrameHtml, renderPreview, type PreviewRenderer } from "./file-preview-renderer.js";
import { regionSelection, textSelection } from "./file-preview-selection.js";
import { FilePreviewTable } from "./file-preview-table.js";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  MoreHorizontal,
  Quote,
  Scan,
  Search,
  X,
} from "lucide-react";

function previewErrorCopy(reason: unknown, fallback: MessageKey): Message {
  if (reason instanceof LocalError) return reason.copy;
  if (reason instanceof ApiError) return apiErrorCopy(reason, fallback);
  return reason instanceof Error ? { key: fallback, chinese: reason.message } : message(fallback);
}

export type PreviewTarget = { source: FileSource; selection?: FileSelection };
export function FilePreviewPanel({
  target,
  readContent,
  onClose,
  onReference,
  onDownload,
  disabled,
  reply,
}: {
  reply?: ReactNode;
  target: PreviewTarget;
  readContent: (source: FileSource, signal: AbortSignal) => Promise<ArrayBuffer>;
  onClose: () => void;
  onReference: (reference: DraftFileReference) => void;
  onDownload: () => void;
  disabled: boolean;
}) {
  const { t, text, locale } = useWorkspaceCopy();
  const { mode: themeMode } = useUiTheme();
  const translate = useRef(t);
  translate.current = t;
  const kind = filePreviewKind(target.source.name, target.source.mediaType);
  const mounted = useRef(true);
  const [data, setData] = useState<ArrayBuffer>();
  const [error, setError] = useState<Message>();
  const [ready, setReady] = useState(false);
  const [page, setPage] = useState(
    target.selection && "page" in target.selection ? (target.selection.page ?? 1) : 1,
  );
  const [pages, setPages] = useState(1);
  const [selection, setSelection] = useState<FileSelection | undefined>(target.selection);
  const [mode, setMode] = useState<"read" | "region">("read");
  const [zoom, setZoom] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Message>();
  const [retry, setRetry] = useState(0);
  const [frameReady, setFrameReady] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const panel = useRef<HTMLElement>(null);
  const renderer = useRef<PreviewRenderer | undefined>(undefined);
  const live = useRef({ mode, page, kind, selection });
  live.current = { mode, page, kind, selection };
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [hasText, setHasText] = useState(false);
  const [anchor, setAnchor] = useState<{ left: number; top: number }>();
  const [panelWidth, setPanelWidth] = useState(0);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement;
    panel.current?.focus();
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
    };
    document.addEventListener("keydown", handleEscape);
    const media = window.matchMedia("(max-width: 1199px)");
    const siblings = [...(panel.current?.parentElement?.children ?? [])].filter(
      (element): element is HTMLElement =>
        element instanceof HTMLElement && element !== panel.current,
    );
    const previousInert = siblings.map((element) => element.inert);
    const updateInert = () =>
      siblings.forEach((element, index) => {
        element.inert = media.matches || (previousInert[index] ?? false);
      });
    updateInert();
    media.addEventListener("change", updateInert);
    return () => {
      mounted.current = false;
      media.removeEventListener("change", updateInert);
      siblings.forEach((element, index) => {
        element.inert = previousInert[index] ?? false;
      });
      document.removeEventListener("keydown", handleEscape);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  useEffect(() => {
    void retry;
    const abort = new AbortController();
    setData(undefined);
    setError(undefined);
    setReady(false);
    void readContent(target.source, abort.signal)
      .then((bytes) => {
        if (!abort.signal.aborted) setData(bytes);
      })
      .catch((reason: unknown) => {
        if (!abort.signal.aborted) setError(previewErrorCopy(reason, "previewError"));
      });
    return () => abort.abort();
  }, [target.source, readContent, retry]);

  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!frameReady || doc === undefined || doc === null) return;
    doc.documentElement.dataset.hostTheme = themeMode;
    const theme = getComputedStyle(document.documentElement);
    for (const token of ["--surface-sunken", "--action-primary"]) {
      doc.documentElement.style.setProperty(token, theme.getPropertyValue(token));
    }
  }, [frameReady, themeMode]);

  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!frameReady || doc === undefined || doc === null) return;
    doc.documentElement.lang = locale;
    if (!ready) return;
    const bitmap = renderer.current
      ?.pageElement()
      .querySelector<HTMLImageElement>("img[data-preview-bitmap]");
    if (bitmap !== undefined && bitmap !== null)
      bitmap.alt = kind === "pdf" ? t("pageNumber", page) : t("filePreview");
    for (const label of doc.querySelectorAll<HTMLElement>("[data-preview-image-alt]"))
      label.textContent = t("imageAltFallback", label.dataset.previewImageAlt);
  }, [locale, frameReady, ready, page, kind, t]);

  const fit = useCallback(() => {
    const doc = frame.current?.contentDocument;
    const root = doc?.getElementById("page");
    const element = renderer.current?.pageElement();
    if (!root || !element) return;
    root.style.zoom = "1";
    const width = Math.max(element.scrollWidth, element.offsetWidth);
    root.style.zoom = String(
      zoom === 0
        ? Math.min(1, Math.max(100, (frame.current?.clientWidth ?? 800) - 32) / Math.max(1, width))
        : zoom / 100,
    );
  }, [zoom]);
  useEffect(() => {
    if (!ready) return;
    fit();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    if (frame.current) observer?.observe(frame.current);
    return () => observer?.disconnect();
  }, [fit, ready]);

  useEffect(() => {
    if (
      !data ||
      kind === undefined ||
      kind === "table" ||
      !frameReady ||
      !frame.current?.contentDocument
    )
      return;
    const doc = frame.current.contentDocument;
    const theme = getComputedStyle(document.documentElement);
    for (const token of ["--surface-sunken", "--text-primary", "--action-primary"])
      doc.documentElement.style.setProperty(token, theme.getPropertyValue(token));
    const abort = new AbortController();
    let instance: PreviewRenderer | undefined;
    setReady(false);
    void renderPreview(data, kind, doc, abort.signal, (...args) => translate.current(...args))
      .then(async (created) => {
        instance = created;
        if (abort.signal.aborted) {
          created.dispose();
          return;
        }
        renderer.current = created;
        setPages(created.pageCount);
        const selectedPage =
          target.selection && "page" in target.selection ? (target.selection.page ?? 1) : 1;
        if (selectedPage > created.pageCount) throw new LocalError("referencePageOutOfBounds");
        await created.showPage(selectedPage);
        setPage(selectedPage);
        setReady(true);
        const element = created.pageElement();
        setHasText(Boolean(element.textContent?.trim()));
        element.style.position = "relative";
        if (target.selection?.kind === "text") restoreTextSelection(element, target.selection);
        if (target.selection?.kind === "region") drawRegion(element, target.selection);
      })
      .catch((reason: unknown) => {
        if (!abort.signal.aborted) setError(previewErrorCopy(reason, "filePreviewError"));
      });
    let start: { x: number; y: number } | undefined;
    let selectingText = false;
    let dragged: FileSelection | undefined;
    const point = (event: PointerEvent, element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      return {
        x: (event.clientX - rect.left) / rect.width,
        y: (event.clientY - rect.top) / rect.height,
      };
    };
    const down = (event: PointerEvent) => {
      setMoreOpen(false);
      if (live.current.mode === "read") {
        selectingText = true;
        setSelection(undefined);
        return;
      }
      if (live.current.mode !== "region" || event.button !== 0) return;
      const element = renderer.current?.pageElement();
      if (!element || event.target === null || !element.contains(event.target as Node)) return;
      event.preventDefault();
      // Office 渲染器创建的节点可能来自父文档，不能通过 iframe 的 instanceof 判断身份。
      const corner = (event.target as HTMLElement).getAttribute?.("data-corner");
      const existing = live.current.selection;
      start =
        corner && existing?.kind === "region"
          ? {
              x: corner.includes("left") ? existing.x + existing.width : existing.x,
              y: corner.includes("top") ? existing.y + existing.height : existing.y,
            }
          : point(event, element);
      element.setPointerCapture(event.pointerId);
      dragged = undefined;
      setSelection(undefined);
    };
    const move = (event: PointerEvent) => {
      const element = renderer.current?.pageElement();
      if (!start || !element) return;
      const region = regionSelection(
        start,
        point(event, element),
        live.current.page,
        element.offsetWidth,
        element.offsetHeight,
      );
      if (region) {
        drawRegion(element, region);
        dragged = region;
      }
    };
    const up = (event: PointerEvent) => {
      if (live.current.mode === "read") {
        selectingText = false;
        select();
        return;
      }
      move(event);
      start = undefined;
      if (dragged) setSelection(dragged);
    };
    const cancel = () => {
      selectingText = false;
      start = undefined;
      setSelection(undefined);
      doc.getElementById("selection-box")?.remove();
    };
    const select = () => {
      if (live.current.mode !== "read" || selectingText) return;
      const element = renderer.current?.pageElement();
      if (!element) return;
      const result = textSelection(
        element,
        doc.getSelection(),
        ["docx", "pdf", "pptx"].includes(live.current.kind ?? "") ? live.current.page : undefined,
        live.current.kind === "code" || live.current.kind === "text",
      );
      setSelection(result);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
    };
    const preventNavigation = (event: Event) => {
      if ((event.target as Element).closest?.("a,form")) event.preventDefault();
    };
    doc.addEventListener("click", preventNavigation);
    doc.addEventListener("pointerdown", down);
    doc.addEventListener("pointermove", move);
    doc.addEventListener("pointerup", up);
    doc.addEventListener("pointercancel", cancel);
    doc.addEventListener("selectionchange", select);
    doc.addEventListener("keydown", handleEscape);
    return () => {
      abort.abort();
      instance?.dispose();
      renderer.current = undefined;
      doc.removeEventListener("pointerdown", down);
      doc.removeEventListener("pointermove", move);
      doc.removeEventListener("pointerup", up);
      doc.removeEventListener("pointercancel", cancel);
      doc.removeEventListener("selectionchange", select);
      doc.removeEventListener("keydown", handleEscape);
      doc.removeEventListener("click", preventNavigation);
    };
  }, [data, kind, frameReady, target.selection]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 缩放和查找栏改变 iframe 坐标，需要在布局完成后重新定位。
  useEffect(() => {
    if (!selection || (kind !== "table" && !ready)) {
      setAnchor(undefined);
      return;
    }
    const host = panel.current;
    const iframe = frame.current;
    if (!host) return;
    const update = () => {
      const bounds = host.getBoundingClientRect();
      let rect: { left: number; top: number; right: number; bottom: number } | undefined;
      let viewport = bounds;
      if (selection.kind === "cells") {
        rect = host.querySelector(".file-table-scroll .is-selected")?.getBoundingClientRect();
        viewport = host.querySelector(".file-table-scroll")?.getBoundingClientRect() ?? bounds;
      } else if (iframe) {
        viewport = iframe.getBoundingClientRect();
        const element = renderer.current?.pageElement();
        const current = iframe.contentDocument?.getSelection();
        const range = current && current.rangeCount > 0 ? current.getRangeAt(0) : undefined;
        const local =
          selection.kind === "text"
            ? range?.getBoundingClientRect()
            : element?.getBoundingClientRect();
        if (local) {
          const area =
            selection.kind === "region" ? selection : { x: 0, y: 0, width: 1, height: 1 };
          rect = {
            left: viewport.left + local.left + local.width * area.x,
            right: viewport.left + local.left + local.width * (area.x + area.width),
            top: viewport.top + local.top + local.height * area.y,
            bottom: viewport.top + local.top + local.height * (area.y + area.height),
          };
        }
      }
      if (
        !rect ||
        rect.bottom <= viewport.top ||
        rect.top >= viewport.bottom ||
        rect.right <= viewport.left ||
        rect.left >= viewport.right
      ) {
        setAnchor(undefined);
        return;
      }
      // iframe 内的选区坐标先转换到面板；工具条始终落在可见阅读区域内。
      const above = rect.top - 48;
      const top =
        above >= viewport.top + 8 ? above : Math.min(rect.bottom + 8, viewport.bottom - 48);
      setAnchor({
        left: Math.max(
          12,
          Math.min(
            bounds.width - 136,
            (Math.max(rect.left, viewport.left) + Math.min(rect.right, viewport.right)) / 2 -
              bounds.left -
              60,
          ),
        ),
        top: Math.max(viewport.top - bounds.top + 8, top - bounds.top),
      });
    };
    const tick = requestAnimationFrame(update);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    observer?.observe(host);
    if (iframe) observer?.observe(iframe);
    host.addEventListener("scroll", update, true);
    iframe?.contentDocument?.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(tick);
      observer?.disconnect();
      host.removeEventListener("scroll", update, true);
      iframe?.contentDocument?.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [selection, kind, ready, zoom, searchOpen]);

  useEffect(() => {
    if (!ready || page < 1) return;
    const element = renderer.current?.pageElement();
    if (element) {
      element.style.touchAction = mode === "region" ? "none" : "auto";
      element.style.userSelect = mode === "region" ? "none" : "text";
    }
  }, [mode, ready, page]);
  const changePage = async (next: number) => {
    if (busy || next < 1 || next > pages) return;
    setBusy(true);
    setSelection(undefined);
    try {
      await renderer.current?.showPage(next);
      setHasText(Boolean(renderer.current?.pageElement().textContent?.trim()));
      setPage(next);
      renderer.current?.pageElement().style.setProperty("position", "relative");
      fit();
    } catch {
      setError(message("pageLoadError"));
    } finally {
      setBusy(false);
    }
  };
  const addReference = async () => {
    if (!selection || busy || disabled) return;
    setBusy(true);
    setError(undefined);
    try {
      const snapshotDataUrl =
        selection.kind === "region" || (selection.kind === "page" && kind !== "table")
          ? await captureSelection(renderer.current?.pageElement(), selection)
          : undefined;
      if (!mounted.current) return;
      onReference({
        id: crypto.randomUUID(),
        reference: { source: target.source, selection },
        ...(snapshotDataUrl === undefined ? {} : { snapshotDataUrl }),
      });
      setNotice(message("referenceAdded"));
      setSelection(undefined);
      frame.current?.contentDocument?.getSelection()?.removeAllRanges();
      frame.current?.contentDocument?.getElementById("selection-box")?.remove();
      setMode("read");
    } catch (reason) {
      setError(previewErrorCopy(reason, "screenshotError"));
    } finally {
      setBusy(false);
    }
  };
  const resizePanel = (width: number) => {
    const parent = panel.current?.parentElement;
    if (!parent) return;
    const bounded = Math.max(480, Math.min(parent.clientWidth - 580, width));
    parent.style.setProperty("--file-preview-width", `${bounded}px`);
    setPanelWidth(bounded);
  };
  return (
    <section
      className="file-preview-panel"
      aria-label={t("previewNamedFile", target.source.name)}
      tabIndex={-1}
      ref={panel}
    >
      <hr
        className="file-preview-resizer"
        aria-label={t("resizePreview")}
        aria-orientation="vertical"
        aria-valuemin={480}
        aria-valuenow={Math.round(panelWidth || panel.current?.clientWidth || 480)}
        tabIndex={0}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (event.buttons === 1 && event.currentTarget.hasPointerCapture(event.pointerId))
            resizePanel(
              (panel.current?.parentElement?.getBoundingClientRect().right ?? 0) - event.clientX,
            );
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            resizePanel(
              (panel.current?.clientWidth ?? 600) + (event.key === "ArrowLeft" ? 32 : -32),
            );
          }
        }}
      />
      <header>
        <span className="preview-file-icon">
          <FileTypeIcon name={target.source.name} mediaType={target.source.mediaType} size={24} />
        </span>
        <div className="preview-file-title">
          <strong title={target.source.name}>{target.source.name}</strong>
          <small title={t("referenceVersion", target.source.versionId)}>
            {t("readOnlyPreview")}
          </small>
        </div>
        {kind !== "table" && kind !== "image" && (
          <button
            type="button"
            className="preview-icon-button"
            aria-label={t("findText")}
            title={t("findText")}
            aria-expanded={searchOpen}
            onClick={() => setSearchOpen(!searchOpen)}
          >
            <Search size={18} />
          </button>
        )}
        <button
          type="button"
          className="preview-icon-button"
          aria-label={t("downloadFile")}
          title={t("downloadFile")}
          onClick={onDownload}
        >
          <Download size={18} />
        </button>
        <div className="preview-more">
          <button
            type="button"
            className="preview-icon-button"
            aria-label={t("morePreviewActions")}
            title={t("more")}
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen(!moreOpen)}
          >
            <MoreHorizontal size={19} />
          </button>
          {moreOpen && (
            <div className="preview-more-menu">
              {kind !== "table" && (
                <button
                  type="button"
                  disabled={!ready}
                  onClick={() => {
                    setMode("region");
                    setSelection(undefined);
                    setMoreOpen(false);
                  }}
                >
                  <Scan size={16} />
                  {t("selectArea")}
                </button>
              )}
              {kind !== "table" && (
                <button
                  type="button"
                  disabled={!ready}
                  onClick={() => {
                    setSelection({ kind: "page", page });
                    setMoreOpen(false);
                  }}
                >
                  <Quote size={16} />
                  {t("referenceWholePage")}
                </button>
              )}
              <p>
                {kind === "docx" || kind === "pptx"
                  ? t("previewLayoutHint")
                  : t("referenceVersionHint")}
              </p>
            </div>
          )}
        </div>
        <button
          type="button"
          className="preview-icon-button"
          aria-label={t("closeFilePreview")}
          title={t("backToConversation")}
          onClick={onClose}
        >
          <X size={19} />
        </button>
      </header>
      {searchOpen && (
        <form
          className="file-preview-search"
          onSubmit={(event) => {
            event.preventDefault();
            const element = renderer.current?.pageElement();
            const index = element?.textContent?.indexOf(search) ?? -1;
            if (!element || index < 0) {
              setNotice(message("noTextMatch"));
              return;
            }
            const found: FileSelection = {
              kind: "text",
              start: index,
              end: index + search.length,
              quote: search,
              ...(["docx", "pdf", "pptx"].includes(kind ?? "") ? { page } : {}),
            };
            setMode("read");
            restoreTextSelection(element, found);
            setSelection(found);
          }}
        >
          <Search size={16} aria-hidden="true" />
          <input
            aria-label={t("findTextOnPage")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("findTextOnPage")}
          />
          <button type="submit" disabled={!ready || !search.trim()}>
            {t("find")}
          </button>
          <button
            type="button"
            className="preview-icon-button"
            aria-label={t("closeFind")}
            onClick={() => setSearchOpen(false)}
          >
            <X size={16} />
          </button>
        </form>
      )}
      {mode === "region" ? (
        <div className="preview-selection-hint">
          <Scan size={15} />
          <span>{t("areaSelectionHint")}</span>
          <button
            type="button"
            onClick={() => {
              setMode("read");
              setSelection(undefined);
              frame.current?.contentDocument?.getElementById("selection-box")?.remove();
            }}
          >
            {t("exitAreaSelection")}
          </button>
        </div>
      ) : (
        ready &&
        kind !== "table" && (
          <div className="preview-selection-hint">
            <span>{hasText ? t("textSelectionHint") : t("areaSelectionOnlyHint")}</span>
            {!hasText && (
              <button type="button" onClick={() => setMode("region")}>
                <Scan size={14} />
                {t("selectArea")}
              </button>
            )}
          </div>
        )
      )}
      {error && (
        <div role="alert" className="preview-error">
          {text(error)}
          <button
            type="button"
            onClick={() => {
              setFrameReady(false);
              setRetry((n) => n + 1);
            }}
          >
            {t("retry")}
          </button>
        </div>
      )}
      {!data && !error && <p role="status">{t("readingFile")}</p>}
      {kind === "table" && data ? (
        <FilePreviewTable
          data={data}
          name={target.source.name}
          {...(target.selection === undefined ? {} : { initialSelection: target.selection })}
          onSelection={setSelection}
        />
      ) : (
        <iframe
          key={retry}
          title={t("previewContentLabel", target.source.name)}
          ref={frame}
          sandbox="allow-same-origin"
          srcDoc={previewFrameHtml.replace("<html>", `<html lang="${locale}">`)}
          onLoad={() => setFrameReady(true)}
        />
      )}
      {data && !ready && kind !== "table" && !error && (
        <p role="status">{t("generatingPreview")}</p>
      )}
      {kind !== "table" && (
        <footer className="preview-navigation">
          <div className="preview-page-controls">
            <button
              type="button"
              className="preview-icon-button"
              aria-label={t("previousPage")}
              disabled={busy || page <= 1}
              onClick={() => void changePage(page - 1)}
            >
              <ChevronLeft size={17} />
            </button>
            <select
              aria-label={t("previewPageNumber")}
              value={page}
              disabled={busy || pages === 1}
              onChange={(event) => void changePage(Number(event.target.value))}
            >
              {Array.from({ length: pages }, (_, i) => i + 1).map((number) => (
                <option key={number} value={number}>
                  {number} / {pages}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="preview-icon-button"
              aria-label={t("nextPage")}
              disabled={busy || page >= pages}
              onClick={() => void changePage(page + 1)}
            >
              <ChevronRight size={17} />
            </button>
          </div>
          <select
            aria-label={t("previewZoom")}
            value={zoom}
            onChange={(event) => setZoom(Number(event.target.value))}
          >
            <option value={0}>{t("fitWidth")}</option>
            {[75, 100, 125, 150, 200].map((value) => (
              <option key={value} value={value}>
                {value}%
              </option>
            ))}
          </select>
        </footer>
      )}
      {selection && anchor && (
        <div
          className="preview-reference-popover"
          role="toolbar"
          aria-label={t("selectionActions")}
          style={{ left: anchor.left, top: anchor.top }}
          onPointerDown={(event) => event.preventDefault()}
        >
          <button
            type="button"
            aria-label={t("referenceInConversation")}
            title={fileReferenceLabel(target.source, selection, t)}
            disabled={disabled || busy || (kind !== "table" && !ready)}
            onClick={() => void addReference()}
          >
            <Quote size={17} fill="currentColor" />
            {busy ? t("processing") : t("reference")}
          </button>
        </div>
      )}
      <div className={`preview-toast${notice ? " is-visible" : ""}`} role="status">
        {text(notice)}
      </div>
      {reply && <div className="file-preview-mobile-reply">{reply}</div>}
    </section>
  );
}

function drawRegion(element: HTMLElement, selection: Extract<FileSelection, { kind: "region" }>) {
  element.ownerDocument.getElementById("selection-box")?.remove();
  const box = element.ownerDocument.createElement("div");
  box.id = "selection-box";
  Object.assign(box.style, {
    left: `${selection.x * 100}%`,
    top: `${selection.y * 100}%`,
    width: `${selection.width * 100}%`,
    height: `${selection.height * 100}%`,
  });
  element.append(box);
  for (const corner of ["top-left", "top-right", "bottom-left", "bottom-right"]) {
    const handle = element.ownerDocument.createElement("span");
    handle.setAttribute("data-corner", corner);
    Object.assign(handle.style, {
      position: "absolute",
      width: "14px",
      height: "14px",
      background: "#fff",
      border: "2px solid var(--action-primary, #345447)",
      borderRadius: "50%",
      pointerEvents: "auto",
      touchAction: "none",
      cursor: "crosshair",
      [corner.includes("left") ? "left" : "right"]: "-8px",
      [corner.includes("top") ? "top" : "bottom"]: "-8px",
    });
    box.append(handle);
  }
}
function restoreTextSelection(
  element: HTMLElement,
  selection: Extract<FileSelection, { kind: "text" }>,
) {
  const text = element.textContent ?? "";
  let start =
    text.slice(selection.start, selection.end) === selection.quote
      ? selection.start
      : text.indexOf(`${selection.prefix ?? ""}${selection.quote}`);
  if (start < 0) return;
  if (text.slice(selection.start, selection.end) !== selection.quote)
    start += selection.prefix?.length ?? 0;
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let node = walker.nextNode();
  const range = element.ownerDocument.createRange();
  let began = false;
  while (node) {
    const length = node.textContent?.length ?? 0;
    // 节点交界处从下一个文字节点起选，避免 PDF 文本层把前一行换行包含进来。
    if (!began && offset + length > start) {
      range.setStart(node, start - offset);
      began = true;
    }
    if (began && offset + length >= start + selection.quote.length) {
      range.setEnd(node, start + selection.quote.length - offset);
      const current = element.ownerDocument.getSelection();
      current?.removeAllRanges();
      current?.addRange(range);
      break;
    }
    offset += length;
    node = walker.nextNode();
  }
}
async function captureSelection(
  element: HTMLElement | undefined,
  selection: FileSelection,
): Promise<string> {
  if (!element) throw new LocalError("previewNotReady");
  const { toCanvas } = await import("html-to-image");
  const width = element.offsetWidth,
    height = element.offsetHeight;
  const canvas = await toCanvas(element, {
    pixelRatio: Math.min(1.5, 2000 / Math.max(width, height)),
    skipFonts: true,
    backgroundColor: "white",
    filter: (node) => !(node.nodeType === 1 && (node as Element).id === "selection-box"),
  });
  const area = selection.kind === "region" ? selection : { x: 0, y: 0, width: 1, height: 1 };
  const cropped = document.createElement("canvas");
  cropped.width = Math.max(1, Math.round(canvas.width * area.width));
  cropped.height = Math.max(1, Math.round(canvas.height * area.height));
  const context = cropped.getContext("2d");
  if (!context) throw new LocalError("screenshotUnsupported");
  context.drawImage(
    canvas,
    canvas.width * area.x,
    canvas.height * area.y,
    canvas.width * area.width,
    canvas.height * area.height,
    0,
    0,
    cropped.width,
    cropped.height,
  );
  const result = cropped.toDataURL("image/png");
  if (result.length > 2 * 1024 * 1024) throw new LocalError("screenshotTooLarge");
  return result;
}
