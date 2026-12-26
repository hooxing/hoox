import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { cp, mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const sdkDir = join(repoRoot, "runtime-ts", "packages", "sdk");
const exampleDir = join(repoRoot, "examples", "api-backend");

async function prepareStandaloneExample(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "hoox-api-backend-example-"));
  await cp(join(exampleDir, "main.mjs"), join(dir, "main.mjs"));
  await cp(join(exampleDir, "sales.csv"), join(dir, "sales.csv"));
  await mkdir(join(dir, "node_modules", "@hooxing"), { recursive: true });
  await symlink(sdkDir, join(dir, "node_modules", "@hooxing", "sdk"), "dir");
  return {
    dir,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

async function runExample(
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [join(cwd, "main.mjs")], {
      cwd,
      env: { ...process.env, HOOX_LANG: "zh", ...env },
      timeout: 15_000,
    });
    return { exitCode: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return {
      exitCode: typeof failed.code === "number" ? failed.code : 1,
      stdout: failed.stdout ?? "",
      stderr: failed.stderr ?? "",
    };
  }
}

describe("examples/api-backend/main.mjs", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await cleanup();
    }
  });

  it("输出具体 Error 文案与 HooxError 关键字段，且不泄露密钥或签名 URL", async () => {
    const standalone = await prepareStandaloneExample();
    cleanups.push(standalone.cleanup);

    // 1. 普通业务校验 Error 输出具体 message
    const missingKey = await runExample(standalone.dir, {
      HOOX_API_KEY: "REPLACE_WITH_KEY",
      HOOX_API_ORIGIN: "http://127.0.0.1:1",
      HOOX_AGENT_ID: "agent_demo",
    });
    expect(missingKey.exitCode).toBe(1);
    expect(missingKey.stderr).toContain("请安全注入 HOOX_API_KEY");

    const english = await runExample(standalone.dir, {
      HOOX_LANG: "en",
      HOOX_API_KEY: "REPLACE_WITH_KEY",
    });
    expect(english.stderr).toContain("Provide HOOX_API_KEY from your secret store");
    expect(english.stderr).not.toMatch(/\p{Script=Han}/u);

    // 2. HooxError 输出 code / message / retryable 且遮蔽密钥与 URL
    const secretKey = "hoox_sk_test_secret_value_never_print";
    const server = createServer((_request, response) => {
      response.writeHead(503, { "content-type": "application/json; charset=utf-8" });
      response.end(
        JSON.stringify({
          version: "v1",
          requestId: "req_err_503",
          error: {
            code: "DEPENDENCY_UNAVAILABLE",
            message: `上游依赖暂不可用（不应泄露 ${secretKey} 和 https://signed.example.invalid/obj?X-Amz-Signature=secret）`,
            retryable: true,
          },
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("缺少测试端口");

    const hooxErrorResult = await runExample(standalone.dir, {
      HOOX_API_KEY: secretKey,
      HOOX_API_ORIGIN: `http://127.0.0.1:${address.port}`,
      HOOX_AGENT_ID: "agent_demo",
    });
    expect(hooxErrorResult.exitCode).toBe(1);
    expect(hooxErrorResult.stderr).toContain("DEPENDENCY_UNAVAILABLE");
    expect(hooxErrorResult.stderr).toContain("retryable: true");
    expect(hooxErrorResult.stderr).toContain("上游依赖暂不可用");
    expect(hooxErrorResult.stderr).not.toContain(secretKey);
    expect(hooxErrorResult.stderr).not.toContain("X-Amz-Signature=secret");
  });

  it("多段 message.delta 自动分段，并保留中文交付物文件名且不打印签名 URL", async () => {
    const standalone = await prepareStandaloneExample();
    cleanups.push(standalone.cleanup);

    const secretKey = "hoox_sk_happy_path_secret";
    const signedToken = "sig_secret_token_98765";
    const chineseArtifactName = "周报-华东区销售周报-20261123至1126.md";
    const artifactBody = "# 华东区周报\n\n总销量：100\n";

    let baseUrl = "";
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/v1/agents") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            version: "v1",
            requestId: "req_1",
            data: { items: [{ id: "agent_sales", displayName: "销售助手" }] },
          }),
        );
        return;
      }
      if (url.pathname === "/v1/threads" && request.method === "POST") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            version: "v1",
            requestId: "req_2",
            data: {
              id: "thread_1",
              tenantId: "tenant_1",
              agentDefinitionId: "agent_sales",
              title: "销量汇总",
              status: "active",
              createdAt: "2026-12-07T00:00:00.000Z",
              updatedAt: "2026-12-07T00:00:00.000Z",
            },
          }),
        );
        return;
      }
      if (url.pathname === "/v1/resources/uploads" && request.method === "POST") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            version: "v1",
            requestId: "req_3",
            data: {
              resourceId: "res_1",
              versionId: "ver_1",
              name: "sales.csv",
              path: "/resources/res_1/ver_1/sales.csv",
              mediaType: "text/csv",
              sizeBytes: 10,
            },
          }),
        );
        return;
      }
      if (url.pathname === "/v1/threads/thread_1/runs" && request.method === "POST") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            version: "v1",
            requestId: "req_4",
            data: {
              id: "run_1",
              threadId: "thread_1",
              tenantId: "tenant_1",
              status: "queued",
              createdAt: "2026-12-07T00:00:00.000Z",
              updatedAt: "2026-12-07T00:00:00.000Z",
            },
          }),
        );
        return;
      }
      if (url.pathname === "/v1/threads/thread_1/runs/run_1/events/stream") {
        response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
        const batch = {
          run: {
            id: "run_1",
            threadId: "thread_1",
            tenantId: "tenant_1",
            status: "succeeded",
            createdAt: "2026-12-07T00:00:00.000Z",
            updatedAt: "2026-12-07T00:00:00.000Z",
          },
          page: {
            attemptId: "att_1",
            hasMore: false,
            items: [
              {
                eventId: "att_1-0",
                sequence: 0,
                kind: "agent_event",
                type: "message.delta",
                payload: { type: "message.delta", delta: "正在读取销量数据。" },
                occurredAt: "2026-12-07T00:00:01.000Z",
              },
              {
                eventId: "att_1-1",
                sequence: 1,
                kind: "agent_event",
                type: "message.completed",
                payload: { type: "message.completed", stopReason: "toolUse" },
                occurredAt: "2026-12-07T00:00:02.000Z",
              },
              {
                eventId: "att_1-2",
                sequence: 2,
                kind: "agent_event",
                type: "message.delta",
                payload: { type: "message.delta", delta: "周报已生成并发布。" },
                occurredAt: "2026-12-07T00:00:03.000Z",
              },
            ],
          },
        };
        response.write(`id: att_1-2\nevent: run-events\ndata: ${JSON.stringify(batch)}\n\n`);
        response.write(`event: end\ndata: {"reason":"settled"}\n\n`);
        response.end();
        return;
      }
      if (url.pathname === "/v1/threads/thread_1/runs/run_1") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            version: "v1",
            requestId: "req_5",
            data: {
              id: "run_1",
              threadId: "thread_1",
              tenantId: "tenant_1",
              status: "succeeded",
              createdAt: "2026-12-07T00:00:00.000Z",
              updatedAt: "2026-12-07T00:00:03.000Z",
            },
          }),
        );
        return;
      }
      if (url.pathname === "/v1/threads/thread_1/runs/run_1/artifacts") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            version: "v1",
            requestId: "req_6",
            data: {
              items: [
                {
                  id: "art_1",
                  tenantId: "tenant_1",
                  threadId: "thread_1",
                  runId: "run_1",
                  resourceVersionId: "ver_2",
                  name: chineseArtifactName,
                  mediaType: "text/markdown; charset=utf-8",
                  sizeBytes: Buffer.byteLength(artifactBody),
                  status: "published",
                  createdAt: "2026-12-07T00:00:03.000Z",
                  updatedAt: "2026-12-07T00:00:03.000Z",
                },
              ],
            },
          }),
        );
        return;
      }
      if (url.pathname === "/v1/threads/thread_1/runs/run_1/artifacts/art_1/download") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            version: "v1",
            requestId: "req_7",
            data: {
              artifact: {
                id: "art_1",
                tenantId: "tenant_1",
                threadId: "thread_1",
                runId: "run_1",
                resourceVersionId: "ver_2",
                name: chineseArtifactName,
                mediaType: "text/markdown; charset=utf-8",
                sizeBytes: Buffer.byteLength(artifactBody),
                status: "published",
                createdAt: "2026-12-07T00:00:03.000Z",
                updatedAt: "2026-12-07T00:00:03.000Z",
              },
              url: `${baseUrl}/signed-object?X-Amz-Signature=${signedToken}`,
              expiresInSeconds: 300,
              disposition: "download",
            },
          }),
        );
        return;
      }
      if (url.pathname === "/signed-object") {
        response.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
        response.end(artifactBody);
        return;
      }
      response.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("缺少测试端口");
    baseUrl = `http://127.0.0.1:${address.port}`;

    const result = await runExample(standalone.dir, {
      HOOX_API_KEY: secretKey,
      HOOX_API_ORIGIN: baseUrl,
      HOOX_AGENT_ID: "agent_sales",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("正在读取销量数据。\n\n周报已生成并发布。");
    expect(result.stdout).not.toContain(secretKey);
    expect(result.stdout).not.toContain(signedToken);
    expect(result.stderr).toBe("");

    const savedMatch = /已保存：(.+)/u.exec(result.stdout);
    expect(savedMatch?.[1]).toBeDefined();
    const savedPath = savedMatch?.[1]?.trim() ?? "";
    cleanups.push(() =>
      rm(savedPath.slice(0, savedPath.lastIndexOf("/")), { recursive: true, force: true }),
    );
    expect(basename(savedPath)).toBe(`1-${chineseArtifactName}`);
    expect(await readFile(savedPath, "utf8")).toBe(artifactBody);
  });
});
