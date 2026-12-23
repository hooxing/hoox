// 机械马的灯光、环境与机甲着色。
import * as THREE from "three";
/** 程序生成的柔光箱环境，不依赖外部 HDR 文件。 */
export function studio(renderer) {
  const s = new THREE.Scene();
  const box = (w, h, x, y, z, c, i) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(c).multiplyScalar(i),
        side: THREE.DoubleSide,
      }),
    );
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  s.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(30, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        uniforms: {
          a: { value: new THREE.Color("#c3c9d4") },
          b: { value: new THREE.Color("#74777d") },
          c: { value: new THREE.Color("#454a52") },
        },
        vertexShader:
          "varying vec3 p; void main(){ p=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }",
        fragmentShader:
          "varying vec3 p; uniform vec3 a,b,c; void main(){ float y=p.y; vec3 k=y>0.?mix(c,a,smoothstep(0.,.8,y)):mix(c,b,smoothstep(0.,.6,-y)); gl_FragColor=vec4(k*.5,1.); }",
      }),
    ),
  );
  box(8, 4, 1, 13, 4, "#ffffff", 7);
  box(2.6, 11, -13, 4, 7, "#ffffff", 5.5);
  box(3.4, 10, 5, 3, 14, "#ffffff", 4.6);
  box(3, 10, 14, 3, 0, "#dfeaff", 4.5);
  box(3, 9, 2, 5, -14, "#dfeaff", 4);
  const g = new THREE.PMREMGenerator(renderer),
    t = g.fromScene(s, 0.012).texture;
  g.dispose();
  return t;
}
export function lights(scene) {
  const key = new THREE.DirectionalLight("#fff6ea", 2.5);
  key.position.set(-3, 6, 4.5);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.014;
  key.shadow.radius = 6;
  Object.assign(key.shadow.camera, {
    left: -2.3,
    right: 2.3,
    top: 2.3,
    bottom: -2.3,
    near: 0.5,
    far: 16,
  });
  scene.add(key, key.target);
  // 正面补光：定格时马头朝观众，不能只剩侧光
  const fill = new THREE.DirectionalLight("#eaf1ff", 0.9);
  fill.position.set(2.5, 2, 8);
  scene.add(fill);
  const rim = new THREE.DirectionalLight("#cfe0ff", 2.2);
  rim.position.set(4, 3, -5);
  scene.add(rim, rim.target);
  return { key, rim };
}

