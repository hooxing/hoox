// 首屏机械马：文字先显示，播放器和模型同时下载；一时没准备好就先放终态静图，准备好后静图淡出、马跑入。
// 减少动态效果、没有 WebGL、加载失败或上下文丢失时一直放静图。
import { onLocaleChange, tr } from "../locale.js";
import modelUrl from "./horse.glb?url";
import stillUrl from "./still.webp?url";
import smallUrl from "./still-small.webp?url";

const canvas = document.querySelector(".horse");
const ride = canvas.parentElement;
const pin = canvas.closest(".pin");
const button = document.querySelector(".pause");
const icon = button.querySelector("path");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const still = document.createElement("img");
still.className = "horse-still";

/** 终态轮廓：从耳尖到蹄底等分 16 行，每行 [最左, 最右]，以马高为 1、外框中心为 0。更换终态姿势后须重测。 */
const SHAPE = [
  [-0.248, -0.098],
  [-0.28, -0.055],
  [-0.315, -0.033],
  [-0.325, -0.014],
  [-0.315, 0.003],
  [-0.229, 0.066],
  [-0.274, 0.229],
  [-0.277, 0.274],
  [-0.32, 0.292],
  [-0.321, 0.325],
  [-0.295, 0.311],
  [-0.28, 0.226],
  [-0.258, 0.219],
  [-0.218, 0.229],
  [-0.069, 0.232],
  [-0.083, 0.232],
];
/** still.webp 的画布尺寸和马在其中的位置。 */
const STILL = { width: 1200, height: 1300, x: 600, ground: 1180, horse: 1000 };
/** 马高占首屏高的上限和下限。 */
const TARGET = 0.72;
const FLOOR = 0.24;
/** 毫秒：等多久先放静图；文件已经到齐时再多等多久；等多久就不再自动起跑；静图至少停留多久；淡入淡出时长。 */
const WAIT = 1000;
const GRACE = 700;
const LATE = 8000;
const HOLD = 600;
const FADE = 300;

let horse;
let loading = false;
let broken = false;
let visible = false;
let wanted = true;
let spot;
let shownAt = 0;
let fade;
let leaving = false;
let arrived = false;

function drawSun() {
  const lines = document.querySelector(".lines");
  lines.width = lines.height = 854;
  const c = lines.getContext("2d");
  if (!c) return;
  c.scale(2, 2);
  c.translate(213.5, 213.5);
  c.arc(0, 0, 211, 0, 2 * Math.PI);
  c.clip();
  c.globalAlpha = 0.63;
  c.strokeStyle = "#0B3D2E";
  for (let i = 0; i < 112; i++) {
    if (i <= 36 && i % 3) continue;
    const y = -10 + i * 2.05;
    c.lineWidth = 0.12 + 1.35 * (i / 111) ** 2.6;
    c.beginPath();
    c.moveTo(-213, y);
    c.lineTo(213, y);
    c.stroke();
  }
}

/** 首屏文字和按钮的外框。按行取，短行右侧的空位可以给马用。 */
function obstacles() {
  const origin = pin.getBoundingClientRect();
  const out = [];
  const add = (r, margin) => {
    if (!r.width) return;
    out.push([
      r.left - origin.left - margin,
      r.top - origin.top - margin,
      r.right - origin.left + margin,
      r.bottom - origin.top + margin,
    ]);
  };
  const range = document.createRange();
  for (const element of pin.querySelectorAll("h1 span, .call .sub")) {
    range.selectNodeContents(element);
    for (const r of range.getClientRects()) add(r, 14);
  }
  for (const element of pin.querySelectorAll(".call .btn")) {
    add(element.getBoundingClientRect(), 12);
  }
  add(pin.querySelector("header").getBoundingClientRect(), -8);
  return out;
}

/** 在不碰文字的前提下取最大的马，同样大小时取离圆日最近的位置。 */
function findSpot() {
  const W = pin.clientWidth;
  const H = pin.clientHeight;
  const wide = W > 760;
  const sun = ride.querySelector(".sun");
  const blocks = obstacles();
  const sx = ride.offsetLeft + sun.offsetLeft + sun.offsetWidth / 2;
  const sy = ride.offsetTop + sun.offsetTop + sun.offsetHeight;
  const hits = (h, x, ground) =>
    SHAPE.some(([l, r], i) => {
      const top = ground - h + (h * i) / 16;
      return blocks.some(
        (b) => x + l * h < b[2] && x + r * h > b[0] && top < b[3] && top + h / 16 > b[1],
      );
    });
  // 手机上马的臀部可以略出画，头和前腿必须完整
  const spill = wide ? -0.01 : 0.07;
  let best;
  for (let k = TARGET; k >= FLOOR && !best; k -= 0.01) {
    const h = H * k;
    let cost = Number.POSITIVE_INFINITY;
    for (let ground = H - 14; ground > H * 0.5; ground -= 6) {
      for (let x = 0.3 * h; x + 0.32 * h <= W + spill * h; x += 6) {
        const c = Math.abs(x - sx) + 0.8 * Math.abs(ground - (sy - 0.02 * H));
        if (c < cost && !hits(h, x, ground)) {
          cost = c;
          best = { x, ground, height: h };
        }
      }
    }
  }
  best ??= { x: sx, ground: sy, height: H * FLOOR };
  // 桌面上马停在画面右侧，转弯提前到中间偏右开始
  best.lead = wide ? Math.max(0, best.x - W * 0.68) : 0;
  best.from = wide ? 0.12 : 0.3;
  return best;
}

