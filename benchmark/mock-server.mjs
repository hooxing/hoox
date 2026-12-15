import { once } from "node:events";
import { createServer } from "node:http";

export async function serve(handle, stats) {
  const server = createServer((request, response) => {
    const controller = new AbortController();
    response.once("close", () => controller.abort());
    Promise.resolve(handle(request, response, controller.signal)).catch(() => {
      if (controller.signal.aborted) return;
      if (response.headersSent) response.destroy();
      else response.writeHead(400).end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    port: server.address().port,
    stats,
    close() {
      return new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    },
  };
}

export async function readBody(request, limit = 2 * 1024 * 1024) {
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) throw new Error("模拟请求超过大小上限");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

export async function readJson(request) {
  return JSON.parse((await readBody(request)).toString("utf8"));
}
