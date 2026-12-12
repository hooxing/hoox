import { onLocaleChange, restoreScroll } from "./locale.js";

let agentFrame;
let activeTab = "config";

export function selectAgentTab(tab) {
  activeTab = tab;
  if (!agentFrame) return;
  agentFrame.dataset.agentTab = tab;
  agentFrame.dispatchEvent(new Event("landing-tab"));
}

const frames = new Map([
  ["slot-admin-model", ["admin", "model"]],
  ["slot-admin-agent", ["admin", "agent"]],
  ["slot-user-app", ["workspace", "user"]],
  ["slot-chat-embed", ["chat", "chat"]],
  ["slot-run", ["workspace", "run"]],
]);

function mountPreview(slot, entry, surface) {
  const frame = document.createElement("iframe");
  frame.setAttribute("credentialless", "");
  frame.referrerPolicy = "no-referrer";
  if (surface === "agent") {
    agentFrame = frame;
    frame.dataset.agentTab = activeTab;
    frame.addEventListener("landing-tools", () =>
      document.querySelectorAll("#adm button")[1]?.click(),
    );
  }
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
        const wide = frame.clientWidth >= 560;
        const minimum = wide && surface === "model" ? 454 : wide && surface === "agent" ? 490 : 0;
        const height = `${Math.ceil(Math.max(minimum, contentHeight))}px`;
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

for (const id of frames.keys()) {
  loadNearby.observe(document.getElementById(id));
}