function layout() {
  if (!horse && !still.isConnected) return;
  spot = findSpot();
  const px = (box) => {
    for (const key of Object.keys(box)) box[key] += "px";
    return box;
  };
  // 画布铺满首屏，马才能从页面右侧边缘冲进来；文字层始终在画布上方
  Object.assign(
    canvas.style,
    px({
      left: -ride.offsetLeft,
      top: -ride.offsetTop,
      width: pin.clientWidth,
      height: pin.clientHeight,
    }),
  );
  horse?.resize(pin.clientWidth, pin.clientHeight);
  const k = spot.height / STILL.horse;
  Object.assign(
    still.style,
    px({
      left: spot.x - STILL.x * k - ride.offsetLeft,
      top: spot.ground - STILL.ground * k - ride.offsetTop,
      width: STILL.width * k,
      height: STILL.height * k,
    }),
  );
}

/** 正在播放，或者准备好就会播放。 */
const active = () => (horse ? horse.playing || leaving : wanted);

function label() {
  const on = active();
  icon.setAttribute("d", on ? "M2 1h3v10H2zM7 1h3v10H7z" : "M3 1l8 5-8 5z");
  button.setAttribute("aria-label", tr(on ? "暂停动画" : "播放动画"));
  still.alt = canvas.getAttribute("aria-label");
}

/** 一直放静图，或者换回画布。 */
function showStill(on) {
  fade?.cancel();
  ride.classList.toggle("is-still", on);
  ride.classList.toggle("is-live", !on);
  if (on) {
    if (still.src) {
      // 占位的小图已经在画面里，大图解码后再替换
      const large = new Image();
      large.src = stillUrl;
      large.decode().then(
        () => {
          still.src = stillUrl;
        },
        () => undefined,
      );
    } else {
      still.src = stillUrl;
    }
    ride.append(still);
  } else {
    still.remove();
  }
  layout();
}

/** 加载期间的占位静图，播放按钮保持可用。 */
async function showPlaceholder() {
  await still.decode().catch(() => undefined);
  if (horse || broken || still.isConnected || !still.naturalWidth) return;
  ride.append(still);
  layout();
  shownAt = performance.now();
  fade = still.animate([{ opacity: 0 }, {}], { duration: FADE, easing: "ease-out" });
}

/** 静图完全淡出后马才入画，画面里不会同时有两匹。 */
async function leavePlaceholder() {
  if (leaving) return;
  leaving = true;
  label();
  try {
    await new Promise((done) => setTimeout(done, Math.max(0, shownAt + HOLD - performance.now())));
    if (ride.classList.contains("is-still")) return;
    fade = still.animate([{}, { opacity: 0 }], {
      duration: FADE,
      easing: "ease-in",
      fill: "forwards",
    });
    await fade.finished;
    if (wanted) showStill(false);
    else fade.cancel();
  } catch {
    // 淡出途中改为一直放静图时，动画被取消
  } finally {
    leaving = false;
    label();
    sync();
  }
}

function sync() {
  if (!horse || horse.ended) return;
  if (!visible || document.hidden || !wanted || broken || reduced.matches) horse.pause();
  else if (still.isConnected) void leavePlaceholder();
  else horse.play();
}

function fail(error) {
  console.warn("3D 马无法播放，改用静图", error);
  broken = true;
  horse?.pause();
  showStill(true);
}

const nextFrame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));

async function fetchModel() {
  // 静图和播放器优先，模型用剩下的带宽
  const response = await fetch(modelUrl, { priority: "low" });
  if (!response.ok) throw new Error(`模型加载失败：${response.status}`);
  return response.arrayBuffer();
}

async function load() {
  loading = true;
  try {
    if (!document.createElement("canvas").getContext("webgl2")) throw new Error("没有 WebGL 2");
    if (!still.src) still.src = smallUrl;
    // 后台标签页没有画面，从第一帧开始计时
    await nextFrame();
    setTimeout(() => {
      // 只差编译着色器时马上就能跑，放静图反而更慢
      if (arrived) setTimeout(() => void showPlaceholder(), GRACE);
      else void showPlaceholder();
    }, WAIT);
    setTimeout(() => {
      if (horse) return;
      wanted = false;
      label();
    }, LATE);
    // 首屏文字用上最终字体后，再占用带宽和主线程
    await document.fonts?.ready;
    const model = fetchModel();
    const player = import("./player.js");
    Promise.all([model, player]).then(
      () => {
        arrived = true;
      },
      // 失败由下面的 await 处理；两者都失败时只报告一次
      () => undefined,
    );
    await nextFrame();
    const { createHorse } = await player;
    canvas.addEventListener("webglcontextlost", () => fail(new Error("WebGL 上下文丢失")));
    horse = await createHorse({
      canvas,
      model,
      frame: () => spot,
      dolly: innerWidth > 760 ? 1 : 0.4,
      onChange: label,
    });
    if (broken) return;
    if (reduced.matches || !still.isConnected) showStill(reduced.matches);
    else layout();
    label();
    sync();
  } catch (error) {
    if (!broken) fail(error);
  }
}

function update() {
  if (!broken) {
    if (reduced.matches || horse) showStill(reduced.matches);
    // 还在加载时，已有的静图留作占位
    else ride.classList.remove("is-still");
    // 运行中切换「减少动态效果」不重播，直接停在终态
    if (horse) horse.finish();
  }
  if (!horse && !loading && !broken && visible && !reduced.matches) void load();
}

drawSun();
label();
update();
button.addEventListener("click", () => {
  wanted = !active();
  label();
  if (wanted && horse?.ended) horse.play();
  else sync();
});
onLocaleChange(() => {
  label();
  requestAnimationFrame(layout);
});
reduced.addEventListener("change", update);
document.addEventListener("visibilitychange", sync);
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
  if (visible && !horse && !loading) update();
  sync();
}).observe(pin);
const resized = new ResizeObserver(layout);
resized.observe(pin);
resized.observe(ride);
void document.fonts?.ready.then(layout);
