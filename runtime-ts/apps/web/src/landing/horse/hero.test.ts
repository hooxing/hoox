// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderLandingBody } from "../../../landing-html.mjs";

type PlayerOptions = {
  canvas: HTMLCanvasElement;
  model: Promise<ArrayBuffer>;
  onChange: () => void;
};

const horse = {
  playing: false,
  ended: false,
  resize: vi.fn(),
  play: vi.fn(),
  pause: vi.fn(),
  finish: vi.fn(),
};
const createHorse = vi.fn<(options: PlayerOptions) => Promise<typeof horse>>();
let reduced: { matches: boolean; change: () => void };
let intersect: (isIntersecting: boolean) => void;
let webgl: boolean;
const fetchModel = vi.fn<(url: string) => Promise<Response>>();
const animate = vi.fn<(frames: Keyframe[]) => Pick<Animation, "finished" | "cancel">>();

const query = <T extends Element>(selector: string) => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`缺少 ${selector}`);
  return element;
};
const ride = () => query(".ride").classList;
const still = () => document.querySelector<HTMLImageElement>(".horse-still");

beforeEach(() => {
  webgl = true;
  reduced = { matches: false, change: () => undefined };
  Object.assign(horse, { playing: false, ended: false });
  horse.play.mockReset();
  createHorse.mockReset().mockImplementation(async ({ onChange }) => {
    horse.play.mockImplementation(() => {
      Object.assign(horse, { playing: true, ended: false });
      onChange();
    });
    horse.pause.mockImplementation(() => {
      horse.playing = false;
      onChange();
    });
    horse.finish.mockImplementation(() => {
      Object.assign(horse, { playing: false, ended: true });
      onChange();
    });
    return horse;
  });
  fetchModel.mockReset().mockImplementation(async () => new Response(new Uint8Array(4)));
  vi.stubGlobal("fetch", fetchModel);
  // jsdom 没有图片解码和动画
  animate.mockReset().mockImplementation(() => ({
    finished: Promise.resolve() as unknown as Promise<Animation>,
    cancel: () => undefined,
  }));
  HTMLElement.prototype.animate = animate as never;
  HTMLImageElement.prototype.decode = async () => undefined;
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(720);
  vi.doMock("./player.js", () => ({ createHorse }));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((type: string) =>
    type === "webgl2" && webgl ? {} : null) as never);
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return reduced.matches;
    },
    addEventListener: (_type: string, listener: () => void) => {
      reduced.change = listener;
    },
  }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        intersect = (isIntersecting) => callback([{ isIntersecting }]);
      }
      observe() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
    },
  );
  localStorage.setItem("hoox.ui-locale", "zh-CN");
  document.documentElement.lang = "zh-CN";
  document.body.innerHTML = renderLandingBody("zh-CN");
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  document.body.replaceChildren();
  vi.doUnmock("./player.js");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

async function loadHero() {
  // @ts-expect-error 首页脚本是没有类型声明的 JavaScript
  await import("./hero.js");
}
/** 打开首页并让首屏进入视口。 */
async function open() {
  await loadHero();
  intersect(true);
}

it("首屏进入视口后才加载，播放中离开视口或隐藏标签页即暂停", async () => {
  await loadHero();
  intersect(false);
  await new Promise((done) => setTimeout(done, 50));
  expect(createHorse).not.toHaveBeenCalled();

  intersect(true);
  await vi.waitFor(() => expect(horse.playing).toBe(true));
  expect(fetchModel.mock.calls[0]?.[0]).toMatch(/horse.*\.glb/u);
  expect((await createHorse.mock.calls[0]?.[0].model)?.byteLength).toBe(4);
  expect(ride().contains("is-live")).toBe(true);
  expect(still()).toBeNull();

  intersect(false);
  expect(horse.playing).toBe(false);
  intersect(true);
  expect(horse.playing).toBe(true);

  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(horse.playing).toBe(false);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(horse.playing).toBe(true);
  expect(createHorse).toHaveBeenCalledTimes(1);
});

it("减少动态效果时直接放静图，不下载播放器；关闭后再加载", async () => {
  reduced.matches = true;
  await open();
  expect(ride().contains("is-still")).toBe(true);
  expect(still()?.src).toContain("still.webp");
  expect(still()?.alt).toBe(query(".horse").getAttribute("aria-label"));
  await new Promise((done) => setTimeout(done, 50));
  expect(createHorse).not.toHaveBeenCalled();

  reduced.matches = false;
  reduced.change();
  await vi.waitFor(() => expect(horse.playing).toBe(true));
  expect(still()).toBeNull();

  reduced.matches = true;
  reduced.change();
  expect(horse.playing).toBe(false);
  expect(ride().contains("is-still")).toBe(true);
});

it("没有 WebGL 时放静图，不下载播放器", async () => {
  webgl = false;
  await open();
  await vi.waitFor(() => expect(ride().contains("is-still")).toBe(true));
  expect(createHorse).not.toHaveBeenCalled();
});

