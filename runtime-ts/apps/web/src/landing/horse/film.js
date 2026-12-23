// 预录的机械马：每帧上半幅是颜色、下半幅是透明度，在画布上合成。影片只拍马周围一块，入场的位移由这里按帧加上。

/** 各版影片的取景，长度以马高为 1：画幅宽高、画面顶到蹄底、从动画第几秒开始、画幅中心每 0.25 秒的横向位置。随影片一起重新生成。 */
const PHONE = {
  width: 928 / 880,
  height: 928 / 880,
  ground: 915 / 880,
  from: 0.3,
  path: [
    1.42, 1.124, 0.837, 0.547, 0.265, 0.106, 0.06, 0.076, 0.044, 0.033, 0.029, 0.026, 0.02, 0.009,
    0.008, 0.008, 0.006, 0.008, 0.016, 0.02, 0.02,
  ],
};
const DESKTOP = {
  width: 1280 / 1200,
  height: 1264 / 1200,
  ground: 1246 / 1200,
  from: 0.12,
  path: [
    1.536, 1.216, 0.903, 0.59, 0.286, 0.114, 0.064, 0.082, 0.046, 0.035, 0.03, 0.028, 0.02, 0.008,
    0.007, 0.007, 0.005, 0.007, 0.016, 0.02, 0.02,
  ],
};
/** 动画总长（秒），也是静图对应的时刻。 */
const END = 4.7;
/** 播完后从视频末帧过渡到静图的毫秒数。 */
const SETTLE = 250;
/** 播放中落点变化（字体换好、窗口缩放）时，移到新位置的毫秒数。 */
const MOVE = 300;

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 画幅中心在 t 秒时的横向位置，Catmull-Rom 插值，与渲染影片时相同。path 从 -0.25 秒开始。 */
function center(path, t) {
  const u = t * 4 + 1;
  const i = Math.min(path.length - 3, Math.max(1, Math.floor(u)));
  const f = u - i;
  const [a, b, c, d] = path.slice(i - 1, i + 3);
  return b + (f / 2) * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
}

/** 画幅在页面上的位置。spot 是终态马的落点，lead 让桌面的转弯提前到画面中间。 */
export function place(phone, spot, t = END) {
  const { width, height, ground, path } = phone ? PHONE : DESKTOP;
  const middle = spot.x + center(path, t) * spot.height - spot.lead * (1 - smooth(1.2, 3.5, t));
  return {
    left: middle - (width * spot.height) / 2,
    top: spot.ground - ground * spot.height,
    width: width * spot.height,
    height: height * spot.height,
  };
}

const VERTEX = `
attribute vec2 p; uniform vec4 box; varying vec2 uv;
void main() { uv = p; gl_Position = vec4(box.xy + p * box.zw, 0., 1.); }`;
const FRAGMENT = `
precision highp float;
varying vec2 uv; uniform sampler2D film, still; uniform float settle, texel;
void main() {
  // 两个半幅各留半个像素，避免在接缝处互相渗色
  float y = clamp(uv.y * .5, texel, .5 - texel);
  // 压缩噪声会让全透明处略大于 0、不透明处略小于 1
  float a = clamp((texture2D(film, vec2(uv.x, y + .5)).g - .02) * 1.05, 0., 1.);
  gl_FragColor = mix(vec4(texture2D(film, vec2(uv.x, y)).rgb * a, a), texture2D(still, uv), settle);
}`;

/** 没有 WebGL 时抛错。phone 表示用手机版影片，spot() 返回当前落点，playing() 表示正在播放。 */
export function createFilm({ canvas, phone, spot, playing }) {
  const gl = canvas.getContext("webgl", { alpha: true, antialias: false });
  if (!gl) throw new Error("没有 WebGL");
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("着色器无法编译");
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL 方法，不是 React Hook
  gl.useProgram(program);
  const at = (name) => gl.getUniformLocation(program, name);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(gl.getAttribLocation(program, "p"));
  gl.vertexAttribPointer(gl.getAttribLocation(program, "p"), 2, gl.FLOAT, false, 0, 0);
  ["film", "still"].forEach((name, unit) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.uniform1i(at(name), unit);
  });
  const uniforms = { box: at("box"), settle: at("settle"), texel: at("texel") };

  let W = 0;
  let H = 0;
  /** 当前帧的高度（像素），还没有画面时为 0。 */
  let size = 0;
  let time = 0;
  let settle = 0;
  let last;
  let shown;
  let moving;

  /** 播放中落点改变时平顺移过去，不跳。 */
  function target() {
    const next = spot();
    if (shown && last !== next) moving = { from: shown, at: performance.now() };
    last = next;
    if (!playing()) moving = undefined;
    const k = moving ? smooth(0, MOVE, performance.now() - moving.at) : 1;
    if (k === 1) {
      moving = undefined;
      shown = next;
      return next;
    }
    const mixed = { ...next };
    for (const key of ["x", "ground", "height", "lead"])
      mixed[key] = moving.from[key] + (next[key] - moving.from[key]) * k;
    shown = mixed;
    return mixed;
  }
  function render() {
    if (!size || !W || !H) return;
    const box = place(phone, target(), time);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform4f(
      uniforms.box,
      (box.left / W) * 2 - 1,
      1 - (box.top / H) * 2,
      (box.width / W) * 2,
      (-box.height / H) * 2,
    );
    gl.uniform1f(uniforms.settle, settle);
    gl.uniform1f(uniforms.texel, 0.5 / size);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  return {
    /** 画出并释放一帧（VideoFrame）。 */
    draw(frame) {
      gl.activeTexture(gl.TEXTURE0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, frame);
      size = frame.displayHeight;
      settle = 0;
      time = Math.min(END, frame.timestamp / 1e6 + (phone ? PHONE : DESKTOP).from);
      frame.close();
      render();
    },
    resize(width, height) {
      const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
      if (width !== W || height !== H || canvas.width !== Math.round(width * dpr)) {
        W = width;
        H = height;
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
      }
      render();
    },
    /** 末帧平顺换成更清晰的静图；期间重播则停止。 */
    settle(image) {
      gl.activeTexture(gl.TEXTURE1);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      const start = performance.now();
      const step = () => {
        if (playing()) return;
        settle = Math.min(1, (performance.now() - start) / SETTLE);
        render();
        if (settle < 1) requestAnimationFrame(step);
      };
      step();
    },
  };
}
