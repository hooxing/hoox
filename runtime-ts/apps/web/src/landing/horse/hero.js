// 首屏机械马：影片够播完时从右侧跑进来，停在终态。
// 约 2.5 秒内没能起跑时，样式表会直接显示终态静图（不依赖脚本），之后不再自动起跑，访客可以点播放。
import { onLocaleChange, tr } from "../locale.js";
import { createFilm, place } from "./film.js";
import filmUrl from "./film.mp4?url";
import filmPhoneUrl from "./film-phone.mp4?url";
import { openMovie } from "./movie.js";

const canvas = document.querySelector(".horse");
const ride = canvas.parentElement;
const still = ride.querySelector(".horse-still");
const pin = canvas.closest(".pin");
const button = document.querySelector(".pause");
const icon = button.querySelector("path");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const small = matchMedia("(max-width: 760px), (max-height: 500px)");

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
/** 马高占首屏高的上限和下限。 */
const TARGET = 0.72;
const FLOOR = 0.24;
/** 毫秒：跑到一半多久没有新画面就改放静图。 */
const STALL = 4000;
/** 毫秒：主线程卡顿时动画每次最多前进多少，宁可慢一点也不跳。 */
const STEP = 50;
/** 秒：影片帧间隔的一半，取离当前时刻最近的一帧。 */
const HALF = 1 / 120;

/** 影片是不是手机版，打开影片时确定。 */
let phone = small.matches;
let film;
let movie;
let broken = false;
let calm = false;
let visible = false;
/** 访客或自动起跑希望它在播。 */
let wanted = true;
/** 访客点过播放，不再受「静图出现后不自动起跑」限制。 */
let asked = false;
let running = false;
let ended = false;
let spot;
let release;
/** 马停下、改放静图或离开视口后兑现。加载量大的内容等它，免得和影片抢带宽、起跑时占住主线程。 */
export const idle = new Promise((resolve) => {
  release = resolve;
});
/** 播放进度（秒）、上一次刷新和上一次有新画面的时刻，以及已预约的下一次刷新。 */
let time = 0;
let last = 0;
let fresh = 0;
let next = 0;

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

/** 静图是不是手机版，取景与影片一样分两种。还没取到时按屏幕判断。 */
const isPhoneStill = () => (still.naturalWidth ? still.naturalWidth < 1000 : small.matches);

function layout() {
  spot = findSpot();
  const px = (box) =>
    Object.fromEntries(Object.entries(box).map(([key, value]) => [key, `${value}px`]));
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
  film?.resize(pin.clientWidth, pin.clientHeight);
  const box = place(isPhoneStill(), spot);
  box.left -= ride.offsetLeft;
  box.top -= ride.offsetTop;
  Object.assign(still.style, px(box));
}

/** 正在播放，或者准备好就会播放。 */
const active = () => wanted && !ended;

function label() {
  const on = active();
  icon.setAttribute("d", on ? "M2 1h3v10H2zM7 1h3v10H7z" : "M3 1l8 5-8 5z");
  button.setAttribute("aria-label", tr(on ? "暂停动画" : "播放动画"));
  still.alt = canvas.getAttribute("aria-label");
}

/** 静图是否已经露出来。图片取不到时不算，影片来了仍可以跑。 */
const showing = () =>
  getComputedStyle(still).visibility === "visible" && !(still.complete && !still.naturalWidth);

/** 放终态静图并停下。显示后不再自动起跑；final 为真时不能再播放，隐藏按钮。 */
function rest(final) {
  wanted = false;
  asked = false;
  running = false;
  ended = true;
  release();
  ride.classList.remove("is-live");
  ride.classList.add("is-rest");
  ride.classList.toggle("is-still", final);
  layout();
  label();
}

function fail(error) {
  if (broken) return;
  console.warn("机械马无法播放，改用静图", error);
  broken = true;
  movie?.close();
  rest(true);
}

