// 播放一次机械马动画，播完停止渲染。连同 three 单独分包，由 hero.js 在首屏文字之后加载。
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { lights, studio, tune } from "./look.js";

/** 终态在画面里的外框（米）：耳尖到最低蹄底、左右中心、最低蹄底高度。更换模型或终态姿势后须重测。 */
const HEIGHT = 2.902;
const CENTER_X = -0.023;
const GROUND = -0.121;
const DIST = 5.6;
const EYE = 0.62;
/** 跟拍：距终点多少米处镜头开始跟上，soft 为过渡宽度（米）。 */
const TRACK = { at: 3.1, soft: 0.4 };

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const deviceDpr = () => Math.min(2, globalThis.devicePixelRatio || 1);

/**
 * model 是模型字节的 Promise：渲染器和环境贴图在下载期间就能准备好。
 * frame() 返回终态马的位置：x 中心像素、ground 最低蹄底像素、height 马高像素、
 * lead 转弯开始时比终态再靠左多少像素、from 从第几秒开始播（跳过马还没入画的空白）。
 * 画布可以比马大得多，入场段因此能从画布边缘冲进来。
 */
export async function createHorse({ canvas, model, frame, dolly, onChange }) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: "high-performance",
  });
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 60);
  scene.environment = studio(renderer);
  scene.environmentIntensity = 1.2;
  const { key, rim } = lights(scene);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(40, 40),
    new THREE.ShadowMaterial({ opacity: 0.42 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const gltf = await new GLTFLoader().parseAsync(await model, "");
  tune(gltf.scene);
  scene.add(gltf.scene);
  const torso = gltf.scene.getObjectByName("torso");
  const mixer = new THREE.AnimationMixer(gltf.scene);
  const [clip] = gltf.animations;
  const action = mixer.clipAction(clip);
  action.setLoop(THREE.LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();

  const { duration } = clip;
  const p = new THREE.Vector3();
  let time = 0;
  let playing = false;
  let raf = 0;
  let prev = 0;
  let dpr = deviceDpr();
  let slow = 0;
  let W = 0;
  let H = 0;

  function aim() {
    const f = frame();
    const base = f.height / HEIGHT;
    // 奔跑在远处，略微推近看清步态；走近时退回，终态画面不受影响
    const near = 1 - smooth(1, 3.2, time);
    const push = dolly * smooth(2, 2.9, time) * (1 - smooth(3, 4, time));
    const ppm = base * (1 + 0.14 * dolly * near);
    // 横向跟拍：远处按实际速度跑入，进入圆弧后镜头渐渐跟上，马在画面里始终向左、平顺停住
    const far = (ppm * DIST) / (DIST - p.z);
    const soft = (x) => TRACK.soft * Math.log1p(Math.exp((x - TRACK.at) / TRACK.soft));
    const follow = far * (p.x - soft(p.x) + soft(0)) + f.lead * (1 - smooth(1.2, 3.5, time));
    camera.fov = (Math.atan(H / 2 / (DIST * ppm)) * 360) / Math.PI; // 竖直视角按终态像素比例反推
    camera.aspect = W / H;
    camera.position.set(CENTER_X, EYE - 0.1 * push, DIST - 0.35 * push);
    // 用视口偏移把终态对准指定位置，避免转动镜头带来的透视歪斜
    camera.setViewOffset(
      W,
      H,
      W / 2 - f.x + follow,
      H / 2 - (f.ground - (EYE - GROUND) * base),
      W,
      H,
    );
    camera.updateProjectionMatrix();
  }
  function render() {
    if (!W || !H) return;
    // 正好取到末尾时混合器会回到第 0 帧
    mixer.setTime(Math.min(time, duration - 1e-5));
    torso.getWorldPosition(p);
    key.position.set(p.x - 1.6, 7, p.z + 3.2);
    key.target.position.set(p.x, 0.8, p.z);
    rim.position.set(p.x + 4, 3, p.z - 5);
    rim.target.position.set(p.x, 1, p.z);
    aim();
    renderer.render(scene, camera);
  }
  function apply() {
    renderer.setPixelRatio(dpr);
    renderer.setSize(W, H, false);
  }
  /** 直接停在终态；恢复播放中可能降低的分辨率。 */
  function finish() {
    time = duration;
    playing = false;
    dpr = deviceDpr();
    apply();
    render();
    onChange();
  }
  function tick(now) {
    raf = 0;
    if (!playing) return;
    const dt = prev ? Math.min(100, now - prev) : 0;
    prev = now;
    time += dt / 1000;
    if (time >= duration) {
      finish();
      return;
    }
    // 连续掉帧时降低分辨率，动作时长不变
    slow = dt > 30 ? slow + 1 : Math.max(0, slow - 1);
    if (slow > 6 && dpr > 1) {
      dpr = Math.max(1, dpr * 0.75);
      slow = 0;
      apply();
    }
    render();
    raf = requestAnimationFrame(tick);
  }

  await renderer.compileAsync(scene, camera);
  return {
    get playing() {
      return playing;
    },
    get ended() {
      return time >= duration;
    },
    resize(w, h) {
      if (w !== W || h !== H) {
        W = w;
        H = h;
        apply();
      }
      if (!playing) render();
    },
    /** 从暂停处继续；已播完则从头重播。 */
    play() {
      if (playing) return;
      if (time >= duration) time = 0;
      if (!time) time = frame().from;
      playing = true;
      prev = 0;
      if (!raf) raf = requestAnimationFrame(tick);
      onChange();
    },
    pause() {
      playing = false;
      onChange();
    },
    finish,
  };
}
