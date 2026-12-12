import { tr, onLocaleChange } from "../locale.js";
import tailUrl from "./tail.svg?no-inline";
import bodyUrl from "./body.svg?no-inline";
import etchUrl from "./etch.svg?no-inline";
import maneUrl from "./mane.svg?no-inline";

const canvas = document.querySelector(".horse");
const plates = {
  tail: {
    x: 600,
    y: 138,
    w: 297,
    h: 165,
    url: tailUrl,
  },
  body: {
    x: 140,
    y: 84,
    w: 532,
    h: 260,
    url: bodyUrl,
  },
  etch: {
    x: 140,
    y: 84,
    w: 532,
    h: 260,
    url: etchUrl,
  },
  mane: {
    x: 250,
    y: 82,
    w: 247,
    h: 125,
    url: maneUrl,
  },
};
const palette = {
  coat: "#F4F5F3",
  far: "#a6b2ac",
  edge: "#0B3D2E",
  cut: "#0B3D2E",
  light: "#64746d",
  sun: "#DCE66A",
  rule: "#0B3D2E",
  soil: "#EBEEEC",
  accent: "#DCE66A",
  rein: "#0B3D2E",
  ring: "#F4F5F3",
};
const ctx = canvas.getContext("2d");
const cycle = 740,
  steps = 15,
  ground = 500,
  stride = 31 * steps * 2.48;
const reduced = matchMedia("(prefers-reduced-motion:reduce)");