/** 播完后停在末帧，再平顺换成更清晰的静图。 */
function finish() {
  ended = true;
  running = false;
  release();
  label();
  still.decode().then(
    () => {
      if (ended && !broken && isPhoneStill() === phone) film.settle(still);
    },
    // 静图没取到就停在末帧
    () => undefined,
  );
}

/** 画出此刻该显示的帧。 */
function show() {
  const frame = movie.take(time + HALF);
  if (!frame) return false;
  const at = frame.timestamp / 1e6;
  film.draw(frame);
  if (at >= movie.end() - HALF) finish();
  return true;
}

function tick(now) {
  if (!running) return;
  const step = Math.min(STEP, now - last) / 1000;
  last = now;
  // 没有解码好的帧时停在原地等，不跳帧
  const head = movie.head();
  if (head !== undefined) time = Math.min(time + step, head);
  if (show()) fresh = now;
  else if (now - fresh > STALL) rest(false);
  if (running) next = requestAnimationFrame(tick);
}

function sync() {
  if (broken || calm || !film) return;
  if (!visible || document.hidden || !active()) {
    running = false;
    cancelAnimationFrame(next);
    return;
  }
  if (running) return;
  if (!ride.classList.contains("is-live")) {
    if (!movie.ready()) return;
    if (!asked && showing()) {
      rest(false);
      return;
    }
    // 上传首帧和首次绘制最慢，画完才显示画布；同一次刷新里撤下静图，画面里不会有两匹马
    time = 0;
    if (!show()) return;
    ride.classList.remove("is-rest");
    ride.classList.add("is-live");
  }
  running = true;
  next = requestAnimationFrame((now) => {
    last = fresh = now;
    tick(now);
  });
}

/** 影片由脚本下载，不在 HTML 里预加载：WebKit 不复用还没下完的预加载，会下两遍；预加载还会和脚本、静图抢带宽。 */
function open() {
  phone = small.matches;
  movie = openMovie(phone ? filmPhoneUrl : filmUrl, { onChange: sync, onError: fail });
  // 建 WebGL 上下文和编译着色器会占住主线程，个别设备上很慢，让页面先画出来
  requestAnimationFrame(() => setTimeout(prepare));
}

function prepare() {
  if (broken) return;
  try {
    film = createFilm({ canvas, phone, spot: () => spot, playing: () => running });
  } catch (error) {
    fail(error);
    return;
  }
  layout();
  sync();
}

function update() {
  // 只在这里读取：Chromium 中若在事件派发前读过 matches，change 事件就不再触发
  calm = reduced.matches;
  if (broken) return;
  if (calm) {
    rest(true);
    return;
  }
  // 运行中关闭「减少动态效果」不自动起跑，留着静图等访客点播放
  ride.classList.remove("is-still");
  if (!movie) open();
}

button.addEventListener("click", () => {
  wanted = !active();
  if (!wanted) release();
  else {
    asked = true;
    if (ended) {
      ended = false;
      // 静图或末帧留到新的首帧画好为止
      ride.classList.toggle("is-rest", !ride.classList.contains("is-live"));
      movie.rewind();
      time = 0;
    }
  }
  label();
  sync();
});
canvas.addEventListener("webglcontextlost", () => fail(new Error("WebGL 上下文丢失")));
still.addEventListener("load", layout);
// 样式表的期限到了，静图已经露出来
still.addEventListener("animationend", () => {
  if (!asked && !ride.classList.contains("is-live") && showing()) rest(false);
});
onLocaleChange(() => {
  label();
  requestAnimationFrame(layout);
});
reduced.addEventListener("change", update);
document.addEventListener("visibilitychange", sync);
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
  if (!visible) release();
  sync();
}).observe(pin);
const resized = new ResizeObserver(layout);
resized.observe(pin);
resized.observe(ride);
void document.fonts?.ready.then(layout);
layout();
drawSun();
label();
update();
