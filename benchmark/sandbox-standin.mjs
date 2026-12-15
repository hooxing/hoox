import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { readBody, readJson, serve } from "./mock-server.mjs";
import { fixedCommand } from "./scenarios.mjs";

const executeFile = promisify(execFile);
const wrappedCommand = `cd -- '/workspace' && exec /bin/bash -c '${fixedCommand}'`;

function frame(value) {
  const payload = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(5);
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function reply(response, value) {
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
}

export function startSandboxStandIn(controlKey) {
  const sessions = new Map();
  const volumes = new Map();
  const stats = { created: 0, resumed: 0, paused: 0, killed: 0, commandsExecuted: 0 };
  return serve(async (request, response) => {
    const path = request.url;
    const method = request.method;
    if (method === "POST" && path === "/process.Process/Start") {
      const id = /^49983-([a-f0-9-]+)\.bench\.invalid$/u.exec(request.headers.host ?? "")?.[1];
      const session = sessions.get(id);
      if (
        session?.state !== "running" ||
        request.headers["x-access-token"] !== session.envdAccessToken
      ) {
        response.writeHead(404).end();
        return;
      }
      const body = await readBody(request, 64 * 1024);
      if (body.length < 5 || body[0] !== 0 || body.readUInt32BE(1) !== body.length - 5) {
        response.writeHead(400).end();
        return;
      }
      const command = JSON.parse(body.subarray(5).toString("utf8")).process;
      const script = command?.args?.[2];
      const op = command?.envs?.CUBE_WS_OP;
      let stdout;
      if (script === wrappedCommand) {
        // 只执行固定二进制和参数。请求提供的脚本、环境和路径均不进入子进程。
        ({ stdout } = await executeFile("/bin/echo", ["benchmark-sandbox-ok"], {
          env: {},
          timeout: 1_000,
        }));
        stats.commandsExecuted++;
      } else if (op === "snapshot") {
        stdout = "[]";
      } else if (op === "probe" || op === "ensure_directory") {
        stdout = "OK\n";
      } else if (
        script?.startsWith("set -eu\nas_root()") &&
        /\nthread_target='\/resources\/\.thread-files\/thread_[a-f0-9-]+\/files'\n/u.test(script) &&
        script.endsWith("\nprepare_thread_entrypoint")
      ) {
        // 模拟作用域卷上的固定链接准备，空 Workspace 不保存文件。
        stdout = "";
      } else if (script === "set -u\n[ -d '/resources' ] || exit 70") {
        stdout = "";
      } else {
        response.writeHead(400).end();
        return;
      }
      response
        .writeHead(200, { "content-type": "application/connect+json" })
        .end(
          Buffer.concat([
            frame({ event: { data: { stdout: Buffer.from(stdout).toString("base64") } } }),
            frame({ event: { end: { exitCode: 0 } } }),
          ]),
        );
      return;
    }

    if (request.headers.authorization !== `Bearer ${controlKey}`) {
      response.writeHead(401).end();
      return;
    }
    if (method === "GET" && path === "/volumes") {
      reply(response, [...volumes.values()]);
      return;
    }
    if (method === "POST" && path === "/volumes") {
      const { name } = await readJson(request);
      if (typeof name !== "string" || !/^rfs3-[a-f0-9]{64}$/u.test(name)) {
        response.writeHead(400).end();
      } else if (volumes.has(name)) {
        response.writeHead(409).end();
      } else {
        const volume = { name, volumeID: name };
        volumes.set(name, volume);
        reply(response, volume);
      }
      return;
    }
    if (method === "GET" && path?.startsWith("/volumes/")) {
      const volume = volumes.get(path.slice(9));
      if (volume) reply(response, volume);
      else response.writeHead(404).end();
      return;
    }
    if (method === "GET" && (path === "/v2/sandboxes" || path === "/sandboxes")) {
      reply(
        response,
        [...sessions.values()].map(({ envdAccessToken: _, ...session }) => session),
      );
      return;
    }
    if (method === "POST" && path === "/sandboxes") {
      const { templateID, metadata } = await readJson(request);
      const session = {
        sandboxID: randomUUID(),
        templateID,
        metadata,
        domain: "bench.invalid",
        envdAccessToken: randomUUID(),
        state: "running",
      };
      sessions.set(session.sandboxID, session);
      stats.created++;
      reply(response, session);
      return;
    }
    const match = /^\/sandboxes\/([a-f0-9-]+)(?:\/(connect|pause))?$/u.exec(path ?? "");
    const session = match && sessions.get(match[1]);
    if (session) {
      if (method === "POST" && match[2] === "connect") {
        await readJson(request);
        if (session.state === "paused") stats.resumed++;
        session.state = "running";
        reply(response, session);
        return;
      }
      if (method === "POST" && match[2] === "pause") {
        session.state = "paused";
        stats.paused++;
        response.writeHead(204).end();
        return;
      }
      if (method === "GET" && match[2] === undefined) {
        reply(response, session);
        return;
      }
      if (method === "DELETE" && match[2] === undefined) {
        sessions.delete(session.sandboxID);
        stats.killed++;
        response.writeHead(204).end();
        return;
      }
    }
    response.writeHead(404).end();
  }, stats);
}