it("模型加载失败时放静图，不再重试", async () => {
  fetchModel.mockResolvedValue(new Response(null, { status: 404 }));
  createHorse.mockImplementation(async ({ model }) => {
    await model;
    return horse;
  });
  await open();
  await vi.waitFor(() => expect(ride().contains("is-still")).toBe(true));
  intersect(false);
  intersect(true);
  expect(createHorse).toHaveBeenCalledTimes(1);
});

it("播放中丢失 WebGL 上下文时停止并放静图", async () => {
  await open();
  await vi.waitFor(() => expect(horse.playing).toBe(true));
  query(".horse").dispatchEvent(new Event("webglcontextlost"));
  expect(horse.playing).toBe(false);
  expect(ride().contains("is-still")).toBe(true);
  expect(ride().contains("is-live")).toBe(false);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(horse.playing).toBe(false);
});

it("播完后按钮可以重播，标签随状态和语言切换", async () => {
  await open();
  const button = query<HTMLButtonElement>(".pause");
  await vi.waitFor(() => expect(button.getAttribute("aria-label")).toBe("暂停动画"));
  await vi.waitFor(() => expect(horse.playing).toBe(true));
  horse.finish();
  expect(button.getAttribute("aria-label")).toBe("播放动画");
  intersect(false);
  intersect(true);
  expect(horse.playing).toBe(false);

  query<HTMLButtonElement>('.landing-language button[lang="en"]').click();
  expect(button.getAttribute("aria-label")).toBe("Play animation");
  expect(query(".horse").getAttribute("aria-label")).toContain("mechanical warhorse");
  button.click();
  expect(horse.playing).toBe(true);
  expect(button.getAttribute("aria-label")).toBe("Pause animation");
});

/** 模型下载完才能准备好的播放器；返回放行下载的函数。 */
function holdModel() {
  let release: () => void = () => undefined;
  fetchModel.mockImplementation(
    () =>
      new Promise((done) => {
        release = () => done(new Response(new Uint8Array(4)));
      }),
  );
  const create = createHorse.getMockImplementation();
  createHorse.mockImplementation(async (options) => {
    await options.model;
    if (!create) throw new Error("缺少播放器");
    return create(options);
  });
  return () => release();
}

it("很快准备好时不放静图", async () => {
  vi.useFakeTimers();
  await open();
  await vi.waitFor(() => expect(horse.playing).toBe(true));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(animate).not.toHaveBeenCalled();
  expect(still()).toBeNull();
  expect(horse.playing).toBe(true);
});

it("文件已到齐、只差准备画面时，多等一会儿再放静图", async () => {
  vi.useFakeTimers();
  createHorse.mockReturnValue(new Promise(() => undefined));
  await open();
  await vi.waitFor(() => expect(createHorse).toHaveBeenCalled());
  await vi.advanceTimersByTimeAsync(1200);
  expect(still()).toBeNull();
  await vi.advanceTimersByTimeAsync(700);
  expect(still()).not.toBeNull();
});

it("加载慢时先淡入静图，准备好后静图完全淡出，马才起跑", async () => {
  vi.useFakeTimers();
  const release = holdModel();
  await open();
  await vi.waitFor(() => expect(createHorse).toHaveBeenCalled());
  expect(still()).toBeNull();
  await vi.advanceTimersByTimeAsync(1100);
  expect(still()?.src).toContain("still-small.webp");
  expect(animate.mock.calls[0]?.[0][0]).toEqual({ opacity: 0 });
  expect(ride().contains("is-still")).toBe(false);

  let faded: () => void = () => undefined;
  animate.mockImplementation(() => ({
    finished: new Promise<void>((done) => {
      faded = done;
    }) as unknown as Promise<Animation>,
    cancel: () => undefined,
  }));
  release();
  await vi.advanceTimersByTimeAsync(1000);
  expect(animate.mock.calls[1]?.[0][1]).toEqual({ opacity: 0 });
  // 淡出途中画布还没显示，马也没有开始跑
  expect(horse.play).not.toHaveBeenCalled();
  expect(ride().contains("is-live")).toBe(false);
  expect(query(".pause").getAttribute("aria-label")).toBe("暂停动画");
  faded();
  await vi.advanceTimersByTimeAsync(0);
  expect(still()).toBeNull();
  expect(ride().contains("is-live")).toBe(true);
  expect(horse.playing).toBe(true);
});

it("加载太久就保留静图，不自动起跑，点播放后再跑", async () => {
  vi.useFakeTimers();
  const release = holdModel();
  await open();
  await vi.waitFor(() => expect(createHorse).toHaveBeenCalled());
  await vi.advanceTimersByTimeAsync(8100);
  const button = query<HTMLButtonElement>(".pause");
  expect(button.getAttribute("aria-label")).toBe("播放动画");
  release();
  await vi.advanceTimersByTimeAsync(3000);
  expect(still()).not.toBeNull();
  expect(horse.play).not.toHaveBeenCalled();

  button.click();
  await vi.advanceTimersByTimeAsync(1000);
  expect(still()).toBeNull();
  expect(horse.playing).toBe(true);
  expect(button.getAttribute("aria-label")).toBe("暂停动画");
});