// 每行对应一次连续曝光，四点从肘或膝关节起，经腕或跗关节、球节至蹄尖。
// 测得的位置仅作为骨架参考。外形与肌理由本版单独绘制。
const hind1 = [
  [123, 108, 115, 139, 140, 149, 147, 155],
  [124, 109, 123, 140, 154, 158, 162, 168],
  [126, 111, 124, 144, 154, 169, 164, 176],
  [125, 116, 117, 152, 137, 179, 146, 186],
  [117, 118, 94, 154, 105, 181, 115, 186],
  [109, 119, 74, 149, 73, 180, 84, 186],
  [93, 118, 61, 145, 45, 176, 53, 186],
  [88, 117, 56, 140, 36, 163, 21, 172],
  [88, 116, 56, 134, 30, 153, 14, 151],
  [89, 116, 54, 125, 25, 144, 11, 142],
  [93, 114, 57, 120, 36, 146, 19, 143],
  [102, 116, 65, 125, 64, 151, 51, 157],
  [106, 118, 69, 123, 82, 148, 75, 158],
  [109, 117, 77, 124, 99, 149, 95, 162],
  [116, 115, 88, 130, 116, 148, 120, 160],
];
const hind2 = [
  [114, 111, 87, 128, 114, 145, 120, 154],
  [122, 111, 99, 134, 133, 146, 140, 154],
  [125, 113, 111, 138, 145, 144, 155, 154],
  [127, 116, 119, 140, 156, 147, 170, 156],
  [129, 118, 130, 145, 165, 163, 176, 168],
  [126, 119, 124, 151, 150, 177, 160, 184],
  [118, 120, 97, 153, 111, 178, 128, 186],
  [109, 120, 72, 147, 79, 181, 97, 186],
  [103, 118, 62, 140, 49, 176, 66, 186],
  [96, 116, 57, 135, 31, 165, 16, 174],
  [91, 115, 50, 132, 28, 155, 15, 147],
  [100, 118, 57, 131, 35, 147, 20, 142],
  [105, 120, 63, 115, 46, 143, 33, 147],
  [110, 117, 65, 117, 68, 150, 55, 160],
  [117, 115, 73, 123, 93, 153, 86, 166],
];
const fore1 = [
  [179, 119, 200, 147, 181, 158, 165, 152],
  [184, 117, 214, 137, 199, 157, 185, 164],
  [188, 116, 221, 131, 217, 155, 211, 169],
  [192, 119, 228, 134, 235, 157, 235, 172],
  [199, 122, 235, 137, 251, 157, 259, 169],
  [204, 122, 238, 141, 261, 160, 273, 168],
  [202, 122, 232, 151, 252, 171, 263, 176],
  [201, 121, 221, 155, 235, 179, 242, 185],
  [196, 120, 195, 156, 198, 180, 211, 186],
  [183, 119, 171, 153, 166, 179, 180, 186],
  [177, 119, 157, 150, 141, 174, 149, 186],
  [180, 120, 153, 154, 133, 165, 116, 169],
  [173, 121, 155, 156, 134, 154, 117, 149],
  [174, 121, 167, 158, 147, 153, 129, 144],
  [173, 121, 181, 157, 159, 157, 143, 145],
];
const fore2 = [
  [177, 120, 159, 157, 139, 156, 119, 151],
  [174, 119, 169, 157, 145, 148, 132, 137],
  [177, 118, 185, 155, 163, 152, 154, 136],
  [179, 119, 202, 146, 182, 155, 172, 141],
  [183, 120, 220, 135, 206, 155, 189, 155],
  [191, 120, 230, 128, 221, 151, 213, 164],
  [198, 119, 237, 129, 235, 155, 232, 165],
  [201, 118, 240, 129, 250, 151, 250, 166],
  [204, 119, 240, 133, 258, 153, 269, 166],
  [207, 121, 242, 146, 263, 161, 276, 167],
  [207, 121, 232, 156, 247, 178, 254, 185],
  [201, 122, 204, 160, 211, 181, 222, 186],
  [184, 121, 179, 157, 177, 182, 191, 186],
  [174, 121, 160, 153, 149, 178, 160, 186],
  [173, 121, 151, 151, 131, 169, 124, 181],
];
const legs = [
  { key: "off hind", keys: hind1, hind: true, far: true, on: 2.97, off: 6.12, at: 147 },
  { key: "near hind", keys: hind2, hind: true, far: false, on: 5.18, off: 8.13, at: 153.3 },
  { key: "off fore", keys: fore1, hind: false, far: true, on: 7.07, off: 10.11, at: 240 },
  { key: "near fore", keys: fore2, hind: false, far: false, on: 10.08, off: 13.72, at: 249 },
];
function wrap(t, n = steps) {
  return ((t % n) + n) % n;
}
function interp(rows, t) {
  const j = Math.floor(t),
    u = t - j,
    m = wrap(j),
    a = rows[wrap(m - 1)],
    b = rows[m],
    c = rows[wrap(m + 1)],
    d = rows[wrap(m + 2)];
  return b.map(
    (p, i) =>
      p +
      0.5 *
        u *
        (c[i] -
          a[i] +
          u * (2 * a[i] - 5 * p + 4 * c[i] - d[i] + u * (3 * p - 3 * c[i] + d[i] - a[i]))),
  );
}
// 支撑期蹄尖与近景地面具有同一水平速度；近远两条落点轨道在投影上略有错开。
for (const l of legs) {
  for (let i = Math.ceil(l.on); i <= Math.floor(l.off); i++) {
    let k = l.keys[i],
      newX = l.at - 31 * (i - l.on),
      dx = newX - k[6],
      dy = 186 - k[7];
    k[4] += dx;
    k[5] += dy;
    k[6] = newX;
    k[7] = 186;
  }
}
const bodyKeys = [
  [-3, -17, 1.8, 7, -5],
  [-6, -18, 1.3, 8, -4],
  [-7, -13, 0.2, 6, -1],
  [-3, -5, -0.5, 1, 2],
  [3, 3, 0.3, -4, 4],
  [8, 7, 1.4, -10, 2],
  [8, 5, 1.2, -13, -1],
  [4, 1, -0.4, -16, 2],
  [-3, 1, -2.4, -13, 8],
  [-8, 3, -3.2, -9, 12],
  [-9, 6, -3.6, -6, 14],
  [-8, 8, -2.6, -5, 11],
  [-5, 4, -0.4, -1, 4],
  [-2, -3, 1.6, 3, -4],
  [-2, -11, 2.2, 6, -7],
];
const clip = (v) => Math.max(0, Math.min(1, v));
function smooth(v) {
  v = clip(v);
  return v * v * (3 - 2 * v);
}
function rig(t) {
  const [x, y, pitch, headX, headY] = interp(bodyKeys, t);
  return { x, y, pitch: (pitch * Math.PI) / 180, headX, headY, angle: (t / steps) * Math.PI * 2 };
}
function basePoint(x, y, b) {
  const n = smooth((404 - x) / 175),
    a = b.pitch,
    c = Math.cos(a),
    s = Math.sin(a),
    u = x + n * b.headX - 478,
    v = y + n * b.headY - 248;
  return [478 + b.x + c * u - s * v, 248 + b.y + s * u + c * v];
}
function stripWarp(c, img, b, mode) {
  const { x, y, w, h } = img,
    bitmap = img.bitmap;
  // 将原刻版分为窄条，颈部变形平滑过渡到固定肩部，尾端的波动滞后于尾根。
  const count = mode === "tail" ? 52 : mode === "mane" ? 46 : 65;
  for (let i = 0; i < count; i++) {
    const a = (w * i) / count,
      delta = w / count,
      bx = x + a,
      u = a / w,
      angle = b.angle;
    const motion = (xx) => {
      let point = basePoint(xx, y, b);
      if (mode === "tail") {
        const z = clip((xx - 621) / 250);
        point[1] += z * (16 * Math.sin(angle - 3 * z - 0.65) + 5 * Math.sin(2 * angle - 4 * z));
        point[0] += 3 * z * Math.cos(angle - 2 * z);
      }
      if (mode === "mane") {
        const z = clip((xx - 255) / 200);
        point[1] += z * (7 * Math.sin(angle - 3 * z) + 3 * Math.sin(2 * angle - 2 * z));
        point[0] += 3 * z * Math.cos(angle - 2 * z);
      }
      return point;
    };
    const p = motion(bx),
      q = motion(bx + delta),
      nx = -Math.sin(b.pitch),
      ny = Math.cos(b.pitch);
    c.save();
    c.transform((q[0] - p[0]) / delta, (q[1] - p[1]) / delta, nx, ny, p[0], p[1]);
    c.drawImage(
      bitmap,
      a * 2,
      0,
      Math.min((delta + 1.65) * 2, bitmap.width - a * 2),
      h * 2,
      0,
      0,
      Math.min(delta + 1.65, w - a),
      h,
    );
    c.restore();
  }
}
function bones(l, t, b) {
  const k = interp(l.keys, t),
    z = l.far ? -4 : 0,
    p = wrap(t);
  const contact = p >= l.on && p <= l.off;
  if (contact) {
    k[6] = l.at - 31 * (p - l.on);
    k[7] = 186;
  } else {
    k[7] = Math.min(185.9, k[7]);
  }
  const map = (x, y) => [604 - (x - 104) * 2.48, ground + (y - 186) * 2.55 + z];
  const base = l.hind
    ? basePoint(l.far ? 600 : 598, l.far ? 230 : 228, b)
    : basePoint(l.far ? 380 : 367, l.far ? 241 : 235, b);
  return [base, map(k[0], k[1]), map(k[2], k[3]), map(k[4], k[5]), map(k[6], k[7])];
}
function mix(a, b, u) {
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
}
function norm(a, b) {
  const h = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(a[1] - b[1]) / h, (b[0] - a[0]) / h];
}
function shift(p, n, w) {
  return [p[0] + w * n[0], p[1] + w * n[1]];
}
function roundShape(c, p, fill, edge) {
  c.beginPath();
  let start = mix(p.at(-1), p[0], 0.5);
  c.moveTo(...start);
  for (let i = 0; i < p.length; i++)
    c.quadraticCurveTo(...p[i], ...mix(p[i], p[(i + 1) % p.length], 0.5));
  c.closePath();
  if (edge) {
    c.strokeStyle = edge;
    c.lineWidth = 2;
    c.stroke();
  }
  c.fillStyle = fill;
  c.fill();
}
function stroke(c, a, z, col, w) {
  c.beginPath();
  c.moveTo(...a);
  c.lineTo(...z);
  c.strokeStyle = col;
  c.lineWidth = w;
  c.stroke();
}
function cut(c, a, b, n, wa, wb, start, end, thick, col) {
  let p = shift(mix(a, b, start), n, wa),
    q = shift(mix(a, b, end), n, wb),
    m = shift(mix(p, q, 0.53), n, thick);
  c.beginPath();
  c.moveTo(...p);
  c.quadraticCurveTo(...shift(m, n, 0.5 * thick), ...q);
  c.quadraticCurveTo(...shift(m, n, -1.4 * thick), ...p);
  c.fillStyle = col;
  c.fill();
}
function limb(c, l, j, t) {
  const [base, elbow, knee, ankle, toe] = j;
  const edge = l.far ? palette.far : palette.edge,
    col = l.far ? palette.far : palette.coat;
  const axis = [norm(base, elbow), norm(elbow, knee), norm(knee, ankle), norm(ankle, toe)];
  const seg = (u, a, b) => mix(a, b, u),
    hip = l.hind;
  const centers = [
    base,
    seg(0.29, base, elbow),
    seg(0.71, base, elbow),
    elbow,
    seg(0.29, elbow, knee),
    seg(0.67, elbow, knee),
    seg(0.89, elbow, knee),
    knee,
    seg(0.16, knee, ankle),
    seg(0.62, knee, ankle),
    seg(0.86, knee, ankle),
    ankle,
    seg(0.63, ankle, toe),
  ];
  const widths = hip
    ? [22, 31, 27, 18, 15, 11, 9, 9, 6.5, 5, 5, 6.3, 4.5]
    : [17, 22, 17, 13, 13.5, 9, 6.6, 7, 5.5, 4.4, 4.5, 6.1, 4.7];
  const left = [],
    right = [];
  for (let i = 0; i < centers.length; i++) {
    const n = norm(i ? centers[i - 1] : centers[i], centers[Math.min(i + 1, centers.length - 1)]),
      w = widths[i] * (l.far ? 0.88 : 1);
    left.push(shift(centers[i], n, w));
    right.push(shift(centers[i], n, -w));
  }
  roundShape(c, left.concat(right.reverse()), col, null);
  // 肌腹刀线沿长骨渐收。球节向下转入系部，蹄囊随那一帧的翻蹄方向转动。
  const color = l.far ? "#5d6c66" : palette.cut;
  for (let k = 0; k < (l.far ? 5 : 10); k++) {
    const f = k / (l.far ? 5 : 10);
    cut(
      c,
      base,
      elbow,
      axis[0],
      -12 + 19 * f,
      -10 + 13 * f,
      0.2 + 0.33 * f * f,
      0.92 - 0.19 * (1 - f) ** 2,
      1.38 + 0.6 * Math.sin(f * 3.14),
      color,
    );
    cut(
      c,
      elbow,
      knee,
      axis[1],
      -10 + 19 * f,
      -4 + 6 * f,
      0.02 + 0.28 * (1 - f) ** 1.6,
      0.65 + 0.29 * (1 - f * f),
      1.2 + 0.75 * Math.sin(f * 3.14),
      color,
    );
  }
  for (let k = 0; k < (l.far ? 2 : 4); k++)
    cut(
      c,
      knee,
      ankle,
      axis[2],
      -3 + k * 1.4,
      -2 + k * 0.86,
      0.11,
      0.94,
      1.15,
      l.far ? color : palette.light,
    );
  const dx = toe[0] - ankle[0],
    dy = toe[1] - ankle[1],
    h = Math.hypot(dx, dy) || 1;
  // 蹄尖是实测的接地点。以球节到蹄尖方向建立局部坐标，蹄底在承重期保持水平。
  const support = smooth((t - l.on + 0.2) / 0.34) * smooth((l.off + 0.12 - t) / 0.44);
  const pitch = ((Math.atan2(dy, dx) - 2.38 + Math.PI * 3) % (2 * Math.PI)) - Math.PI;
  const hoofAngle = pitch * (1 - support);
  c.save();
  c.translate(toe[0], toe[1]);
  c.rotate(hoofAngle);
  c.beginPath();
  c.moveTo(0, 0);
  c.quadraticCurveTo(6, -11, 9, -15);
  c.quadraticCurveTo(13, -16, 19, -11);
  c.lineTo(21, -3);
  c.quadraticCurveTo(13, 1, 0, 0);
  c.closePath();
  c.strokeStyle = edge;
  c.lineWidth = 1.4;
  c.stroke();
  c.fillStyle = col;
  c.fill();
  c.beginPath();
  c.moveTo(7, -7);
  c.quadraticCurveTo(12, -12, 16, -11);
  c.strokeStyle = color;
  c.lineWidth = 1.3;
  c.stroke();
  c.restore();
}
let sunLayer;
function sun() {
  const scale = 2,
    s = document.createElement("canvas");
  s.width = s.height = 427 * scale;
  const c = s.getContext("2d");
  c.scale(scale, scale);
  c.translate(213.5, 213.5);
  c.beginPath();
  c.arc(0, 0, 211, 0, 2 * Math.PI);
  c.clip();
  c.fillStyle = palette.sun;
  c.fillRect(-212, -212, 424, 424);
  for (let i = 0; i < 112; i++) {
    if (i <= 36 && i % 3) continue;
    const y = -10 + i * 2.05;
    c.globalAlpha = 0.63;
    stroke(c, [-213, y], [213, y], palette.rule, 0.12 + 1.35 * (i / 111) ** 2.6);
  }
  return s;
}
const groundMarks = [];
let seed = 83;
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}
for (let plane = 0; plane < 3; plane++) {
  const marks = [];
  for (let i = 0; i < [35, 50, 45][plane]; i++) {
    marks.push([random() * stride, random(), 3 + random() ** 2 * 43, random()]);
  }
  groundMarks.push(marks);
}
function terrain(c, t, lead) {
  c.save();
  c.lineCap = "round";
  groundMarks.forEach((marks, k) => {
    const ratio = [0.41, 0.68, 1][k],
      travel = ((t / steps) * stride + lead) * ratio,
      repeat = stride * ratio;
    for (const [at, spread, len, tone] of marks) {
      const x = wrap(at * ratio + travel, repeat);
      for (let dx = x - repeat; dx < 890; dx += repeat) {
        const y = ground + [-8, 1, 8][k] + (spread - 0.5) * [9, 15, 23][k],
          fade = smooth((dx - 100) / 130) * smooth((865 - dx) / 145);
        if (!fade) continue;
        c.globalAlpha = fade * 0.42 * (0.3 + 0.7 * tone);
        stroke(
          c,
          [dx, y],
          [dx + len * (0.65 + k * 0.18), y + (tone - 0.5) * 1.3],
          palette.soil,
          0.6 + k * 0.32,
        );
      }
    }
  });
  // 画面跟随躯干。草尖和近地刻痕与支撑蹄具有相同速度，远处的短线因视差缓行。
  for (const [offset, depth, size] of [
    [19, 8, 0.65],
    [266, -2, 0.42],
    [577, 4, 0.76],
    [886, 9, 0.56],
  ]) {
    const x = wrap(offset + (t / steps) * stride + lead, stride),
      y = ground + depth,
      fade = smooth((x - 120) / 100) * smooth((852 - x) / 140);
    if (!fade) continue;
    c.save();
    c.translate(x, y);
    c.scale(size, size);
    c.globalAlpha = 0.58 * fade;
    c.fillStyle = palette.soil;
    c.beginPath();
    c.moveTo(-11, 1);
    c.quadraticCurveTo(-8, -1, -17, -10);
    c.quadraticCurveTo(-9, -9, -4, -2);
    c.quadraticCurveTo(-7, -8, -7, -14);
    c.quadraticCurveTo(-3, -7, -1, -2);
    c.quadraticCurveTo(3, -9, 10, -10);
    c.quadraticCurveTo(3, -4, 2, 0);
    c.lineTo(18, 1);
    c.closePath();
    c.fill();
    c.restore();
  }
  for (let k = 0; k < 4; k++) {
    const l = legs[k],
      age = wrap(t - l.off);
    if (age > 2.8) continue;
    const source = 604 - (l.at - 31 * (l.off - l.on) - 104) * 2.48;
    for (let n = 0; n < 5; n++) {
      const u = age / (2.1 + n * 0.15);
      if (u > 1) continue;
      const x = source + lead + age * (43 + n * 8.2),
        y = ground - 1 - Math.sin(Math.PI * u) * (3 + n * 2.6);
      c.globalAlpha = (1 - u) * (0.52 - 0.048 * n);
      stroke(c, [x, y], [x + 2 + n * 0.9, y - 1 + n * 0.22], palette.soil, 1);
    }
  }
  c.restore();
}
function reins(c, b) {
  const f = b.angle,
    [x, y] = basePoint(186, 231, b);
  for (let i = 0; i < 2; i++) {
    c.beginPath();
    c.moveTo(x, y);
    c.bezierCurveTo(
      x + 35,
      y + 96 + 8 * Math.sin(f),
      270 + b.x,
      347 + b.y + 13 * Math.sin(f - 0.7),
      380 + b.x,
      268 + b.y + 6 * Math.cos(f - 0.2) + i * 3,
    );
    c.bezierCurveTo(
      503,
      199 + 13 * Math.sin(f - 1.2) + i * 3,
      556,
      191 + 9 * Math.cos(f - 1.6) + i * 5,
      651,
      240 + 10 * Math.sin(f - 1.85) + i * 5,
    );
    c.bezierCurveTo(
      732,
      279 + 13 * Math.sin(f - 2.1) + i * 4,
      786,
      258 + 9 * Math.sin(f - 2.8) + i * 3,
      850,
      224 + 12 * Math.sin(f - 3.4) + i * 4,
    );
    c.strokeStyle = i ? palette.rein : palette.ring;
    c.lineWidth = i ? 2.0 : 1.55;
    c.stroke();
  }
}
function horseAt(c, t) {
  const b = rig(t),
    poses = legs.map((l) => bones(l, t, b));
  stripWarp(c, plates.tail, b, "tail");
  for (const index of [0, 2]) limb(c, legs[index], poses[index], t);
  stripWarp(c, plates.body, b, "body");
  for (const index of [1, 3]) limb(c, legs[index], poses[index], t);
  stripWarp(c, plates.etch, b, "etch");
  stripWarp(c, plates.mane, b, "mane");
  reins(c, b);
}
function paint(c, t, full = true, lead = 0) {
  const w = c.canvas.width,
    h = c.canvas.height;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, w, h);
  c.save();
  const portrait = full && c.canvas === canvas && mobile.matches;
  const view = portrait ? [116, 38, 784, 494] : full ? [28, 0, 855, 550] : [100, 68, 790, 465];
  const sc = Math.min(w / view[2], h / view[3]);
  c.translate((w - sc * view[2]) / 2, (h - sc * view[3]) / 2);
  c.scale(sc, sc);
  c.translate(-view[0], -view[1]);
  if (full) {
    terrain(c, t, lead);
    c.translate(lead, 0);
  }
  horseAt(c, t);
  c.restore();
}
const mobile = { matches: false };
const entranceDuration = 1520,
  firstPose = 8.57;
