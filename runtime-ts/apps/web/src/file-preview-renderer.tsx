import { zh, type Translate, LocalError } from "./i18n/copy.js";
import { Component, type ReactNode, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkCjkEmphasis } from "@hoox/chat-ui/markdown";
import type { FilePreviewKind } from "@hoox/protocol/file-references";
import { prepareOfficePreview } from "./file-preview-office.js";

export type PreviewRenderer = {
  pageCount: number;
  pageElement: () => HTMLElement;
  showPage: (page: number) => Promise<void>;
  dispose: () => void;
};
export const previewFrameHtml = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'"><style>
*{box-sizing:border-box}html,body{margin:0;background:var(--surface-sunken,#f2f0ed);color:#1c1d1c;font:16px/1.65 system-ui,sans-serif}body{padding:24px 16px}#page{position:relative;background:#ffffff;color:#1c1d1c;color-scheme:light;min-height:100px;margin:0 auto;width:fit-content;min-width:100%;overflow:hidden;border-radius:3px;box-shadow:0 1px 4px #0000000d}::selection{background:var(--preview-selection,#bdd5c9)}pre{margin:0;padding:24px;white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.7 ui-monospace,monospace;color:#1c1d1c}.markdown{padding:24px;max-width:850px;color:#1c1d1c}img{max-width:100%}table{border-collapse:collapse;background:#ffffff;color:#1c1d1c}td,th{border:1px solid #d9dddb;padding:6px;color:#1c1d1c}.textLayer{position:absolute;inset:0;overflow:clip;opacity:1;line-height:1;text-align:initial;transform-origin:0 0;caret-color:CanvasText;z-index:2}.textLayer :is(span,br){color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0 0}.textLayer span.markedContent{top:0;height:0}.textLayer ::selection{background:var(--preview-selection,#bdd5c9)}#selection-box{position:absolute;pointer-events:none;border:2px solid var(--action-primary,#345447);background:color-mix(in srgb,var(--action-primary,#345447) 12%,transparent);z-index:10000}mark{background:#ffe697;color:#1c1d1c}.docx-wrapper{padding:0!important;background:#ffffff!important;color:#1c1d1c}.docx-wrapper>section.docx{margin:0!important;box-shadow:none!important}a{pointer-events:none;color:inherit}.preview-code{counter-reset:line}.preview-code>span{display:block;counter-increment:line}.preview-code>span:before{content:counter(line);display:inline-block;width:3em;color:#6b7485;user-select:none}.preview-code .keyword{color:#8052b8}
</style></head><body><div id="page"></div></body></html>`;

const portableDocxBullets = new Map([
  ["symbol:\uF0B7", "•"],
  ["wingdings:\uF0A7", "▪"],
]);

type DocxNumbering = {
  format?: string;
  levelText?: string;
  bullet?: unknown;
  rStyle: Record<string, string>;
};

// Markdown 渲染抛错时，React 会卸载整棵子树且不会再提交；这里把错误交给 renderPreview，避免它一直等待。
class MarkdownBoundary extends Component<
  { onError: (error: unknown) => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: unknown) {
    this.props.onError(error);
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

// 渲染在 DOM 提交后同步调用一次，用于通知 renderPreview 内容已经就绪；不输出任何 DOM。
function CommitSignal({ onCommit }: { onCommit: () => void }) {
  useLayoutEffect(() => {
    onCommit();
  }, [onCommit]);
  return null;
}

export async function renderPreview(
  data: ArrayBuffer,
  kind: Exclude<FilePreviewKind, "table">,
  doc: Document,
  signal: AbortSignal,
  t: Translate = zh,
): Promise<PreviewRenderer> {
  const root = doc.getElementById("page");
  if (root === null) throw new LocalError("previewContainerNotReady");
  root.replaceChildren();
  let dispose = () => {};
  let pageElement = () => root;
  let showPage = async (_page: number) => {};
  let pageCount = 1;
  if (kind === "image") {
    const image = doc.createElement("img");
    const url = URL.createObjectURL(new Blob([data]));
    dispose = () => URL.revokeObjectURL(url);
    image.src = url;
    image.alt = t("filePreview");
    image.dataset.previewBitmap = "";
    image.style.display = "block";
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new LocalError("imageDecodeError"));
      root.append(image);
    });
    if (image.naturalWidth * image.naturalHeight > 40_000_000) {
      dispose();
      throw new LocalError("imageDimensionsLimit");
    }
  } else if (kind === "pdf") {
    const pdfjs = await import("pdfjs-dist");
    const { default: pdfStyles } = await import("pdfjs-dist/web/pdf_viewer.css?inline");
    const style = doc.createElement("style");
    style.textContent = pdfStyles;
    doc.head.append(style);
    const { default: workerUrl } = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    const task = pdfjs.getDocument({
      data: new Uint8Array(data.slice(0)),
      enableXfa: false,
      stopAtErrors: true,
    });
    const abort = () => {
      void task.destroy();
    };
    signal.addEventListener("abort", abort, { once: true });
    const pdf = await task.promise;
    let textLayer: InstanceType<typeof pdfjs.TextLayer> | undefined;
    dispose = () => {
      style.remove();
      signal.removeEventListener("abort", abort);
      textLayer?.cancel();
      void task.destroy();
    };
    pageCount = pdf.numPages;
    showPage = async (page) => {
      textLayer?.cancel();
      root.replaceChildren();
      const item = await pdf.getPage(page);
      const base = item.getViewport({ scale: 1 });
      const viewport = item.getViewport({
        scale: Math.min(1.5, 1400 / base.width, 2000 / base.height),
      });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      root.style.width = `${viewport.width}px`;
      root.style.minWidth = "0";
      await item.render({ canvas, viewport }).promise;
      // 禁脚本的 iframe 将 canvas 视为回退内容；在父文档离屏绘制，再以惰性图片进入隔离预览。
      const bitmap = doc.createElement("img");
      bitmap.src = canvas.toDataURL("image/png");
      bitmap.alt = t("pageNumber", page);
      bitmap.dataset.previewBitmap = "";
      bitmap.style.display = "block";
      bitmap.width = canvas.width;
      bitmap.height = canvas.height;
      root.append(bitmap);
      canvas.width = 0;
      canvas.height = 0;
      root.style.setProperty("--scale-round-x", "1px");
      root.style.setProperty("--scale-round-y", "1px");
      const layer = doc.createElement("div");
      layer.className = "textLayer";
      layer.style.setProperty("--scale-factor", String(viewport.scale));
      layer.style.setProperty("--total-scale-factor", String(viewport.scale));
      root.append(layer);
      textLayer = new pdfjs.TextLayer({
        textContentSource: await item.getTextContent(),
        container: layer,
        viewport,
      });
      await textLayer.render();
    };
  } else if (kind === "docx") {
    const prepared = await prepareOfficePreview(data);
    const { parseAsync, renderDocument } = await import("docx-preview");
    const options = {
      useBase64URL: true,
      renderAltChunks: false,
      renderComments: false,
      ignoreLastRenderedPageBreak: false,
      experimental: false,
    };
    const parsed: { numberingPart?: { domNumberings: DocxNumbering[] } } = await parseAsync(
      prepared,
      options,
    );
    // docx-preview 直接把编号级别文字写入 CSS。转换符号字体的私用区码位，避免依赖本机字体。
    for (const level of parsed.numberingPart?.domNumberings ?? []) {
      if (level.format !== "bullet" || level.bullet || !level.levelText) continue;
      const font = level.rStyle["font-family"]?.split(",")[0]?.replace(/['"]/gu, "").trim();
      const marker = portableDocxBullets.get(`${font?.toLowerCase()}:${level.levelText}`);
      if (marker === undefined) continue;
      level.levelText = marker;
      level.rStyle = { ...level.rStyle, "font-family": "sans-serif" };
    }
    root.append(...(await renderDocument(parsed, options)));
    const pages = [...root.querySelectorAll<HTMLElement>("section.docx")];
    if (pages.length === 0) throw new LocalError("noPreviewablePages");
    pageCount = pages.length;
    let current = pages[0] ?? root;
    pageElement = () => current;
    showPage = async (page) => {
      pages.forEach((element, index) => {
        element.style.display = index === page - 1 ? "" : "none";
      });
      current = pages[page - 1] ?? root;
    };
  } else if (kind === "pptx") {
    const prepared = await prepareOfficePreview(data);
    const { PptxViewer, RECOMMENDED_ZIP_LIMITS } = await import("@aiden0z/pptx-renderer");
    root.style.width = "960px";
    root.style.minWidth = "0";
    const viewer = await PptxViewer.open(prepared, root, {
      renderMode: "slide",
      width: 960,
      fitMode: "contain",
      zipLimits: RECOMMENDED_ZIP_LIMITS,
      lazyMedia: true,
      lazySlides: true,
      pdfjs: false,
      signal,
    });
    pageCount = viewer.slideCount;
    showPage = async (page) => {
      await viewer.renderSlide(page - 1);
    };
    dispose = () => viewer.destroy();
  } else {
    if (data.byteLength > 2 * 1024 * 1024) throw new LocalError("textPreviewLimit");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    if (kind === "markdown") {
      root.className = "markdown";
      const reactRoot = createRoot(root);
      // 等待 React 真正提交后再返回：布局阶段 effect 在 DOM 更新之后同步执行。调用方会在返回后追加框选框，
      // 若提前返回，React 随后的首次提交会清空容器并吞掉框选框。中止时也要结束等待，避免悬挂。
      const committed = new Promise<void>((resolve, reject) => {
        signal.addEventListener("abort", () => resolve(), { once: true });
        reactRoot.render(
          <MarkdownBoundary onError={reject}>
            <ReactMarkdown
              remarkPlugins={[remarkGfm, remarkCjkEmphasis]}
              skipHtml
              components={{
                img: ({ alt }) => (
                  <span data-preview-image-alt={alt ?? ""}>{t("imageAltFallback", alt)}</span>
                ),
                a: ({ children }) => <span>{children}</span>,
              }}
            >
              {text}
            </ReactMarkdown>
            <CommitSignal onCommit={() => resolve()} />
          </MarkdownBoundary>,
        );
      });
      dispose = () => reactRoot.unmount();
      await committed;
    } else {
      const pre = doc.createElement("pre");
      if (kind === "code") {
        pre.className = "preview-code";
        const lines = text.split("\n");
        for (const [index, line] of lines.entries()) {
          const span = doc.createElement("span");
          span.dataset.line = String(index + 1);
          for (const piece of line.split(
            /(\b(?:const|let|var|function|return|if|else|class|import|export|from|def|for|while|async|await|true|false|null|None|SELECT|FROM|WHERE)\b)/u,
          )) {
            const token = doc.createElement("span");
            token.textContent = piece;
            if (
              /^(?:const|let|var|function|return|if|else|class|import|export|from|def|for|while|async|await|true|false|null|None|SELECT|FROM|WHERE)$/u.test(
                piece,
              )
            )
              token.className = "keyword";
            span.append(token);
          }
          if (index < lines.length - 1) span.append(doc.createTextNode("\n"));
          pre.append(span);
        }
      } else pre.textContent = text;
      root.append(pre);
    }
  }
  if (signal.aborted) {
    dispose();
    throw new DOMException(zh("previewClosed"), "AbortError");
  }
  await showPage(1);
  return { pageCount, pageElement, showPage, dispose };
}
