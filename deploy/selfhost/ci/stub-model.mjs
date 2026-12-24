// 端到端验证用的最小 OpenAI 兼容模型桩：固定回复一段文本，不调用工具。只用于 CI 与本地试装。
// 供应商地址必须是 HTTPS，证书和私钥由调用方生成后通过环境变量传入。
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const STUB_REPLY = "Hoox self-host check: the model reply reached the user app.";

const port = Number.parseInt(process.env.STUB_MODEL_PORT ?? "8443", 10);
const usage = { prompt_tokens: 16, completion_tokens: 12, total_tokens: 28 };

function chunk(model, delta, finishReason = null, extra = {}) {
  return `data: ${JSON.stringify({
    id: "chatcmpl-selfhost-stub",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...extra,
  })}\n\n`;
}

function start() {
  const server = createServer(
    {
      key: readFileSync(process.env.STUB_MODEL_TLS_KEY),
      cert: readFileSync(process.env.STUB_MODEL_TLS_CERT),
    },
    (request, response) => {
      const chunks = [];
      request.on("data", (data) => chunks.push(data));
      request.on("end", () => {
        console.info(`stub-model ${request.method} ${request.url}`);
        if (request.method !== "POST" || !request.url?.endsWith("/chat/completions")) {
          response.writeHead(404, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ error: { message: "not found" } }));
          return;
        }
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const model = body.model ?? "stub-model";
        if (body.stream !== true) {
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(
            JSON.stringify({
              id: "chatcmpl-selfhost-stub",
              object: "chat.completion",
              created: Math.floor(Date.now() / 1000),
              model,
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: STUB_REPLY },
                  finish_reason: "stop",
                },
              ],
              usage,
            }),
          );
          return;
        }
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write(chunk(model, { role: "assistant", content: STUB_REPLY }));
        response.write(chunk(model, {}, "stop", { usage }));
        response.end("data: [DONE]\n\n");
      });
    },
  );

  server.listen(port, process.env.STUB_MODEL_HOST ?? "127.0.0.1", () => {
    console.info(`模型桩已监听 ${server.address().port}`);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) start();
