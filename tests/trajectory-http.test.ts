import { randomInt } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startTrajectoryServer } from "../runtime-ts/apps/trajectory-web/src/server.js";

async function startViewer(root: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await startTrajectoryServer({
        root,
        host: "127.0.0.1",
        port: randomInt(49152, 65536),
      });
    } catch (error) {
      if (
        attempt >= 4 ||
        !(error instanceof Error && "code" in error && error.code === "EADDRINUSE")
      )
        throw error;
    }
  }
}

it("本地轨迹查看器从指定目录提供页面、列表、详情和请求文件", async () => {
  const root = await mkdtemp(join(tmpdir(), "hoox-viewer-"));
  try {
    const directory = join(root, "run_fixture", "attempt_1");
    const name = "model-turn-00-transport-0-request-complete.json";
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, name), "{}");
    const viewer = await startViewer(root);
    try {
      for (const [path, expected] of [
        ["/", "text/html"],
        ["/api/threads", { items: [{ id: "run_fixture", runCount: 1 }] }],
        ["/api/threads/run_fixture", { id: "run_fixture", runs: [{ runId: "run_fixture" }] }],
        ["/api/runs", { items: [{ runId: "run_fixture", attemptCount: 1 }] }],
        ["/api/runs/run_fixture", { runId: "run_fixture", attempts: [{ attemptId: "attempt_1" }] }],
        [`/api/files?run=run_fixture&attempt=attempt_1&name=${name}`, "text/plain"],
      ] as const) {
        const url = new URL(path, viewer.url);
        const response = await fetch(url);
        expect(response.status, path).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        if (typeof expected === "string") {
          expect(response.headers.get("content-type")).toContain(expected);
          const body = await response.text();
          if (expected === "text/plain") expect(body).toBe("{}");
          else expect(body).toContain("<html");
        } else expect(await response.json()).toMatchObject(expected);
        const head = await fetch(url, { method: "HEAD" });
        expect(head.status, path).toBe(200);
        expect(head.headers.get("content-type")).toBe(response.headers.get("content-type"));
        expect(await head.text()).toBe("");
      }
    } finally {
      await viewer.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
