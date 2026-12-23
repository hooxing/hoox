import { idle } from "./horse/hero.js";
import { onLocaleChange, restoreScroll } from "./locale.js";

const frames = new Map([
  ["slot-agent", ["admin", "agent"]],
  ["slot-evaluate", ["admin", "evaluate"]],
  ["slot-screening", ["admin", "screening"]],
  ["slot-branding", ["admin", "branding"]],
  ["slot-branded", ["workspace", "branded"]],
  ["slot-run", ["workspace", "run"]],
]);

function mountPreview(slot, entry, surface) {
  const frame = document.createElement("iframe");
  frame.setAttribute("credentialless", "");
  frame.referrerPolicy = "no-referrer";
  let lifecycle;
  let replayed = false;

  function navigate() {
    lifecycle?.abort();
    frame.title = slot.dataset.previewTitle;
    const params = new URLSearchParams({ lang: document.documentElement.lang, surface });
    frame.src = `/landing-preview/${entry}.html?${params}`;
  }

  frame.addEventListener("load", () => {
    const doc = frame.contentDocument;
    const root = doc?.getElementById("root");
    if (!root) return;
    const inner = frame.contentWindow;
    lifecycle?.abort();
    lifecycle = new AbortController();
    const { signal } = lifecycle;

    function updateViewport() {
      const rect = frame.getBoundingClientRect();
      const top = Math.max(0, -rect.top);
      const height = Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(0, rect.top));
      doc.documentElement.style.setProperty("--preview-visible-top", `${Math.round(top)}px`);
      doc.documentElement.style.setProperty("--preview-visible-height", `${Math.floor(height)}px`);
    }

    function resize() {
      if (signal.aborted) return;
      const contentHeight = root.getBoundingClientRect().height;
      if (contentHeight > 0) {
        const height = `${Math.ceil(contentHeight)}px`;
        if (frame.style.height !== height) {
          frame.style.height = height;
          slot.classList.add("is-loaded");
          restoreScroll();
        }
      }
      updateViewport();
    }

    const sizeObserver = new ResizeObserver(resize);
    sizeObserver.observe(root);
    window.addEventListener("scroll", updateViewport, { passive: true, signal });
    window.addEventListener("resize", resize, { passive: true, signal });
    signal.addEventListener("abort", () => sizeObserver.disconnect());
    void doc.fonts.ready.then(resize);
    resize();

    if (surface === "run" && !replayed && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      let inView = false;
      const visible = new IntersectionObserver(
        ([entry]) => {
          inView = entry.intersectionRect.height >= 310;
          play();
        },
        { threshold: [0, 0.25, 0.4, 0.55] },
      );
      function play() {
        if (!inView || replayed || !doc.documentElement.hasAttribute("data-replay-ready")) return;
        replayed = true;
        visible.disconnect();
        inner.dispatchEvent(new inner.Event("preview-replay"));
      }
      inner.addEventListener("preview-ready", play, { signal });
      visible.observe(frame);
      signal.addEventListener("abort", () => visible.disconnect());
    }
  });

  navigate();
  slot.append(frame);
  onLocaleChange(navigate);
}

const loadNearby = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      loadNearby.unobserve(target);
      mountPreview(target, ...frames.get(target.id));
    }
  },
  { rootMargin: "850px 0px" },
);

// 展示页共有 2 MB 多的脚本，第一张在首屏就落在加载范围内。等马停下或访客开始滚动再加载
const scrolled = new Promise((resolve) => {
  addEventListener("scroll", resolve, { once: true, passive: true });
});
void Promise.race([idle, scrolled]).then(() => {
  for (const id of frames.keys()) loadNearby.observe(document.getElementById(id));
});
