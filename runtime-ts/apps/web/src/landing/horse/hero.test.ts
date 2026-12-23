// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderLandingBody } from "../../../landing-html.mjs";

const film = { draw: vi.fn(), resize: vi.fn(), settle: vi.fn() };
const createFilm = vi.fn();
const play = vi.fn<() => Promise<void>>();
let reduced: { matches: boolean; change: () => void };
let intersect: (isIntersecting: boolean) => void;
let media: { paused: boolean; ended: boolean; readyState: number; networkState: number };
let frame: ((now: number, metadata: { mediaTime: number }) => void) | undefined;

const query = <T extends Element>(selector: string) => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`缺少 ${selector}`);
  return element;
};
const ride = () => query(".ride").classList;
const still = () => document.querySelector<HTMLImageElement>(".horse-still");
const video = () => query<HTMLVideoElement>(".horse-film");
const button = () => query<HTMLButtonElement>(".pause");
const label = () => button().getAttribute("aria-label");

/** 浏览器呈现一帧影片。 */
function present(mediaTime = 0) {
  const callback = frame;
  frame = undefined;
  callback?.(0, { mediaTime });
}
/** 影片数据够播完。 */
function buffered() {
  media.readyState = 4;
  video().dispatchEvent(new Event("canplaythrough"));
}
function end() {
  Object.assign(media, { paused: true, ended: true });
  video().dispatchEvent(new Event("ended"));
}

