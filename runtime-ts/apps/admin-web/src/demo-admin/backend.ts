import { sampleNotice } from "./notice.js";
import { routes, type SampleRequest } from "./routes.js";
import { publishIds, sourceId } from "./sample/ids.js";

function json(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function respond(request: SampleRequest): Promise<Response> {
  for (const [method, pattern, handle] of routes) {
    if (method !== request.method) continue;
    const match = pattern.exec(request.path);
    if (!match) continue;
    const data = await handle(
      request,
      ...match.slice(1).map((part) => sourceId(decodeURIComponent(part))),
    );
    if (data === undefined) break;
    return json(200, publishIds({ version: "v1", requestId: "sample", data }));
  }
  // 写操作与导出下载都不生效。
  if (request.method !== "GET" || request.path.endsWith("/export")) {
    sampleNotice();
    return json(403, JSON.stringify({ error: { code: "SAMPLE_READ_ONLY", retryable: false } }));
  }
  return json(404, JSON.stringify({ error: { code: "NOT_FOUND", retryable: false } }));
}

/** 用内存应答替换 fetch；任何请求都不会离开页面。 */
export function installSampleBackend(): void {
  window.fetch = async (input, init) => {
    const source = input instanceof Request ? input : undefined;
    const url = new URL(source ? source.url : String(input), window.location.href);
    const body = typeof init?.body === "string" ? init.body : undefined;
    return respond({
      method: (init?.method ?? source?.method ?? "GET").toUpperCase(),
      path: url.pathname,
      query: url.searchParams,
      body:
        body === undefined
          ? undefined
          : (JSON.parse(body, (_, value: unknown) =>
              typeof value === "string" ? sourceId(value) : value,
            ) as Record<string, unknown>),
    });
  };
}
