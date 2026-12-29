import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import { type AddressInfo, type Socket, createServer as tcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { type HttpToolSpec, httpToolModelSchema, normalizeExternalToolSchema } from "@hoox/domain";
import { type ExternalToolTransport, ExternalToolTransportError } from "@hoox/run-contracts";
import { verifyHttpToolSignature } from "@hoox/sdk/verify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { validateExternalToolArguments } from "./external-tools.js";
import {
  createHttpExternalToolTransport,
  deriveHttpToolSigningKey,
  signHttpToolRequest,
} from "./http-external-tool.js";

// 真实 TLS 夹具：证书在测试期间由 openssl 临时生成，仓库中不保存任何私钥。
let key = "";
let cert = "";
let fixtureDir = "";
beforeAll(() => {
  fixtureDir = mkdtempSync(join(tmpdir(), "hoox-http-tool-"));
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      join(fixtureDir, "key.pem"),
      "-out",
      join(fixtureDir, "cert.pem"),
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1",
    ],
    { stdio: "ignore" },
  );
  key = readFileSync(join(fixtureDir, "key.pem"), "utf8");
  cert = readFileSync(join(fixtureDir, "cert.pem"), "utf8");
});
afterAll(() => rmSync(fixtureDir, { recursive: true, force: true }));

type Handler = (req: IncomingMessage, res: ServerResponse, body: Buffer) => void;
interface Fixture {
  readonly server: Server;
  readonly port: number;
  readonly requests: Array<{
    readonly req: IncomingMessage;
    readonly body: Buffer;
    readonly servername: string | false | null | undefined;
  }>;
  connections: number;
}
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

async function startServer(
  handler: Handler,
  listen: { host: string; port?: number; ipv6Only?: boolean } = { host: "127.0.0.1" },
): Promise<Fixture> {
  const server = createServer({ key, cert });
  const fixture = { server, port: 0, requests: [], connections: 0 } as {
    -readonly [K in keyof Fixture]: Fixture[K];
  };
  server.on("secureConnection", () => {
    fixture.connections += 1;
  });
  server.on("request", (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      fixture.requests.push({ req, body, servername: (req.socket as TLSSocket).servername });
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port: 0, ...listen }, () => resolve());
  });
  servers.push(server);
  fixture.port = (server.address() as AddressInfo).port;
  return fixture;
}

const credential = "placeholder-credential";
const identityRootKey = Buffer.alloc(32, 7);
const schema = normalizeExternalToolSchema({
  type: "object",
  properties: { q: { type: "string" } },
  required: ["q"],
  additionalProperties: false,
});
const tool = {
  toolVersionId: "version-test",
  source: "http" as const,
  endpoint: "https://localhost/api",
  modelToolName: "http__lookup",
  description: "lookup",
  inputSchema: schema.schema,
  inputSchemaDigest: schema.digest,
  timeoutMs: 2000,
  maxResponseBytes: 128,
  sideEffect: "read_only" as const,
  idempotent: true,
  credentialRef: "placeholder-ref",
};
const callContext = {
  tenantId: "tenant-internal",
  endUserId: "user-internal",
  threadId: "thread-internal",
  runId: "run-internal",
};
type Invocation = Parameters<ExternalToolTransport["invoke"]>[0];

function invocation(
  port: number,
  overrides: Partial<Invocation> & { readonly hostname?: string; readonly address?: string } = {},
): Invocation {
  const { hostname = "localhost", address = "127.0.0.1", ...rest } = overrides;
  const url = new URL(`https://${hostname}:${port}/api?fixed=1`);
  return {
    tool,
    target: {
      url,
      hostname,
      servername: hostname,
      hostHeader: url.host,
      address,
      addresses: [address],
    },
    arguments: { q: "hello world" },
    callContext,
    credential,
    idempotencyKey: "call-key",
    method: "GET",
    timeoutMs: 2000,
    deadlineAt: Date.now() + 2000,
    maxResponseBytes: 128,
    redirect: "error",
    ...rest,
  };
}

const transport = () => createHttpExternalToolTransport({ identityRootKey, ca: cert });
const json =
  (status: number, value: unknown): Handler =>
  (_req, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  };