/** 可平铺的磨损贴图：R 细颗粒，G 划痕，B 大块污渍，A 拉丝。运行时生成，不增加下载量。 */
let wearTex;
function wearMap() {
  if (wearTex) return wearTex;
  const N = 512;
  let seed = 4711;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  // 可平铺的值噪声，cx、cy 为横竖格数
  const noise = (cx, cy) => {
    const grid = Float32Array.from({ length: cx * cy }, rnd);
    const at = (i, j) => grid[(j % cy) * cx + (i % cx)];
    const ease = (t) => t * t * (3 - 2 * t);
    const mix = (a, b, t) => a * (1 - t) + b * t;
    return (x, y) => {
      const u = (x / N) * cx;
      const v = (y / N) * cy;
      const i = Math.floor(u);
      const j = Math.floor(v);
      const a = ease(u - i);
      return mix(
        mix(at(i, j), at(i + 1, j), a),
        mix(at(i, j + 1), at(i + 1, j + 1), a),
        ease(v - j),
      );
    };
  };
  const n1 = noise(6, 6);
  const n2 = noise(16, 16);
  const n3 = noise(48, 48);
  const n4 = noise(160, 160);
  const brushed = noise(6, 256);
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.fillStyle = "#000";
  x.fillRect(0, 0, N, N);
  x.lineCap = "round";
  for (let i = 0; i < 210; i++) {
    const a = rnd() < 0.7 ? 0.5 + (rnd() - 0.5) * 0.7 : rnd() * 3.14,
      l = 8 + 90 * rnd() ** 3,
      px = rnd() * N,
      py = rnd() * N;
    x.strokeStyle = `rgba(255,255,255,${0.2 + 0.8 * rnd() ** 2})`;
    x.lineWidth = 0.5 + 0.9 * rnd() ** 3;
    for (const ox of [-N, 0, N])
      for (const oy of [-N, 0, N]) {
        x.beginPath();
        x.moveTo(px + ox, py + oy);
        x.lineTo(px + ox + Math.cos(a) * l, py + oy + Math.sin(a) * l);
        x.stroke();
      }
  }
  const S = x.getImageData(0, 0, N, N).data,
    d = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const k = 4 * (j * N + i);
      d[k] = 255 * (0.5 * n4(i, j) + 0.5 * n3(i, j));
      d[k + 1] = S[k];
      d[k + 2] = 255 * (0.5 * n1(i, j) + 0.32 * n2(i, j) + 0.18 * n3(i, j));
      d[k + 3] = 255 * brushed(i, j);
    }
  wearTex = new THREE.DataTexture(d, N, N);
  Object.assign(wearTex, {
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    anisotropy: 4,
    needsUpdate: true,
  });
  return wearTex;
}
/** 各材质的磨损程度：[边缘磨亮, 划痕, 粗糙度起伏, 拉丝]。 */
const WEAR = {
  shell: [1, 0.4, 0.16, 0.03],
  plate: [0.7, 0.35, 0.2, 0.04],
  metal: [0.25, 0.45, 0.3, 0.32],
  gun: [0.35, 0.4, 0.3, 0.22],
  dark: [0.2, 0.25, 0.3, 0.12],
  blade: [0.7, 0.5, 0.25, 0.2],
  chrome: [0, 0.12, 0.08, 0.05],
  gun2: [0, 0.2, 0.12, 0],
};
function armorShader(m) {
  const w = WEAR[m.name];
  if (!w) return;
  m.onBeforeCompile = (s) => {
    s.uniforms.wearMap = { value: wearMap() };
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vObjP; varying vec3 vObjN;")
      // 量化后的顶点坐标按网格归一化，乘回缩放才能保证各部件划痕大小一致
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvObjN = normal;\n#ifdef USE_SKINNING\nvObjP = position * 1.1;\n#else\nvObjP = position * length(modelMatrix[0].xyz);\n#endif",
      );
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vObjP; varying vec3 vObjN; uniform sampler2D wearMap;",
      )
      .replace(
        "#include <metalnessmap_fragment>",
        `#include <metalnessmap_fragment>
      {
        vec3 bw = pow(abs(normalize(vObjN)), vec3(5.0)); bw /= bw.x + bw.y + bw.z;
        vec3 q = vObjP * 2.2;
        vec4 wt = texture2D(wearMap, q.zy) * bw.x + texture2D(wearMap, q.xz) * bw.y + texture2D(wearMap, q.xy) * bw.z;
        float edge = vColor.a, ao = clamp(vColor.g, 0.0, 1.0);
        float chip = smoothstep(0.8, 1.0, edge) * 0.4 * ${w[0].toFixed(2)};
        float scr = wt.g * smoothstep(0.5, 0.75, wt.b) * ${w[1].toFixed(2)};
        float bare = clamp(chip + scr * 0.8, 0.0, 1.0);
        diffuseColor.rgb *= 1.0 + (wt.b - 0.5) * 0.12 + (wt.a - 0.5) * ${w[3].toFixed(2)};
        diffuseColor.rgb *= mix(vec3(0.72, 0.68, 0.63), vec3(1.0), smoothstep(0.25, 0.75, ao));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.66, 0.655, 0.65) * (0.35 + 0.65 * ao), bare);
        metalnessFactor = mix(metalnessFactor, 1.0, bare);
        roughnessFactor = clamp(roughnessFactor + (wt.b - 0.5) * ${w[2].toFixed(2)} + (wt.a - 0.5) * ${(w[3] * 0.6).toFixed(2)} + (1.0 - ao) * 0.12 - bare * 0.06, 0.12, 0.9);
      }`,
      );
  };
  m.customProgramCacheKey = () => `armor-${m.name}`;
}
export function tune(root) {
  const done = new Set();
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = true;
    o.frustumCulled = false;
    const m = o.material;
    if (m.name === "glow" || m.name === "eye") o.castShadow = false;
    m.shadowSide = THREE.DoubleSide;
    if (done.has(m)) return;
    done.add(m);
    armorShader(m);
  });
}