let entranceTime = reduced.matches ? entranceDuration : 0;
function entryOffset() {
  const remaining = 1 - Math.min(entranceTime / entranceDuration, 1);
  return 770 * remaining ** 3;
}
function advance(delta) {
  position = wrap(position + (delta * steps) / cycle);
  entranceTime = Math.min(entranceDuration, entranceTime + delta);
}
let position = firstPose,
  prev = 0,
  raf = 0,
  running = !reduced.matches,
  ready = false,
  seen = true;
const btn = document.querySelector(".pause"),
  icon = btn.querySelector("path");
const c2 = document.querySelector(".horse2"),
  x2 = c2.getContext("2d");
let seen2 = false;
const render = () => {
  if (seen || !seen2) paint(ctx, position, true, entryOffset());
  if (seen2) paint(x2, position, false);
};
const label = () => {
  icon.setAttribute("d", running ? "M2 1h3v10H2zM7 1h3v10H7z" : "M3 1l8 5-8 5z");
  btn.setAttribute("aria-label", tr(running ? "暂停动画" : "播放动画"));
};
onLocaleChange(label);
function tick(now) {
  raf = 0;
  if (!ready || !running || !(seen || seen2) || document.hidden) {
    prev = 0;
    return;
  }
  if (prev) advance(Math.min(500, now - prev));
  prev = now;
  render();
  raf = requestAnimationFrame(tick);
}
function wake() {
  label();
  if (!raf) raf = requestAnimationFrame(tick);
}
function resize() {
  const w = Math.round(canvas.clientWidth * Math.min(2, devicePixelRatio || 1));
  if (w && canvas.width !== w) {
    canvas.width = w;
    canvas.height = Math.round((w * 550) / 855);
    if (ready) render();
  }
  const w2 = Math.round(c2.clientWidth * Math.min(2, devicePixelRatio || 1));
  if (w2 && c2.width !== w2) {
    c2.width = w2;
    c2.height = Math.round((w2 * 465) / 790);
  }
}
async function loadPlates() {
  await Promise.all(
    Object.values(plates).map(async (p) => {
      const el = new Image();
      el.src = p.url;
      await el.decode();
      const s = document.createElement("canvas");
      s.width = el.naturalWidth;
      s.height = el.naturalHeight;
      s.getContext("2d").drawImage(el, 0, 0);
      p.bitmap = s;
    }),
  );
  sunLayer = sun();
  const L = document.querySelector(".lines");
  L.width = sunLayer.width;
  L.height = sunLayer.height;
  L.getContext("2d").drawImage(sunLayer, 0, 0);
  if (document.hidden || innerWidth <= 760) entranceTime = entranceDuration;
  ready = true;
  resize();
  render();
  wake();
  new ResizeObserver(resize).observe(canvas);
  new IntersectionObserver((e) => {
    seen = e[0].isIntersecting;
    wake();
  }).observe(document.querySelector(".pin"));
  new IntersectionObserver((e) => {
    seen2 = e[0].isIntersecting;
    if (seen2 && !running) render();
    wake();
  }).observe(c2.parentElement);
  document.addEventListener("visibilitychange", wake);
  reduced.addEventListener("change", () => {
    running = !reduced.matches;
    entranceTime = entranceDuration;
    render();
    wake();
  });
  btn.onclick = () => {
    running = !running;
    wake();
  };
}
void loadPlates();