async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected failure");
}
const expectUnknown = (error: unknown) => {
  expect(error).not.toBeInstanceOf(ExternalToolTransportError);
  expect(error).toMatchObject({ message: "EXTERNAL_TOOL_RESULT_UNKNOWN" });
};

describe("HTTP Transport（真实 HTTPS）", () => {
  it("按域名完成证书与 SNI 校验，直拨已校验 IP，保留 Host 并发送 v1 签名", async () => {
    const fixture = await startServer(json(200, { ok: true }));
    const result = await transport().invoke(invocation(fixture.port));
    expect(new TextDecoder().decode(result.body)).toBe('{"ok":true}');
    const [received] = fixture.requests;
    if (!received) throw new Error("missing request");
    expect(received.servername).toBe("localhost");
    expect(received.req.headers.host).toBe(`localhost:${fixture.port}`);
    expect(received.req.url).toBe("/api?fixed=1&q=hello+world");
    const signature = String(received.req.headers["x-hoox-signature"]);
    expect(signature).toMatch(/^v1=[0-9a-f]{64}$/u);
    // 线上签名必须等于发送端共享签名函数的输出；接收方验签契约见 runtime-ts 外的 tests/sdk-signature-contract.test.ts。
    expect(
      signHttpToolRequest({
        key: deriveHttpToolSigningKey(credential, tool.toolVersionId),
        timestamp: String(received.req.headers["x-hoox-timestamp"]),
        method: "GET",
        path: received.req.url ?? "",
        body: received.body,
        idempotencyKey: String(received.req.headers["x-hoox-idempotency-key"]),
        identities: ["x-hoox-tenant", "x-hoox-end-user", "x-hoox-thread", "x-hoox-run"].map(
          (name) => String(received.req.headers[name]),
        ),
      }),
    ).toBe(signature.slice(3));
    // 真实 TLS 传输的原始请求行、头与正文字节，必须能被接收方 SDK 验签通过。
    expect(
      verifyHttpToolSignature({
        key: deriveHttpToolSigningKey(credential, tool.toolVersionId),
        method: "GET",
        path: received.req.url ?? "",
        body: received.body,
        headers: received.req.headers,
      }),
    ).toBe(true);
    expect(result.authMaterial).toEqual([
      signature.slice(3),
      received.req.headers["x-hoox-timestamp"],
    ]);
    const headerText = JSON.stringify(received.req.headers);
    for (const id of Object.values(callContext)) expect(headerText).not.toContain(id);
    // 接收端持有验签密钥也无法用已知内部 ID 复算不透明标识。
    const guessed = createHmac("sha256", deriveHttpToolSigningKey(credential, tool.toolVersionId))
      .update("hoox-context-v1\ntenant\ntenant-internal")
      .digest("hex");
    expect(received.req.headers["x-hoox-tenant"]).toMatch(/^[0-9a-f]{64}$/u);
    expect(received.req.headers["x-hoox-tenant"]).not.toBe(guessed);
  });

  it.each(["GET", "POST", "PUT", "PATCH"] as const)(
    "新版 %s 逐段编码变量，按位置绑定并对实际请求验签",
    async (method) => {
      const fixture = await startServer(json(200, { ok: true }));
      const endpoint = "https://localhost:" + fixture.port;
      const spec: HttpToolSpec = {
        format: 1,
        method,
        description: tool.description,
        pathTemplate: "/v1/{id}/items",
        parameters: [
          { source: "model", location: "path", type: "string", name: "id", required: true },
          { source: "fixed", location: "query", type: "string", name: "scope", value: "a+b" },
          {
            source: "model",
            location: method === "GET" ? "query" : "body",
            type: "boolean",
            name: "active",
            required: true,
          },
        ],
        auth: { kind: "hmac_v1" },
        resultPaths: [],
      };
      const normalized = normalizeExternalToolSchema(httpToolModelSchema(endpoint, spec));
      const input = invocation(fixture.port, {
        method,
        arguments: { id: "中 文", active: false },
        tool: {
          ...tool,
          endpoint,
          httpMethod: method,
          httpSpec: spec,
          resultPolicy: "content",
          inputSchema: normalized.schema,
          inputSchemaDigest: normalized.digest,
          sideEffect: method === "GET" ? "read_only" : "write",
        },
      });
      await expect(
        createHttpExternalToolTransport({ ca: cert }).invoke(input),
      ).rejects.toMatchObject({ disposition: "not_sent" });
      await expect(
        transport().invoke({ ...input, arguments: { id: "..", active: false } }),
      ).rejects.toMatchObject({ disposition: "not_sent" });
      const captureEvidence = vi.fn();
      const response = await transport().invoke({ ...input, captureEvidence });
      expect(fixture.requests).toHaveLength(1);
      const received = fixture.requests[0];
      if (!received) throw new Error("缺少请求");
      expect(received.req.method).toBe(method);
      expect(received.req.url).toBe(
        "/v1/%E4%B8%AD%20%E6%96%87/items?" +
          (method === "GET" ? "active=false&" : "") +
          "scope=a%2Bb",
      );
      expect(received.body.toString()).toBe(method === "GET" ? "" : '{"active":false}');
      expect(captureEvidence).toHaveBeenCalledWith({
        tool: tool.modelToolName,
        idempotencyKey: received.req.headers["x-hoox-idempotency-key"],
        request: { method, path: received.req.url, body: received.body.toString() },
        response: { status: 200, body: '{"ok":true}' },
      });
      expect(received.req.headers["idempotency-key"]).toBeUndefined();
      expect(
        verifyHttpToolSignature({
          key: deriveHttpToolSigningKey(credential, tool.toolVersionId),
          method,
          path: received.req.url ?? "",
          body: received.body,
          headers: received.req.headers,
        }),
      ).toBe(true);
      expect(
        response.authMaterial?.includes(String(received.req.headers["x-hoox-signature"])),
      ).toBe(true);
    },
  );

  it("嵌套正文与对象数组通过运行时校验后按原结构发送，缺必填字段不发请求", async () => {
    const fixture = await startServer(json(200, { ok: true }));
    const endpoint = `https://localhost:${fixture.port}`;
    const spec: HttpToolSpec = {
      format: 1,
      method: "POST",
      description: tool.description,
      pathTemplate: "/estimate",
      parameters: [
        {
          name: "data",
          type: "object",
          source: "model",
          location: "body",
          required: true,
          fields: [
            { name: "amount", required: true, shape: { type: "integer" } },
            { name: "term", required: true, shape: { type: "integer" } },
            {
              name: "applicants",
              required: true,
              shape: {
                type: "array",
                items: {
                  type: "object",
                  fields: [{ name: "country", required: true, shape: { type: "string" } }],
                },
              },
            },
          ],
        },
      ],
      auth: { kind: "hmac_v1" },
      resultPaths: [],
    };
    const normalized = normalizeExternalToolSchema(httpToolModelSchema(endpoint, spec));
    const input = invocation(fixture.port, {
      method: spec.method,
      arguments: {
        data: { amount: 100000, term: 12, applicants: [{ country: "CN" }, { country: "CA" }] },
      },
      tool: {
        ...tool,
        endpoint,
        httpSpec: spec,
        httpMethod: spec.method,
        resultPolicy: "content",
        inputSchema: normalized.schema,
        inputSchemaDigest: normalized.digest,
      },
    });
    const invalid = { data: { amount: 100000, term: 12, applicants: [{ country: "CN" }, {}] } };
    expect(validateExternalToolArguments(input.tool, invalid)).toBe(false);
    await expect(transport().invoke({ ...input, arguments: invalid })).rejects.toMatchObject({
      disposition: "not_sent",
    });
    expect(fixture.requests).toHaveLength(0);
    expect(validateExternalToolArguments(input.tool, input.arguments)).toBe(true);
    await transport().invoke(input);
    expect(fixture.requests).toHaveLength(1);
    expect(fixture.requests[0]?.body.toString()).toBe(
      '{"data":{"amount":100000,"term":12,"applicants":[{"country":"CN"},{"country":"CA"}]}}',
    );
  });

  it.each([{ kind: "bearer" }, { kind: "header", name: "X-API-Key" }] as const)(
    "鉴权 $kind 不要求身份根，也不携带身份头",
    async (auth) => {
      const fixture = await startServer(json(200, { ok: true }));
      const endpoint = "https://localhost:" + fixture.port;
      const spec: HttpToolSpec = {
        format: 1,
        method: "POST",
        description: tool.description,
        pathTemplate: "/items",
        parameters: [
          { source: "model", location: "body", type: "string", name: "q", required: true },
        ],
        auth,
        resultPaths: [],
      };
      const baseInvocation = invocation(fixture.port, {
        method: "POST",
        tool: { ...tool, endpoint, httpSpec: spec, httpMethod: "POST", resultPolicy: "content" },
      });
      await createHttpExternalToolTransport({ ca: cert }).invoke(baseInvocation);
      expect(fixture.requests[0]?.req.headers["idempotency-key"]).toBeUndefined();
      const captureEvidence = vi.fn();
      const response = await createHttpExternalToolTransport({ ca: cert }).invoke({
        ...baseInvocation,
        captureEvidence,
      });
      const headers = fixture.requests[1]?.req.headers ?? {};
      const value = auth.kind === "bearer" ? "Bearer " + credential : credential;
      expect(headers[auth.kind === "bearer" ? "authorization" : "x-api-key"] === value).toBe(true);
      expect(response.authMaterial?.includes(value)).toBe(true);
      expect(Object.keys(headers).some((name) => name.startsWith("x-hoox-"))).toBe(false);
      expect(headers["idempotency-key"]).toBe("call-key");
      expect(captureEvidence).toHaveBeenCalledWith({
        tool: tool.modelToolName,
        idempotencyKey: headers["idempotency-key"],
        request: { method: "POST", path: "/items", body: '{"q":"hello world"}' },
        response: { status: 200, body: '{"ok":true}' },
      });
    },
  );

  it("免鉴权只带传输头，4xx 原文在既定响应上限内读取", async () => {
    const fixture = await startServer(json(422, { reason: "最多16天" }));
    const spec: HttpToolSpec = {
      format: 1,
      method: "GET",
      description: tool.description,
      pathTemplate: "/weather",
      parameters: [
        { source: "model", location: "query", type: "string", name: "q", required: true },
      ],
      auth: { kind: "none" },
      resultPaths: [],
    };
    const input = invocation(fixture.port, {
      tool: {
        ...tool,
        endpoint: "https://localhost:" + fixture.port,
        httpSpec: spec,
        httpMethod: "GET",
        resultPolicy: "content",
        credentialRef: null,
      },
    });
    delete (input as { credential?: string }).credential;
    const result = await createHttpExternalToolTransport({ ca: cert }).invoke(input);
    expect(result.rejectedStatus).toBe(422);
    expect(JSON.parse(Buffer.from(result.body).toString())).toEqual({ reason: "最多16天" });
    expect(Object.keys(fixture.requests[0]?.req.headers ?? {}).sort()).toEqual([
      "connection",
      "content-length",
      "content-type",
      "host",
    ]);
    await expect(transport().invoke({ ...input, credential })).rejects.toMatchObject({
      disposition: "not_sent",
    });
    const captureEvidence = vi.fn();
    await transport().invoke({ ...input, captureEvidence });
    expect(fixture.requests[1]?.req.headers["idempotency-key"]).toBe("call-key");
    expect(captureEvidence).toHaveBeenCalledWith(
      expect.objectContaining({
        response: { status: 422, body: '{"reason":"最多16天"}' },
      }),
    );
    expect(fixture.requests).toHaveLength(2);
  });
  it("TLS 握手没有完成时区分时限和连接失败", async () => {
    const sockets = new Set<Socket>();
    const tcp = tcpServer((socket) => {
      sockets.add(socket);
    });
    await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
    const port = (tcp.address() as AddressInfo).port;
    try {
      await expect(
        transport().invoke(invocation(port, { deadlineAt: Date.now() + 200 })),
      ).rejects.toMatchObject({ disposition: "not_sent", safeCode: "EXTERNAL_TOOL_TIMEOUT" });
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => tcp.close(() => resolve()));
    }
    await expect(transport().invoke(invocation(port))).rejects.toMatchObject({
      disposition: "not_sent",
      safeCode: "EXTERNAL_TOOL_UNAVAILABLE",
    });
  });
  it("3xx 重定向直接拒绝且不跟随，凭据不转发到跳转目标", async () => {
    const redirected = await startServer(json(200, { leaked: true }));
    const fixture = await startServer((_req, res) => {
      res.writeHead(302, { location: `https://localhost:${redirected.port}/secret` });
      res.end();
    });
    const endpoint = "https://localhost:" + fixture.port;
    const spec: HttpToolSpec = {
      format: 1,
      method: "GET",
      description: tool.description,
      pathTemplate: "/items",
      parameters: [
        { source: "model", location: "query", type: "string", name: "q", required: true },
      ],
      auth: { kind: "bearer" },
      resultPaths: [],
    };
    const error = await failureOf(
      createHttpExternalToolTransport({ ca: cert }).invoke(
        invocation(fixture.port, {
          method: "GET",
          tool: { ...tool, endpoint, httpSpec: spec, httpMethod: "GET", resultPolicy: "content" },
        }),
      ),
    );
    expect(error).toMatchObject({ disposition: "responded_failure" });
    expect(fixture.requests).toHaveLength(1);
    expect(redirected.requests).toHaveLength(0);
  });

  it("固定请求头允许值内空格并拒绝含控制字符或首尾空白的凭据", async () => {
    const fixture = await startServer(json(200, { ok: true }));
    const endpoint = "https://localhost:" + fixture.port;
    const spec: HttpToolSpec = {
      format: 1,
      method: "POST",
      description: tool.description,
      pathTemplate: "/items",
      parameters: [
        { source: "model", location: "body", type: "string", name: "q", required: true },
      ],
      auth: { kind: "header", name: "X-API-Key" },
      resultPaths: [],
    };
    const headerValue = "ApiKey placeholder-credential";
    const response = await createHttpExternalToolTransport({ ca: cert }).invoke(
      invocation(fixture.port, {
        method: "POST",
        credential: headerValue,
        tool: { ...tool, endpoint, httpSpec: spec, httpMethod: "POST", resultPolicy: "content" },
      }),
    );
    expect(fixture.requests[0]?.req.headers["x-api-key"] === headerValue).toBe(true);
    expect(response.authMaterial?.includes(headerValue)).toBe(true);
    for (const bad of ["bad\r\nheader", " leading", "trailing "]) {
      expect(
        await failureOf(
          createHttpExternalToolTransport({ ca: cert }).invoke(
            invocation(fixture.port, {
              method: "POST",
              credential: bad,
              tool: {
                ...tool,
                endpoint,
                httpSpec: spec,
                httpMethod: "POST",
                resultPolicy: "content",
              },
            }),
          ),
        ),
      ).toMatchObject({ disposition: "not_sent" });
    }
    expect(fixture.requests).toHaveLength(1);
  });

  it("证书不匹配原域名时在写出前失败", async () => {
    const fixture = await startServer(json(200, { ok: true }));
    const error = await failureOf(
      transport().invoke(invocation(fixture.port, { hostname: "wrong.example" })),
    );
    expect(error).toMatchObject({ disposition: "not_sent" });
    expect(fixture.requests).toHaveLength(0);
  });

  it("不复用连接：每次调用新建连接并拨号到本次校验的地址", async () => {
    const first = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain", connection: "keep-alive" });
      res.end("A");
    });
    const call = transport();
    await call.invoke(invocation(first.port));
    await call.invoke(invocation(first.port));
    expect(first.connections).toBe(2);
    let second: Fixture | undefined;
    try {
      second = await startServer(
        (_req, res) => {
          res.writeHead(200, { "content-type": "text/plain" });
          res.end("B");
        },
        { host: "::1", port: first.port, ipv6Only: true },
      );
    } catch {
      return; // 环境无 IPv6 回环或端口不可用时只验证连接数。
    }
    const result = await call.invoke(invocation(first.port, { address: "::1" }));
    expect(new TextDecoder().decode(result.body)).toBe("B");
    expect(second.requests[0]?.req.headers.host).toBe(`localhost:${first.port}`);
  });

  it("缺少方法绑定、GET 非只读、覆盖固定查询键或已过截止时间时在发包前拒绝", async () => {
    const fixture = await startServer(json(200, { ok: true }));
    const { method: _method, ...withoutMethod } = invocation(fixture.port);
    for (const input of [
      withoutMethod,
      { ...invocation(fixture.port), tool: { ...tool, sideEffect: "write" as const } },
      { ...invocation(fixture.port), arguments: { fixed: "2" } },
      invocation(fixture.port, { deadlineAt: Date.now() - 1 }),
    ])
      expect(await failureOf(transport().invoke(input))).toMatchObject({
        disposition: "not_sent",
      });
    expect(fixture.connections).toBe(0);
  });

  it("204 等合法空成功响应结算为成功", async () => {
    const fixture = await startServer((_req, res) => {
      res.writeHead(204);
      res.end();
    });
    const result = await transport().invoke(invocation(fixture.port, { method: "POST" }));
    expect(result.body.byteLength).toBe(0);
    expect(fixture.requests[0]?.body.toString()).toBe('{"q":"hello world"}');
  });

  it("完整 5xx 可取证，无法解释的 2xx 与未收全的 5xx 按 UNKNOWN 结算", async () => {
    const binary = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end("raw");
    });
    expectUnknown(await failureOf(transport().invoke(invocation(binary.port))));
    const failing = await startServer(json(503, { error: "busy" }));
    const captureEvidence = vi.fn();
    await expect(
      transport().invoke(invocation(failing.port, { captureEvidence })),
    ).rejects.toMatchObject({
      disposition: "responded_failure",
      safeCode: "EXTERNAL_TOOL_SERVER_ERROR",
      httpStatus: 503,
    });
    expect(captureEvidence).toHaveBeenLastCalledWith(
      expect.objectContaining({
        response: { status: 503, body: '{"error":"busy"}' },
      }),
    );
    const large = await startServer((_req, res) => {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("x".repeat(500));
    });
    expectUnknown(
      await failureOf(
        transport().invoke(
          invocation(large.port, {
            captureEvidence,
            tool: { ...tool, resultPolicy: "content" },
          }),
        ),
      ),
    );
    expect(captureEvidence).toHaveBeenLastCalledWith("incomplete");
  });

  it("2xx 正文中途断开时立即以 UNKNOWN 结算一次", async () => {
    const lengthBased = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json", "content-length": "100" });
      res.write('{"partial":');
      setTimeout(() => res.socket?.destroy(), 20);
    });
    const started = Date.now();
    expectUnknown(
      await failureOf(
        transport().invoke(invocation(lengthBased.port, { deadlineAt: Date.now() + 5000 })),
      ),
    );
    expect(Date.now() - started).toBeLessThan(2000);
    const chunked = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"partial":');
      setTimeout(() => res.socket?.end(), 20);
    });
    expectUnknown(
      await failureOf(
        transport().invoke(invocation(chunked.port, { deadlineAt: Date.now() + 5000 })),
      ),
    );
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it("4xx 不排空正文，立即结算并关闭连接", async () => {
    let closed = false;
    const fixture = await startServer((_req, res) => {
      res.writeHead(400, { "content-type": "text/plain" });
      const timer = setInterval(() => res.write("x".repeat(64)), 10);
      res.on("close", () => {
        clearInterval(timer);
        closed = true;
      });
    });
    const error = await failureOf(
      transport().invoke(invocation(fixture.port, { deadlineAt: Date.now() + 5000 })),
    );
    expect(error).toMatchObject({ disposition: "responded_failure" });
    await expect.poll(() => closed).toBe(true);
  });

  it("写出后超时、慢速正文与取消均按 UNKNOWN 结算", async () => {
    const silent = await startServer(() => {});
    const captureEvidence = vi.fn();
    expectUnknown(
      await failureOf(
        transport().invoke(
          invocation(silent.port, { deadlineAt: Date.now() + 300, captureEvidence }),
        ),
      ),
    );
    expect(captureEvidence).toHaveBeenCalledWith(expect.objectContaining({ response: null }));
    const slow = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      const timer = setInterval(() => res.write("x"), 20);
      res.on("close", () => clearInterval(timer));
    });
    expectUnknown(
      await failureOf(transport().invoke(invocation(slow.port, { deadlineAt: Date.now() + 300 }))),
    );
    const controller = new AbortController();
    const pending = transport().invoke(invocation(silent.port, { signal: controller.signal }));
    await expect.poll(() => silent.requests.length).toBeGreaterThan(1);
    controller.abort();
    expectUnknown(await failureOf(pending));
  });
});
