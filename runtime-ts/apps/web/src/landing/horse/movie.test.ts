import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// @ts-expect-error 首页脚本是没有类型声明的 JavaScript
import { openMovie, readIndex } from "./movie.js";

const file = (name: string) => new Uint8Array(readFileSync(join(import.meta.dirname, name)));
type Sample = { start: number; end: number; time: number };

it.each([
  ["film-phone.mp4", 848, 1696, 265],
  ["film.mp4", 1120, 2212, 276],
])("%s 的索引与文件内容一致", (name, width, height, count) => {
  const data = file(name);
  const index = readIndex(data);
  expect(index.config).toMatchObject({
    codec: expect.stringMatching(/^avc1\.64[0-9a-f]{4}$/u),
    codedWidth: width,
    codedHeight: height,
  });
  expect(index.samples).toHaveLength(count);
  expect(index.duration).toBeCloseTo(count / 60);
  expect(index.size).toBe(data.length);
  // 每个样本都由完整的 NAL 单元组成，说明偏移没有错位
  const view = new DataView(data.buffer, data.byteOffset);
  for (const { start, end } of index.samples as Sample[]) {
    let at = start;
    while (at < end) at += 4 + view.getUint32(at);
    expect(at).toBe(end);
  }
  // 显示时刻从 0 开始，每帧一个，不重不漏
  const times = (index.samples as Sample[]).map((s) => Math.round(s.time * 60));
  expect(times.toSorted((a, b) => a - b)).toEqual(times.map((_, i) => i));
});

it("索引还没下完时返回 undefined", () => {
  expect(readIndex(file("film.mp4").slice(0, 2000))).toBeUndefined();
  expect(readIndex(new Uint8Array(0))).toBeUndefined();
});

const open = new Set<object>();
class Decoder extends EventTarget {
  static last: Decoder;
  state = "unconfigured";
  decodeQueueSize = 0;
  decoded: number[] = [];
  constructor(readonly init: VideoDecoderInit) {
    super();
    Decoder.last = this;
  }
  configure() {
    this.state = "configured";
  }
  decode({ timestamp }: { timestamp: number }) {
    this.decoded.push(timestamp);
    const frame = { timestamp, close: () => open.delete(frame) };
    open.add(frame);
    this.decodeQueueSize++;
    setTimeout(() => {
      this.decodeQueueSize--;
      this.init.output(frame as unknown as VideoFrame);
    });
  }
  async flush() {
    while (this.decodeQueueSize) await new Promise((done) => setTimeout(done));
  }
  close() {
    this.state = "closed";
  }
}

let push: (bytes: number) => Promise<void>;
let finish: () => Promise<void>;
beforeEach(() => {
  vi.useFakeTimers({ now: 0, toFake: ["performance", "setTimeout"] });
  open.clear();
  vi.stubGlobal("VideoDecoder", Decoder);
  vi.stubGlobal(
    "EncodedVideoChunk",
    class {
      constructor(init: object) {
        Object.assign(this, init);
      }
    },
  );
  const data = file("film-phone.mp4");
  let sent = 0;
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value;
    },
  });
  const settle = () => vi.advanceTimersByTimeAsync(0);
  push = async (bytes) => {
    controller.enqueue(data.slice(sent, sent + bytes));
    sent += bytes;
    await settle();
  };
  finish = async () => {
    if (sent < data.length) controller.close();
    await settle();
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(body)),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const start = () => {
  const onError = vi.fn();
  return { movie: openMovie("/film.mp4", { onChange: () => {}, onError }), onError };
};

it("按网速估计能一口气播完才算准备好，提前解码的帧数有上限", async () => {
  const { movie, onError } = start();
  vi.advanceTimersByTime(1000);
  await push(60_000);
  // 60 KB/s 远不够
  expect(movie.head()).toBeGreaterThan(0);
  expect(movie.ready()).toBe(false);
  expect(open.size).toBeLessThanOrEqual(8);
  await push(500_000);
  expect(movie.ready()).toBe(true);
  expect(open.size).toBeLessThanOrEqual(8);
  expect(onError).not.toHaveBeenCalled();
});

it("取帧时丢掉过期的帧并继续解码，取完可以从头重播", async () => {
  const { movie } = start();
  await push(800_000);
  const seen: number[] = [];
  for (let time = 0; time < movie.end() + 0.1; time += 1 / 30) {
    const frame = movie.take(time + 1 / 120);
    if (frame) {
      seen.push(frame.timestamp);
      frame.close();
    }
    await vi.advanceTimersByTimeAsync(0);
  }
  expect(seen).toEqual(seen.toSorted((a, b) => a - b));
  expect(seen.length).toBeGreaterThan(125);
  expect(seen.at(-1)).toBe(Math.round(movie.end() * 1e6));
  expect(movie.take(99)).toBeUndefined();
  expect(Decoder.last.state).toBe("closed");

  movie.rewind();
  await vi.advanceTimersByTimeAsync(0);
  const again = movie.take(0);
  expect(again.timestamp).toBe(0);
  again.close();
  movie.close();
  await vi.advanceTimersByTimeAsync(0);
  expect(open.size).toBe(0);
});

it("浏览器不支持、下载不完整和解码出错都只报告一次", async () => {
  const cut = start();
  await push(100_000);
  await finish();
  expect(cut.onError).toHaveBeenCalledTimes(1);
  Decoder.last.init.error(new DOMException("迟到的错误"));
  expect(cut.onError).toHaveBeenCalledTimes(1);
  expect(open.size).toBe(0);

  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 404 })),
  );
  const missing = start();
  await vi.advanceTimersByTimeAsync(0);
  expect(missing.onError).toHaveBeenCalledTimes(1);

  vi.stubGlobal("VideoDecoder", undefined);
  const old = start();
  await vi.advanceTimersByTimeAsync(0);
  expect(old.onError).toHaveBeenCalledWith(new Error("浏览器不支持 WebCodecs"));
});
