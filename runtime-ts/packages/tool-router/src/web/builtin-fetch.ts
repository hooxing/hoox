import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";
import { parsePublicUrl, resolvePublicAddress } from "./public-url.js";
import {
  projectWebFailure,
  targetHttpFailure,
  targetNetworkFailure,
  WebToolError,
} from "./web-errors.js";

const MAX_DOWNLOAD = 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 15_000;
const httpAgent = new http.Agent({ keepAlive: false });
const httpsAgent = new https.Agent({ keepAlive: false });
const markdown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });

export interface WebPage {
  sourceUrl: string;
  title: string;
  markdown: string;
}

async function openPinned(
  url: URL,
  target: { address: string; family: number },
  signal: AbortSignal,
) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const tls = url.protocol === "https:";
    // 保留 Host 与 TLS SNI，但套接字只连接通过检查的 IP，不再查 DNS 或使用环境代理。
    const req = (tls ? https : http).get(
      url,
      {
        signal,
        agent: tls ? httpsAgent : httpAgent,
        family: target.family,
        lookup: (_host, _opts, callback) => callback(null, target.address, target.family),
        headers: {
          accept: "text/html, application/xhtml+xml, text/markdown, text/plain",
          "accept-encoding": "identity",
        },
      },
      resolve,
    );
    req.once("error", reject);
  });
}

export async function fetchPublicPage(
  input: string,
  callerSignal?: AbortSignal,
  dependencies = {
    resolve: resolvePublicAddress,
    open: openPinned,
  },
): Promise<WebPage> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = callerSignal === undefined ? timeout : AbortSignal.any([timeout, callerSignal]);
  try {
    let url = parsePublicUrl(input);
    for (let hop = 0; ; hop++) {
      let address: { address: string; family: number };
      try {
        address = await dependencies.resolve(url, signal);
      } catch (error) {
        if (error instanceof WebToolError || signal.aborted) throw projectWebFailure(error, signal);
        throw targetNetworkFailure(error);
      }
      let response: IncomingMessage;
      try {
        response = await dependencies.open(url, address, signal);
      } catch (error) {
        if (error instanceof WebToolError || signal.aborted) throw projectWebFailure(error, signal);
        throw targetNetworkFailure(error);
      }
      try {
        const status = response.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status)) {
          const location = response.headers.location;
          if (!location || hop === MAX_REDIRECTS)
            throw new WebToolError("REDIRECT_LIMIT", "网页重定向无效或次数超过上限");
          url = parsePublicUrl(location, url);
          continue;
        }
        if (status < 200 || status >= 300) throw targetHttpFailure(status);
        const type = response.headers["content-type"] ?? "";
        const encoding = response.headers["content-encoding"]?.toLowerCase();
        if (encoding !== undefined && encoding !== "identity")
          throw new WebToolError("CONTENT_UNSUPPORTED", "网页服务未按要求返回未压缩内容");
        if (!/^(?:text\/(?:html|plain|markdown)|application\/xhtml\+xml)(?:;|$)/iu.test(type))
          throw new WebToolError("CONTENT_UNSUPPORTED", "仅支持 HTML、Markdown 和纯文本网页");
        const tooLarge = () => new WebToolError("RESPONSE_TOO_LARGE", "网页响应超过 1 MiB");
        if (Number(response.headers["content-length"]) > MAX_DOWNLOAD) throw tooLarge();
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of response) {
          size += chunk.length;
          if (size > MAX_DOWNLOAD) throw tooLarge();
          chunks.push(chunk);
        }
        signal.throwIfAborted();
        const bytes = Buffer.concat(chunks, size);
        const page = /^(?:text\/html|application\/xhtml\+xml)/iu.test(type)
          ? await parseHtml(bytes, url, type)
          : { title: "", markdown: decodeText(bytes, type) };
        if (!page.markdown.trim())
          throw new WebToolError("INVALID_RESPONSE", "未找到可读取的网页正文");
        return { sourceUrl: url.href, ...page };
      } finally {
        response.destroy();
      }
    }
  } catch (error) {
    throw projectWebFailure(error, signal);
  }
}

function decodeText(bytes: Buffer, contentType: string) {
  const charset = /charset\s*=\s*["']?([\w-]+)/iu.exec(contentType)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return bytes.toString("utf-8");
  }
}

async function parseHtml(bytes: Buffer, url: URL, contentType: string) {
  const { JSDOM, VirtualConsole } = await import("jsdom");
  // jsdom 默认不执行脚本、不加载子资源；不要把页面解析警告转发到宿主日志。
  const dom = new JSDOM(bytes, {
    url: url.href,
    contentType,
    virtualConsole: new VirtualConsole(),
  });
  try {
    const document = dom.window.document;
    document
      .querySelectorAll("base,script,style,iframe,object,embed,form,svg,video,audio")
      .forEach((tag) => {
        tag.remove();
      });
    if (document.getElementsByTagName("*").length > 20_000)
      throw new WebToolError("RESPONSE_TOO_LARGE", "网页结构超过可处理上限");
    const article = new Readability(document).parse();
    if (!article?.content)
      return { title: document.title, markdown: document.body?.textContent?.trim() ?? "" };
    const template = document.createElement("template");
    template.innerHTML = article.content;
    for (const link of template.content.querySelectorAll("a[href]")) {
      try {
        link.setAttribute("href", parsePublicUrl(link.getAttribute("href") ?? "", url).href);
      } catch {
        link.removeAttribute("href");
      }
    }
    template.content.querySelectorAll("img,picture").forEach((tag) => {
      tag.remove();
    });
    return { title: article.title ?? "", markdown: markdown.turndown(template.innerHTML) };
  } finally {
    dom.window.close();
  }
}
