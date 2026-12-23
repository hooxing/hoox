// 首屏机械马：影片在 HTML 里就开始下载，够播完时从右侧跑进来，停在终态。
// 开始不了（减少动态效果、没有 WebGL、自动播放被拒、解码失败、太久没数据）时放终态静图，不再自动起跑。
import { onLocaleChange, tr } from "../locale.js";
import { createFilm, place } from "./film.js";
import stillUrl from "./still.webp?url";
import stillPhoneUrl from "./still-phone.webp?url";

const canvas = document.querySelector(".horse");
const ride = canvas.parentElement;
const video = ride.querySelector(".horse-film");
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
/** 马高占首屏高的上限和下限。 */
const TARGET = 0.72;
const FLOOR = 0.24;
/** 毫秒：等多久还没起跑就改放静图；跑到一半断流多久就改放静图。 */
const LATE = 8000;
const STALL = 4000;
const phone = matchMedia("(max-width: 760px), (max-height: 500px)");

let film;
let broken = false;
let calm = false;
let visible = false;
let wanted = true;
let started = false;
let ended = false;
let asked = false;
let pending = false;
let stall = 0;
let spot;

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

/** 手机版影片的画面较窄；还没取到影片时按屏幕判断。 */
const isPhone = () => (video.videoWidth ? video.videoWidth < 1000 : phone.matches);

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
  const box = place(isPhone(), spot);
  box.left -= ride.offsetLeft;
  box.top -= ride.offsetTop;
  Object.assign(still.style, px(box));
}

/** 正在播放，或者数据一到就会播放。 */
const active = () => wanted && !ended;

function label() {
  const on = active();
  icon.setAttribute("d", on ? "M2 1h3v10H2zM7 1h3v10H7z" : "M3 1l8 5-8 5z");
  button.setAttribute("aria-label", tr(on ? "暂停动画" : "播放动画"));
  still.alt = canvas.getAttribute("aria-label");
}

function loadStill() {
  const url = isPhone() ? stillPhoneUrl : stillUrl;
  if (still.getAttribute("src") !== url) still.src = url;
}

/** 放终态静图并停下。显示后不再自动起跑；final 为真时不能再播放，隐藏按钮。 */
function rest(final) {
  wanted = false;
  video.pause();
  clearTimeout(stall);
  loadStill();
  ride.classList.remove("is-live");
  ride.classList.toggle("is-still", final);
  ride.append(still);
  layout();
  label();
}

function fail(error) {
  if (broken) return;
  console.warn("机械马无法播放，改用静图", error);
  broken = true;
  rest(true);
}

function draw(time) {
  if (broken || calm) return;
  film.draw(time);
  if (ride.classList.contains("is-live")) return;
  // 第一帧画好后才显示画布，同时撤下静图，画面里不会有两匹马
  ride.classList.add("is-live");
  still.remove();
}

function nextFrame() {
  if (pending) return;
  pending = true;
  const onFrame = (time) => {
    pending = false;
    if (video.paused && !video.ended) return;
    draw(time);
    if (!video.ended) nextFrame();
  };
  if (video.requestVideoFrameCallback)
    video.requestVideoFrameCallback((_now, { mediaTime }) => onFrame(mediaTime));
  else requestAnimationFrame(() => onFrame(video.currentTime));
}

function sync() {
  if (broken || calm || !film) return;
  if (!visible || document.hidden || !active()) {
    video.pause();
    return;
  }
  // 首次自动起跑要等浏览器估计能一口气播完。省流量的浏览器不预先下载，直接开始播放才会取数据
  const enough = video.readyState >= 4 || (video.readyState >= 1 && video.networkState === 1);
  if (!video.paused || !(started || asked || enough)) return;
  nextFrame();
  video.play().then(
    () => {
      started = true;
    },
    (error) => {
      // 还没播起来就被暂停
      if (error.name === "AbortError") return;
      // 低电量模式等情况拒绝自动播放，访客点按钮仍可播放
      if (error.name === "NotAllowedError") rest(false);
      else fail(error);
    },
  );
}

/** 播完后停在末帧，再平顺换成更清晰的静图。 */
function finish() {
  ended = true;
  draw(video.duration);
  label();
  loadStill();
  still.decode().then(
    () => {
      if (ended && !broken) film.settle(still);
    },
    // 静图没取到就停在末帧
    () => undefined,
  );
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
  if (ride.classList.contains("is-still")) {
    ride.classList.remove("is-still");
    if (!video.currentSrc) video.load();
    label();
  }
  if (film) return;
  try {
    film = createFilm({ canvas, video, spot: () => spot });
  } catch (error) {
    fail(error);
    return;
  }
  layout();
  // 影片在脚本运行之前就可能已经加载失败
  if (video.networkState === 3) fail(new Error("影片无法加载"));
  sync();
}

button.addEventListener("click", () => {
  wanted = !active();
  if (wanted) {
    asked = true;
    if (ended) video.currentTime = 0;
    ended = false;
  }
  label();
  sync();
});
canvas.addEventListener("webglcontextlost", () => fail(new Error("WebGL 上下文丢失")));
video.addEventListener("ended", finish);
video.addEventListener("error", () => fail(video.error));
// 所有来源都不能用时，错误只在最后一个来源上触发
video.lastElementChild.addEventListener("error", () => {
  if (!calm && video.networkState === 3) fail(new Error("影片无法加载"));
});
for (const type of ["loadedmetadata", "canplaythrough", "suspend"])
  video.addEventListener(type, sync);
video.addEventListener("progress", () => {
  const { buffered, duration } = video;
  // 影片下完后再取静图，不与影片争带宽
  if (buffered.length && buffered.end(buffered.length - 1) >= duration - 0.1) loadStill();
});
video.addEventListener("playing", () => clearTimeout(stall));
video.addEventListener("waiting", () => {
  clearTimeout(stall);
  if (started && active()) stall = setTimeout(() => rest(false), STALL);
});
onLocaleChange(() => {
  label();
  requestAnimationFrame(layout);
});
reduced.addEventListener("change", update);
document.addEventListener("visibilitychange", sync);
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
  sync();
}).observe(pin);
const resized = new ResizeObserver(layout);
resized.observe(pin);
resized.observe(ride);
void document.fonts?.ready.then(layout);
// 后台标签页没有画面，从第一帧开始计时
requestAnimationFrame(() => {
  setTimeout(() => {
    if (!started && active() && visible) rest(false);
  }, LATE);
});
drawSun();
label();
update();
