import { tr, onLocaleChange } from "./locale.js";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const cl = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v)),
  mix = (a, b, p) => a + (b - a) * p,
  ez = (p) => p * p * (3 - 2 * p);
const box = (x, y, w, h) => `M${x} ${y}h${w}v${h}h${-w}Z`,
  jit = [0.05, 0.34, 0.14, 0.5, 0.22, 0.42, 0.08, 0.3, 0.18, 0.46];
const K = {
  sun(c, p, W, H) {
    const sun = c.querySelector(".sun"),
      rd = c.querySelector(".ride"),
      s = sun.offsetWidth || 1,
      cx = rd.offsetLeft + sun.offsetLeft + s / 2,
      cy = rd.offsetTop + sun.offsetTop + s / 2,
      far = 2.05 * Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy)),
      q = cl(p / 0.8);
    const scale = 1 + q ** 1.6 * (far / s - 1);
    sun.style.transform = `scale(${scale})`;
    // 圆日在文字下层，马才能从文字后面跑过；展开时按圆日的范围遮掉文字，否则会与第一章叠字
    // 章节上移了 1 像素，停在页首时 q 也略大于 0
    const r = ((s * scale) / 2) * cl((q - 0.01) * 8);
    for (const text of c.querySelectorAll("h1, .call"))
      text.style.maskImage = r
        ? `radial-gradient(circle at ${cx - text.offsetLeft}px ${cy - text.offsetTop}px, transparent ${r}px, #000 ${r + 1}px)`
        : "";
    c.querySelector(".lines").style.opacity = cl(1 - q * 5);
    // 马已定格，原地淡出，给展开的圆日让位
    rd.style.setProperty("--horse", cl((0.68 - q) / 0.33));
    c.querySelector(".pause").style.visibility = q > 0.25 ? "hidden" : "";
    c.querySelector("header").style.color = q > 0.75 ? "#0B3D2E" : "";
    const B = c.querySelector(".B"),
      o = cl((p - 0.6) / 0.25);
    B.style.opacity = o;
    B.style.transform = `translateY(${(1 - o) * 60}px)`;
  },
  cursor(c, p, W, H) {
    const B = c.querySelector(".B"),
      i = c.querySelector(".cmd i"),
      x = i.offsetLeft,
      y = i.offsetTop,
      q = p ** 2.2;
    B.style.clipPath =
      p >= 1
        ? "none"
        : `inset(${mix(y, 0, q)}px ${mix(W - x - i.offsetWidth, 0, q)}px ${mix(H - y - i.offsetHeight, 0, q)}px ${mix(x, 0, q)}px)`;
  },
  lines(c, p, W, H) {
    const N = 11,
      h = H / N,
      B = c.querySelector(".B");
    let d = "";
    for (let i = 0; i < N; i++) {
      const t = ez(cl(p * 2 - (N - 1 - i) / (N - 1))) * (h + 1);
      if (t > 0.3) d += box(0, (i + 1) * h - t, W, t);
    }
    B.style.clipPath = p >= 1 ? "none" : `path("${d || "M0 0h0v0Z"}")`;
  },
  door(c, p) {
    const q = ez(p),
      [l, r] = c.querySelectorAll(".half");
    l.style.transform = `translateX(${-q * 101}%)`;
    r.style.transform = `translateX(${q * 101}%)`;
    c.querySelector(".A").style.visibility = p >= 1 ? "hidden" : "";
  },
  box(c, p, W, H) {
    const q = ez(p),
      s = Math.min(W * 0.3, H * 0.27),
      m = Math.max(W * 0.05, 20),
      t = W < 760 ? H * 0.32 : H * 0.14,
      A = c.querySelector(".A"),
      sp = A.firstElementChild;
    A.style.clipPath = `inset(${mix(0, t, q)}px ${mix(0, W < 760 ? W - m - s : m, q)}px ${mix(0, H - t - s, q)}px ${mix(0, W < 760 ? m : W - m - s, q)}px round ${mix(0, 32, q)}px)`;
    sp.style.left = (W < 760 ? m : W - m - s) + "px";
    sp.style.width = s + "px";
    sp.style.top = t + s / 2 + "px";
    sp.style.transform = "translateY(-50%)";
    sp.style.opacity = cl((p - 0.75) / 0.25);
  },
  horse(c, p, W, H) {
    const ho = c.querySelector(".horse2"),
      w = ho.offsetWidth,
      B = c.querySelector(".B"),
      x = mix(W, -w - W * 0.62, p),
      N = jit.length,
      h = H / N;
    let d = "";
    jit.forEach((j, i) => {
      const e = cl(x + w * 0.86 + j * W, 0, W);
      if (e < W) d += box(e, i * h, W - e, h + 1);
    });
    ho.style.visibility = p > 0 && p < 1 ? "visible" : "hidden";
    ho.style.transform = `translate(${x}px,-50%)`;
    B.style.clipPath = p >= 1 ? "none" : `path("${d || "M0 0h0v0Z"}")`;
  },
};
const cuts = $$(".cut"),
  clock = $(".clock"),
  ci = clock.querySelector("i"),
  ct = clock.querySelector("span");
let q = 0;
function roll() {
  q = 0;
  if (!document.documentElement.classList.contains("mo")) return;
  const W = document.documentElement.clientWidth,
    H = innerHeight;
  let min = 0;
  cuts.forEach((c, k) => {
    const r = c.getBoundingClientRect(),
      P = c.firstElementChild.offsetHeight,
      p = cl(-r.top / Math.max(1, r.height - P) / 0.82);
    K[c.dataset.k](c, p, W, P);
    if ("cursor lines horse".includes(c.dataset.k))
      c.querySelector(".B").style.visibility = p > 0 ? "" : "hidden";
    const t = +c.dataset.t,
      n = cuts[k + 1];
    if (p > 0.5 && n) {
      const e = n.getBoundingClientRect().top,
        a = c.getBoundingClientRect().top,
        f = cl(-a / (e - a));
      min = mix(t, +n.dataset.t, f);
    } else if (p > 0.5) min = 10;
  });
  clock.classList.toggle(
    "on",
    scrollY > H * 0.6 && $("footer").getBoundingClientRect().top > H * 0.8,
  );
  ci.style.setProperty("--t", min);
  ct.textContent =
    min >= 9.95 ? tr("10 分钟，交付") : tr("第 {minute} 分钟").replace("{minute}", Math.floor(min));
}
const go = () => {
  if (!q) q = requestAnimationFrame(roll);
};
addEventListener("scroll", go, { passive: true });
addEventListener("resize", go);
onLocaleChange(roll);
document.fonts && document.fonts.ready.then(go);
const motion = matchMedia("(prefers-reduced-motion: reduce)");
function updateMotion() {
  document.documentElement.classList.toggle("mo", !motion.matches);
  if (motion.matches) {
    for (const cut of cuts) {
      for (const element of cut.querySelectorAll(
        ".A, .B, .crate span, h1, .call, .sun, .ride, .lines, .pause, header, .half, .horse2",
      )) {
        element.removeAttribute("style");
      }
    }
    clock.classList.remove("on");
  }
  roll();
}
motion.addEventListener("change", updateMotion);
updateMotion();
