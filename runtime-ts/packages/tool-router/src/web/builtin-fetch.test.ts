import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { fetchPublicPage } from "./builtin-fetch.js";
import { parsePublicUrl, resolvePublicAddress } from "./public-url.js";

const url = "https://example.com/start";
const publicIP = { address: "93.184.215.14", family: 4 };
function incoming(statusCode: number, headers: IncomingMessage["headers"], body: Buffer[] = []) {
  return Object.assign(Readable.from(body), { statusCode, headers }) as unknown as IncomingMessage;
}

describe("内置网页获取", () => {
  it.each([
    "http://127.0.0.1/",
    "http://0x7f000001/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://192.168.0.1/",
    "http://169.254.169.254/",
    "http://100.100.100.200/",
    "http://168.63.129.16/",
    "https://metadata.google.internal/",
    "https://localhost./",
    "http://[::1]/",
    "http://[::ffff:192.168.0.1]/",
    "http://[fe80::1]/",
    "http://[fd00:ec2::254]/",
    "http://[2001:db8::1]/",
  ])("不出站请求受限地址 %s", async (blocked) => {
    const open = vi.fn();
    const resolve = vi.fn();
    await expect(fetchPublicPage(blocked, undefined, { resolve, open })).rejects.toMatchObject({
      code: "URL_BLOCKED",
    });
    expect(open).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each(["file:///etc/hosts", "https://user:pass@example.com/", "http://example.com:22/"])(
    "拒绝不支持的 URL %s",
    (blocked) => {
      expect(() => parsePublicUrl(blocked)).toThrow();
    },
  );

  it("所有 DNS 应答必须公网；每跳重新解析并将检查过的 IP 交给传输层", async () => {
    const dns = vi
      .fn()
      .mockResolvedValueOnce([publicIP])
      .mockResolvedValueOnce([publicIP, { address: "127.0.0.1", family: 4 }]);
    const open = vi
      .fn()
      .mockResolvedValueOnce(incoming(302, { location: "https://redirect.example/" }));
    await expect(
      fetchPublicPage(url, undefined, {
        resolve: (target, signal) => resolvePublicAddress(target, signal, dns),
        open,
      }),
    ).rejects.toMatchObject({ code: "URL_BLOCKED" });
    expect(dns.mock.calls).toEqual([["example.com"], ["redirect.example"]]);
    expect(open.mock.calls).toEqual([[new URL(url), publicIP, expect.any(AbortSignal)]]);
  });

  it("跟随公网重定向，提取静态正文并标明最终网址，不保留图片与危险链接", async () => {
    const html = Buffer.from(`<html><head><title>测试文章</title></head><body><article>
      <h1>测试文章</h1><p>网页可读正文。<a href="/source">引用</a><a href="javascript:alert(1)">无效链接</a></p>
      <p>${"内容充足，经过正文分析。".repeat(30)}</p><img src="https://example.com/track.png"><script>throw new Error('不可执行')</script>
      </article></body></html>`);
    const open = vi
      .fn()
      .mockResolvedValueOnce(incoming(301, { location: "/article" }))
      .mockResolvedValueOnce(incoming(200, { "content-type": "text/html; charset=utf-8" }, [html]));
    const page = await fetchPublicPage(url, undefined, { resolve: async () => publicIP, open });
    expect(page).toMatchObject({ sourceUrl: "https://example.com/article", title: "测试文章" });
    expect(page.markdown).toContain("[引用](https://example.com/source)");
    expect(page.markdown).not.toMatch(/track\.png|javascript:|不可执行/u);
  });

  it("将目标网页 HTTP 与 DNS 故障明确标记为目标问题", async () => {
    const resolve = async () => publicIP;
    const open = vi.fn(async () => incoming(404, { "content-type": "text/plain" }));
    await expect(fetchPublicPage(url, undefined, { resolve, open })).rejects.toMatchObject({
      code: "TARGET_HTTP",
      message: "目标网页不存在或不可用（HTTP 404）",
      upstreamStatus: 404,
    });
    await expect(
      fetchPublicPage(url, undefined, {
        resolve: async () => {
          throw Object.assign(new Error("dns"), { code: "ENOTFOUND" });
        },
        open,
      }),
    ).rejects.toMatchObject({ code: "TARGET_NETWORK", message: "无法访问该网址：域名解析失败" });
  });

  it("流式大小限制、重定向上限与取消在返回正文前生效", async () => {
    const resolve = async () => publicIP;
    const open = vi
      .fn()
      .mockResolvedValueOnce(
        incoming(200, { "content-type": "text/plain" }, [
          Buffer.alloc(1024 * 1024),
          Buffer.from("x"),
        ]),
      );
    await expect(fetchPublicPage(url, undefined, { resolve, open })).rejects.toMatchObject({
      code: "RESPONSE_TOO_LARGE",
    });
    open.mockImplementation(async () => incoming(302, { location: "/redirect" }));
    await expect(fetchPublicPage(url, undefined, { resolve, open })).rejects.toMatchObject({
      code: "REDIRECT_LIMIT",
    });
    const controller = new AbortController();
    const pending = fetchPublicPage(url, controller.signal, {
      resolve: (target, signal) =>
        resolvePublicAddress(target, signal, () => new Promise(() => {})),
      open,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "CANCELLED" });
  });
});
