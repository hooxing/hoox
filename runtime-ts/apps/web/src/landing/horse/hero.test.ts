// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderLandingBody } from "../../../landing-html.mjs";

const film = { draw: vi.fn(), resize: vi.fn(), settle: vi.fn() };
const createFilm = vi.fn();
const END = 4;
const movie = {
  ready: vi.fn(() => buffered),
  head: () => (decoded > shown ? decoded : undefined),
  take: vi.fn((time: number) => {
    const at = Math.min(time, decoded);
    if (at <= shown) return undefined;
    shown = at;
    return { timestamp: at * 1e6, displayHeight: 2, close: () => undefined };
  }),
  end: () => END,
  rewind: vi.fn(() => {
    shown = -1;
  }),
  close: vi.fn(),
};
const openMovie = vi.fn();
let reduced: { matches: boolean; change: () => void };
let intersect: (isIntersecting: boolean) => void;
let small: boolean;
/** 影片够一口气播完、已解码到第几秒、已取走到第几秒。 */
let buffered: boolean;
let decoded: number;
let shown: number;
/** 样式表里 2.5 秒的期限是否已到。 */
let late: boolean;
/** 上一个用例的脚本仍监听着 document，用完要解除。 */
let leave: AbortController;

const query = <T extends Element>(selector: string) => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`缺少 ${selector}`);
  return element;
};
const ride = () => query(".ride").classList;
const button = () => query<HTMLButtonElement>(".pause");
const label = () => button().getAttribute("aria-label");
const { onChange, onError } = {
  onChange: () => openMovie.mock.lastCall?.[1].onChange(),
  onError: (error: Error) => openMovie.mock.lastCall?.[1].onError(error),
};
/** 影片下载并解码到能播完。 */
function buffer() {
  buffered = true;
  decoded = END;
  onChange();
}
function expire() {
  late = true;
  query(".horse-still").dispatchEvent(new Event("animationend"));
}
const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  leave = new AbortController();
  const listen = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject) =>
      listen(type, listener, { signal: leave.signal }),
  );
  reduced = { matches: false, change: () => undefined };
  small = false;
  buffered = late = false;
  decoded = shown = -1;
  for (const mock of [...Object.values(film), movie.rewind, movie.close]) mock.mockClear();
  createFilm.mockReset().mockReturnValue(film);
  openMovie.mockReset().mockReturnValue(movie);
  vi.doMock("./film.js", async (original) => ({ ...(await original<object>()), createFilm }));
  vi.doMock("./movie.js", () => ({ openMovie }));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1280);
  HTMLImageElement.prototype.decode = async () => undefined;
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  // jsdom 不加载样式表，由变量代替
  vi.stubGlobal("getComputedStyle", () => ({
    visibility: late || ride().contains("is-rest") ? "visible" : "hidden",
  }));
  vi.stubGlobal("matchMedia", (text: string) => ({
    get matches() {
      return text.includes("reduced-motion") ? reduced.matches : small;
    },
    addEventListener: (_type: string, listener: () => void) => {
      if (text.includes("reduced-motion")) reduced.change = listener;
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
  leave.abort();
  vi.useRealTimers();
  localStorage.clear();
  document.body.replaceChildren();
  vi.doUnmock("./film.js");
  vi.doUnmock("./movie.js");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

/** 打开首页并让首屏进入视口。 */
async function open(visible = true) {
  // @ts-expect-error 首页脚本是没有类型声明的 JavaScript
  await import("./hero.js");
  // 首次绘制之后才建 WebGL
  await run(20);
  intersect(visible);
}

it.each([
  ["zh-CN", /机械战马/u],
  ["en", /mechanical warhorse/u],
] as const)("%s 页面不靠脚本也有静图，按屏幕只取一版", (locale, description) => {
  document.body.innerHTML = renderLandingBody(locale);
  const image = query<HTMLImageElement>("picture > .horse-still");
  expect(image.getAttribute("src")).toContain("still.webp");
  expect(image.alt).toMatch(description);
  const source = query<HTMLSourceElement>("picture > source");
  expect(source.srcset).toContain("still-phone.webp");
  expect(source.media).toContain("max-width: 760px");
});

it.each([
  [true, "film-phone.mp4"],
  [false, "film.mp4"],
])("手机屏幕为 %s 时只下载 %s", async (phone, name) => {
  small = phone;
  await open();
  expect(openMovie).toHaveBeenCalledTimes(1);
  expect(openMovie.mock.lastCall?.[0]).toContain(name);
});

it("够播完才起跑，首帧画好才显示画布，跑完停在画布上并换成清晰静图", async () => {
  await open();
  decoded = 0.1;
  onChange();
  await run(1000);
  expect(film.draw).not.toHaveBeenCalled();
  expect(ride().contains("is-live")).toBe(false);

  film.draw.mockImplementationOnce(() => expect(ride().contains("is-live")).toBe(false));
  buffer();
  expect(film.draw).toHaveBeenCalledTimes(1);
  expect(ride().contains("is-live")).toBe(true);
  expect(label()).toBe("暂停动画");
  // 起跑后静图的期限不再有作用
  expire();
  expect(ride().contains("is-live")).toBe(true);

  await run(3000);
  expect(film.settle).not.toHaveBeenCalled();
  await run(1500);
  expect(film.settle).toHaveBeenCalledTimes(1);
  expect(ride().contains("is-live")).toBe(true);
  expect(label()).toBe("播放动画");
  const draws = film.draw.mock.calls.length;
  await run(1000);
  expect(film.draw).toHaveBeenCalledTimes(draws);

  query<HTMLButtonElement>('.landing-language [role="menu"] button[lang="en"]').click();
  expect(label()).toBe("Play animation");
  expect(query(".horse").getAttribute("aria-label")).toContain("mechanical warhorse");
  button().click();
  expect(movie.rewind).toHaveBeenCalledTimes(1);
  expect(label()).toBe("Pause animation");
  await run(100);
  expect(film.draw.mock.calls.length).toBeGreaterThan(draws);
});

it("主线程卡住后接着跑，不跳帧", async () => {
  await open();
  buffer();
  await run(100);
  const before = shown;
  vi.setSystemTime(Date.now() + 3000);
  await run(40);
  expect(shown - before).toBeLessThan(0.2);
});

it("离开视口或隐藏标签页即暂停，回来接着跑", async () => {
  await open(false);
  buffer();
  expect(film.draw).not.toHaveBeenCalled();
  intersect(true);
  await run(500);
  const paused = async (action: () => void) => {
    action();
    const at = shown;
    await run(1000);
    expect(shown).toBe(at);
    return at;
  };
  const at = await paused(() => intersect(false));
  intersect(true);
  await run(100);
  expect(shown).toBeGreaterThan(at);
  expect(shown).toBeLessThan(at + 0.3);

  // 同一帧里停下又继续，速度不变
  const before = shown;
  intersect(false);
  intersect(true);
  movie.take.mockClear();
  await run(160);
  expect(movie.take.mock.calls.length).toBeLessThanOrEqual(10);
  expect(shown - before).toBeLessThan(0.2);

  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await paused(() => document.dispatchEvent(new Event("visibilitychange")));
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  await run(100);
  expect(shown).toBeGreaterThan(at + 0.1);
  await paused(() => button().click());
});

it("期限到了就留在静图，影片随后到达也不起跑，点播放才跑", async () => {
  await open();
  expire();
  expect(ride().contains("is-rest")).toBe(true);
  expect(ride().contains("is-still")).toBe(false);
  expect(label()).toBe("播放动画");
  buffer();
  intersect(false);
  intersect(true);
  await run(10_000);
  expect(film.draw).not.toHaveBeenCalled();

  button().click();
  expect(ride().contains("is-live")).toBe(true);
  expect(ride().contains("is-rest")).toBe(false);
});

it("静图先露出、脚本后到时也不起跑", async () => {
  late = true;
  await open();
  buffer();
  expect(film.draw).not.toHaveBeenCalled();
  expect(ride().contains("is-rest")).toBe(true);
});

it("WebGL 还没准备好时，影片先到也等着", async () => {
  // @ts-expect-error 首页脚本是没有类型声明的 JavaScript
  await import("./hero.js");
  intersect(true);
  buffer();
  expect(openMovie).toHaveBeenCalledTimes(1);
  expect(createFilm).not.toHaveBeenCalled();
  await run(20);
  expect(ride().contains("is-live")).toBe(true);
});

it("静图取不到时，影片来得再晚也照常跑", async () => {
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(0);
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
  await open();
  expire();
  buffer();
  expect(ride().contains("is-live")).toBe(true);
});

it("跑到一半断流，短暂等待可以续上，太久则停在静图", async () => {
  await open();
  buffered = true;
  decoded = 0.5;
  onChange();
  await run(3000);
  expect(ride().contains("is-live")).toBe(true);
  decoded = 1;
  await run(100);
  expect(shown).toBeGreaterThan(0.5);
  expect(shown).toBeLessThan(0.7);

  await run(5000);
  expect(ride().contains("is-live")).toBe(false);
  expect(ride().contains("is-rest")).toBe(true);
  expect(label()).toBe("播放动画");
});

it("减少动态效果时只放静图、不下载影片；关闭后留着静图，点播放才跑", async () => {
  reduced.matches = true;
  await open();
  expect(ride().contains("is-still")).toBe(true);
  expect(createFilm).not.toHaveBeenCalled();
  expect(openMovie).not.toHaveBeenCalled();

  reduced.matches = false;
  reduced.change();
  await run(20);
  expect(ride().contains("is-still")).toBe(false);
  expect(ride().contains("is-rest")).toBe(true);
  buffer();
  expect(ride().contains("is-live")).toBe(false);
  button().click();
  expect(ride().contains("is-live")).toBe(true);

  reduced.matches = true;
  reduced.change();
  expect(ride().contains("is-live")).toBe(false);
  expect(ride().contains("is-still")).toBe(true);
});

const nothing = (): void => undefined;
const failures: [name: string, before: () => void, after: () => void][] = [
  [
    "没有 WebGL",
    () => {
      createFilm.mockImplementation(() => {
        throw new Error("没有 WebGL");
      });
    },
    nothing,
  ],
  ["影片无法下载或解码", nothing, () => onError(new Error("解码失败"))],
  [
    "丢失 WebGL 上下文",
    nothing,
    () => void query(".horse").dispatchEvent(new Event("webglcontextlost")),
  ],
];
it.each(failures)("%s时立即放静图，不再播放", async (_name, before, after) => {
  before();
  await open();
  after();
  expect(ride().contains("is-still")).toBe(true);
  expect(ride().contains("is-rest")).toBe(true);
  buffered = true;
  decoded = END;
  intersect(true);
  await run(100);
  expect(ride().contains("is-live")).toBe(false);
});
