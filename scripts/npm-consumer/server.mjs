import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

const threadId = "thread-fixture";
const runId = "run-fixture";
const agentId = "agent_REPLACE_WITH_PUBLISHED_ID";
const runPath = `/v1/threads/${threadId}/runs/${runId}`;

export async function serveConsumer(build) {
  const files = new Map([["/", ["text/html", await readFile(join(build, "index.html"))]]]);
  for (const name of await readdir(join(build, "assets"))) {
    const mime = name.endsWith(".css") ? "text/css" : "application/javascript";
    files.set(`/assets/${name}`, [mime, await readFile(join(build, "assets", name))]);
  }
  const cursors = [];
  const failures = [];
  const server = createServer(async (request, response) => {
    try {
      const target = request.url ?? "";
      const asset = files.get(target);
      if (asset) return response.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
      if (target === "/summary.csv") return response.end("item,total\nfixture,2\n");

      const browser = target.startsWith("/hoox/");
      const path = browser ? target.slice("/hoox".length) : target;
      const reply = (data, status = 200) =>
        response
          .writeHead(status, { "Content-Type": "application/json" })
          .end(JSON.stringify(data));
      const accepted = (data) => reply({ version: "v1", data });
      if (!browser && request.headers.authorization !== "Bearer fixture-backend-key") {
        response.setHeader("X-Request-Id", "req-fixture");
        return reply({ error: { code: "UNAUTHORIZED", message: "Fixture only" } }, 401);
      }
      if (browser) {
        assert.equal(request.headers.authorization, undefined);
        assert.equal(request.headers["hoox-end-user"], undefined);
      } else {
        assert.match(request.headers["hoox-end-user"], /^example:/u);
      }

      if (request.method === "POST") {
        assert.ok(request.headers["idempotency-key"]);
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = Buffer.concat(chunks).toString("utf8");
        if (path === "/v1/threads") {
          assert.equal(JSON.parse(body).agentDefinitionId, agentId);
          return accepted({ id: threadId });
        }
        if (path === `/v1/threads/${threadId}/runs`) {
          assert.ok(JSON.parse(body).input);
          return accepted({ id: runId, threadId, status: "queued" });
        }
        if (path.startsWith("/v1/resources/uploads")) {
          assert.match(body, /\S/u);
          return accepted({ resourceId: "resource-fixture", versionId: "version-fixture" });
        }
      }

      if (path === "/v1/agents") return accepted({ items: [{ id: agentId }] });
      if (path === runPath) return accepted({ id: runId, threadId, status: "succeeded" });
      if (path === `${runPath}/artifacts`) {
        return accepted({
          items: browser ? [] : [{ id: "artifact-fixture", name: "summary.csv" }],
        });
      }
      if (path === `${runPath}/artifacts/artifact-fixture/download`) {
        return accepted({ url: `${origin}/summary.csv` });
      }
      if (path === `${runPath}/events/stream`) {
        const cursor = request.headers["last-event-id"];
        cursors.push([browser, cursor]);
        if (cursor !== undefined) assert.equal(cursor, "attempt-fixture-1");
        const first = {
          eventId: "attempt-fixture-1",
          sequence: 1,
          type: "message.delta",
          payload: { delta: "**Hello" },
        };
        const second = {
          eventId: "attempt-fixture-2",
          sequence: 2,
          type: "message.delta",
          payload: { delta: " from Hoox**" },
        };
        const frame = {
          run: { id: runId, threadId, status: cursor ? "succeeded" : "running" },
          page: {
            attemptId: "attempt-fixture",
            hasMore: false,
            items: cursor ? [first, second] : [first],
          },
        };
        const id = frame.page.items.at(-1).eventId;
        return response
          .writeHead(200, { "Content-Type": "text/event-stream" })
          .end(`id: ${id}\nevent: run-events\ndata: ${JSON.stringify(frame)}\n\n`);
      }
      throw new Error(`未定义的测试请求：${path}`);
    } catch (error) {
      failures.push(error);
      response.writeHead(500).end();
    }
  });
  await new Promise((ready, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", ready);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, server, agentId, cursors, failures };
}