beforeEach(() => {
  vi.useFakeTimers();
  reduced = { matches: false, change: () => undefined };
  media = { paused: true, ended: false, readyState: 0, networkState: 2 };
  frame = undefined;
  for (const mock of Object.values(film)) mock.mockReset();
  createFilm.mockReset().mockReturnValue(film);
  vi.doMock("./film.js", async (original) => ({ ...(await original<object>()), createFilm }));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  play.mockReset().mockImplementation(async () => {
    Object.assign(media, { paused: false, ended: false });
  });
  const prototype = HTMLMediaElement.prototype;
  vi.spyOn(prototype, "play").mockImplementation(play);
  vi.spyOn(prototype, "pause").mockImplementation(() => {
    media.paused = true;
  });
  vi.spyOn(prototype, "load").mockImplementation(() => undefined);
  for (const key of ["paused", "ended", "readyState", "networkState"] as const)
    vi.spyOn(prototype, key, "get").mockImplementation(() => media[key] as never);
  HTMLVideoElement.prototype.requestVideoFrameCallback = (callback) => {
    frame = callback as typeof frame;
    return 1;
  };
  HTMLImageElement.prototype.decode = async () => undefined;
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  vi.stubGlobal("matchMedia", (text: string) => ({
    get matches() {
      return text.includes("reduced-motion") && reduced.matches;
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
  vi.useRealTimers();
  localStorage.clear();
  document.body.replaceChildren();
  vi.doUnmock("./film.js");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

/** 打开首页并让首屏进入视口。 */
async function open(visible = true) {
  // @ts-expect-error 首页脚本是没有类型声明的 JavaScript
  await import("./hero.js");
  intersect(visible);
}
const flush = () => vi.advanceTimersByTimeAsync(0);

it.each(["zh-CN", "en"] as const)("%s 页面在 HTML 里就声明影片，按屏幕只取一版", (locale) => {
  document.body.innerHTML = renderLandingBody(locale);
  expect(video().preload).toBe("auto");
  expect(video().hasAttribute("muted")).toBe(true);
  expect(video().hasAttribute("playsinline")).toBe(true);
  const [phone, desktop, ...rest] = video().querySelectorAll("source");
  expect(rest).toEqual([]);
  expect(phone?.getAttribute("src")).toContain("film-phone.mp4");
  expect(phone?.media).toContain("max-width: 760px");
  expect(desktop?.getAttribute("src")).toContain("film.mp4");
  // 减少动态效果时一版都不下载
  for (const part of `${phone?.media},${desktop?.media}`.split(","))
    expect(part).toContain("prefers-reduced-motion: no-preference");
});

it("数据够播完才起跑，第一帧画好才显示，等待时不放静图", async () => {
  await open();
  await vi.advanceTimersByTimeAsync(3000);
  expect(play).not.toHaveBeenCalled();
  expect(still()).toBeNull();
  expect(ride().contains("is-live")).toBe(false);

  buffered();
  await flush();
  expect(play).toHaveBeenCalledTimes(1);
  expect(ride().contains("is-live")).toBe(false);
  present(0.1);
  expect(film.draw).toHaveBeenLastCalledWith(0.1);
  expect(ride().contains("is-live")).toBe(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(still()).toBeNull();
  expect(label()).toBe("暂停动画");
});

it("浏览器不肯预先下载时直接播放，由播放触发下载", async () => {
  await open();
  Object.assign(media, { readyState: 1, networkState: 1 });
  video().dispatchEvent(new Event("suspend"));
  expect(play).toHaveBeenCalledTimes(1);
});

it("离开视口或隐藏标签页即暂停，回来接着跑", async () => {
  await open(false);
  buffered();
  expect(play).not.toHaveBeenCalled();
  intersect(true);
  await flush();
  present();
  expect(media.paused).toBe(false);

  intersect(false);
  expect(media.paused).toBe(true);
  intersect(true);
  expect(media.paused).toBe(false);

  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(media.paused).toBe(true);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(media.paused).toBe(false);
});

it("播完停在画布上并换成清晰静图，按钮可以重播，标签随语言切换", async () => {
  await open();
  buffered();
  await flush();
  present();
  end();
  await flush();
  expect(film.settle).toHaveBeenCalledTimes(1);
  // 静图画进画布，不另外叠一张
  expect(still()).toBeNull();
  expect(ride().contains("is-live")).toBe(true);
  expect(label()).toBe("播放动画");
  intersect(false);
  intersect(true);
  expect(play).toHaveBeenCalledTimes(1);

  query<HTMLButtonElement>('.landing-language button[lang="en"]').click();
  expect(label()).toBe("Play animation");
  expect(query(".horse").getAttribute("aria-label")).toContain("mechanical warhorse");
  button().click();
  expect(play).toHaveBeenCalledTimes(2);
  expect(video().currentTime).toBe(0);
  expect(label()).toBe("Pause animation");
});

it("自动播放被拒时放静图并一直留着，点播放后再跑", async () => {
  play.mockRejectedValueOnce(Object.assign(new Error("拒绝"), { name: "NotAllowedError" }));
  await open();
  buffered();
  await flush();
  expect(still()?.src).toContain("still.webp");
  expect(ride().contains("is-still")).toBe(false);
  expect(label()).toBe("播放动画");
  buffered();
  intersect(false);
  intersect(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(play).toHaveBeenCalledTimes(1);

  button().click();
  await flush();
  expect(still()).not.toBeNull();
  present();
  expect(still()).toBeNull();
  expect(ride().contains("is-live")).toBe(true);
});

it("太久没数据就放静图，之后数据到了也不自动起跑", async () => {
  await open();
  await vi.advanceTimersByTimeAsync(8100);
  expect(still()).not.toBeNull();
  buffered();
  await vi.advanceTimersByTimeAsync(1000);
  expect(play).not.toHaveBeenCalled();
  expect(still()).not.toBeNull();
  button().click();
  expect(play).toHaveBeenCalledTimes(1);
});

it("跑到一半断流，短暂等待可以续上，太久则停在静图", async () => {
  await open();
  buffered();
  await flush();
  present();
  video().dispatchEvent(new Event("waiting"));
  await vi.advanceTimersByTimeAsync(2000);
  video().dispatchEvent(new Event("playing"));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(ride().contains("is-live")).toBe(true);

  video().dispatchEvent(new Event("waiting"));
  await vi.advanceTimersByTimeAsync(4100);
  expect(ride().contains("is-live")).toBe(false);
  expect(still()).not.toBeNull();
  expect(label()).toBe("播放动画");
});

it("减少动态效果时只放静图；关闭后留着静图，点播放才跑", async () => {
  reduced.matches = true;
  await open();
  buffered();
  expect(ride().contains("is-still")).toBe(true);
  expect(still()?.alt).toBe(query(".horse").getAttribute("aria-label"));
  expect(createFilm).not.toHaveBeenCalled();
  expect(play).not.toHaveBeenCalled();

  reduced.matches = false;
  reduced.change();
  await flush();
  expect(ride().contains("is-still")).toBe(false);
  expect(still()).not.toBeNull();
  expect(play).not.toHaveBeenCalled();
  button().click();
  await flush();
  present();
  expect(ride().contains("is-live")).toBe(true);

  reduced.matches = true;
  reduced.change();
  expect(media.paused).toBe(true);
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
  [
    "脚本运行前影片已加载失败",
    () => {
      media.networkState = 3;
    },
    nothing,
  ],
  ["解码失败", nothing, () => void video().dispatchEvent(new Event("error"))],
  [
    "播放中丢失 WebGL 上下文",
    nothing,
    () => void query(".horse").dispatchEvent(new Event("webglcontextlost")),
  ],
];
it.each(failures)("%s时放静图，不再播放", async (_name, before, after) => {
  before();
  await open();
  after();
  expect(ride().contains("is-still")).toBe(true);
  expect(ride().contains("is-live")).toBe(false);
  play.mockClear();
  buffered();
  intersect(true);
  expect(play).not.toHaveBeenCalled();
});
