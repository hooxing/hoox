// 下载并解码影片，由调用方按自己的时钟取帧。
// 不用 <video>：iOS 只肯预先下载它的元数据，省电模式和部分 App 内的网页还会拒绝自动播放，两者都不受页面控制。

/** 最多提前解码几帧。解码器能同时借出的帧有限，留得太多会卡住它。 */
const AHEAD = 8;
/** 按估计网速的几分之一判断能否一口气播完，给抖动和丢包留余地。 */
const MARGIN = 1.5;

/** 读出 MP4 的解码参数和逐帧索引，索引还没下完时返回 undefined。只支持索引在前、单条视频轨、帧间隔固定、数据连续的文件。 */
export function readIndex(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const find = (from, to, type) => {
    for (let at = from; at + 8 <= to; at += Math.max(8, view.getUint32(at))) {
      if (String.fromCharCode(...data.subarray(at + 4, at + 8)) === type)
        return [at + 8, at + view.getUint32(at)];
    }
    return undefined;
  };
  const root = find(0, data.length, "moov");
  if (!root || root[1] > data.length) return undefined;
  const dig = (range, ...path) => path.reduce(([from, to], type) => find(from, to, type), range);
  const media = dig(root, "trak", "mdia");
  const table = dig(media, "minf", "stbl");
  const scale = view.getUint32(dig(media, "mdhd")[0] + 12);
  const step = view.getUint32(dig(table, "stts")[0] + 12);
  // stsd 有 8 字节表头，avc1 描述有 8 字节盒头和 78 字节固定字段
  const [entry, entryEnd] = dig(table, "stsd");
  const [avc, avcEnd] = find(entry + 94, entryEnd, "avcC");
  const description = data.slice(avc, avcEnd);

  const offsets = [];
  const [ctts] = dig(table, "ctts");
  for (let i = 0; i < view.getUint32(ctts + 4); i++) {
    const at = ctts + 8 + i * 8;
    for (let n = view.getUint32(at); n > 0; n--) offsets.push(view.getUint32(at + 4));
  }
  const [stsz] = dig(table, "stsz");
  const samples = [];
  let end = view.getUint32(dig(table, "stco")[0] + 8);
  for (let i = 0; i < view.getUint32(stsz + 8); i++) {
    const start = end;
    end += view.getUint32(stsz + 12 + i * 4);
    samples.push({ start, end, time: (i * step + offsets[i]) / scale });
  }
  const first = Math.min(...samples.map((sample) => sample.time));
  for (const sample of samples) sample.time -= first;
  return {
    samples,
    size: end,
    duration: (samples.length * step) / scale,
    config: {
      codec: `avc1.${[...description.subarray(1, 4)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`,
      codedWidth: view.getUint16(entry + 40),
      codedHeight: view.getUint16(entry + 42),
      description,
    },
  };
}

/** 立刻开始下载和解码。有新进展时调用 onChange，出错时调用 onError。 */
export function openMovie(url, { onChange, onError }) {
  const since = performance.now();
  let data = new Uint8Array(0);
  let received = 0;
  let index;
  let decoder;
  let fed = 0;
  let got = 0;
  let flushed = false;
  /** 已解码、还没显示的帧，按时间排列。 */
  let frames = [];
  let failed = false;

  function drop() {
    for (const frame of frames) frame.close();
    frames = [];
    if (decoder && decoder.state !== "closed") decoder.close();
    decoder = undefined;
  }
  function fail(error) {
    if (failed) return;
    failed = true;
    drop();
    onError(error);
  }

  function start() {
    const mine = new VideoDecoder({
      output(frame) {
        if (decoder !== mine) {
          frame.close();
          return;
        }
        got++;
        // 规范要求按显示顺序输出，排序只为防个别实现不守
        const at = frames.findLastIndex((other) => other.timestamp < frame.timestamp) + 1;
        frames.splice(at, 0, frame);
        feed();
        onChange();
      },
      error(error) {
        if (decoder === mine) fail(error);
      },
    });
    decoder = mine;
    fed = got = 0;
    flushed = false;
    mine.addEventListener("dequeue", feed);
    mine.configure(index.config);
    feed();
  }

  function feed() {
    if (decoder?.state !== "configured" || flushed) return;
    const { samples } = index;
    while (fed < samples.length && samples[fed].end <= received) {
      // 手里一帧都没有时继续送：有的解码器要攒够重排的帧才输出
      const busy = frames.length || decoder.decodeQueueSize;
      if (busy && fed - got + frames.length >= AHEAD) return;
      const { start: from, end, time } = samples[fed];
      decoder.decode(
        new EncodedVideoChunk({
          type: fed === 0 ? "key" : "delta",
          timestamp: Math.round(time * 1e6),
          data: data.subarray(from, end),
        }),
      );
      fed++;
    }
    if (fed < samples.length) return;
    flushed = true;
    const mine = decoder;
    // 解码完就关掉：系统会回收闲置的解码器并报错。重播或出错时会中断 flush，不算错误
    mine.flush().then(
      () => {
        if (mine.state !== "closed") mine.close();
      },
      () => undefined,
    );
  }

  async function download() {
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`影片无法加载：${response.status}`);
    data = new Uint8Array(Number(response.headers.get("content-length")) || 2 ** 20);
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done || failed) break;
      if (received + value.length > data.length) {
        const larger = new Uint8Array(2 * (received + value.length));
        larger.set(data.subarray(0, received));
        data = larger;
      }
      data.set(value, received);
      received += value.length;
      index ??= readIndex(data.subarray(0, received));
      if (index && !decoder) start();
      feed();
      onChange();
    }
    if (!failed && !(received >= index?.size)) throw new Error("影片不完整");
  }
  // 推迟一拍，调用方才能先拿到返回值
  Promise.resolve()
    .then(() => {
      if (!globalThis.VideoDecoder) throw new Error("浏览器不支持 WebCodecs");
      return download();
    })
    .catch(fail);

  return {
    /** 首帧已解码，并且按目前网速能一口气播完。 */
    ready() {
      if (!frames.length) return false;
      if (received >= index.size) return true;
      const pace = (MARGIN * (performance.now() - since)) / 1000 / received;
      return index.samples.every(({ end, time }) => (end - received) * pace <= time);
    },
    /** 已解码到第几秒；全部解码后是影片时长。没有数据时为 undefined。 */
    head() {
      const last = frames.at(-1);
      return last && last.timestamp / 1e6;
    },
    /** 取出 time 秒该显示的帧，用完要 close()。没有更新的帧时返回 undefined。 */
    take(time) {
      const next = frames.findIndex((frame) => frame.timestamp / 1e6 > time);
      const due = frames.splice(0, next < 0 ? frames.length : next);
      const frame = due.pop();
      for (const late of due) late.close();
      if (frame) feed();
      return frame;
    },
    /** 最后一帧开始显示的时刻（秒）。 */
    end: () => index.duration - index.duration / index.samples.length,
    rewind() {
      drop();
      if (index && !failed) start();
    },
    close: drop,
  };
}
