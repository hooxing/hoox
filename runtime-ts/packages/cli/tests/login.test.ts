import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { type CliDependencies, runCli } from "../src/cli.js";

const origin = "https://admin.example.invalid";
const otherOrigin = "https://control.example.invalid:8443";
const code = "ABCDEFGH";
const expiresAt = new Date(Date.now() + 60_000).toISOString();
const response = (data: object) => Response.json({ version: "v1", requestId: "req_example", data });

function fixture(overrides: CliDependencies) {
  const stdout = vi.fn<(text: string) => void>();
  const stderr = vi.fn<(text: string) => void>();
  const storeCredential = vi.fn(async (_origin: string, _token: string) => undefined);
  const storeOrigin = vi.fn(async (_origin: string) => undefined);
  const openLoginPage = vi.fn<(url: URL) => void>();
  const dependencies = {
    env: { HOOX_LANG: "zh", HOOX_URL: origin },
    stdout,
    stderr,
    storeCredential,
    storeOrigin,
    loadOrigin: async () => undefined,
    openLoginPage,
    sleep: async () => undefined,
    ...overrides,
  };
  return { dependencies, stdout, stderr, storeCredential, storeOrigin, openLoginPage };
}

describe("hoox login", () => {
  it("打印授权链接，等待审批，并使用本地生成的凭据领取", async () => {
    const authorizationUrl = `https://web.example.invalid:9443/access-tokens?cli-code=${code}`;
    let proofHash: string | undefined;
    let token: string | undefined;
    let polls = 0;
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      expect(new URL(input.toString()).origin).toBe(otherOrigin);
      const body = JSON.parse(String(init?.body));
      if (input.toString().endsWith("/start")) {
        expect(Object.keys(body)).toEqual(["name", "proofHash"]);
        proofHash = body.proofHash;
        return response({ code, expiresAt, intervalSeconds: 2, authorizationUrl });
      }
      expect(input.toString().endsWith("/redeem")).toBe(true);
      token = body.token;
      expect(createHash("sha256").update(body.token, "utf8").digest("hex")).toBe(proofHash);
      return response(
        ++polls === 1
          ? { status: "pending" }
          : { status: "authorized", expiresAt, autoRenew: true },
      );
    });
    const f = fixture({ fetcher });
    expect(await runCli(["login", otherOrigin, "--json"], f.dependencies)).toBe(0);
    expect(polls).toBe(2);
    expect(f.storeCredential).toHaveBeenCalledWith(otherOrigin, token);
    expect(f.storeOrigin).toHaveBeenCalledWith(otherOrigin);
    expect(f.openLoginPage.mock.calls[0]?.[0].href).toBe(authorizationUrl);
    expect(f.stderr.mock.calls[0]?.[0]).toContain(code);
    expect(f.stdout.mock.calls).toEqual([
      [`${JSON.stringify({ ok: true, origin: otherOrigin, expiresAt, autoRenew: true })}\n`],
    ]);
  });

  it.each([undefined, `/admin/access-tokens?cli-code=${code}`])(
    "兼容原同源部署的登录链接：%s",
    async (authorizationUrl) => {
      const f = fixture({
        fetcher: async (input) =>
          response(
            input.toString().endsWith("/start")
              ? { code, expiresAt, intervalSeconds: 2, authorizationUrl }
              : { status: "authorized", expiresAt },
          ),
      });
      expect(await runCli(["login"], f.dependencies)).toBe(0);
      expect(f.openLoginPage.mock.calls[0]?.[0].href).toBe(
        `${origin}/admin/access-tokens?cli-code=${code}`,
      );
    },
  );

  it.each([
    "file:///admin/access-tokens",
    `//web.example.invalid/admin/access-tokens?cli-code=${code}`,
    `https://user:placeholder@web.example.invalid/access-tokens?cli-code=${code}`,
    "https://web.example.invalid/access-tokens?cli-code=ZZZZZZZZ",
  ])("拒绝无效授权链接，保留已选后台", async (authorizationUrl) => {
    const f = fixture({
      fetcher: async () => response({ code, expiresAt, intervalSeconds: 2, authorizationUrl }),
    });
    expect(await runCli(["login"], f.dependencies)).toBe(4);
    expect(f.openLoginPage).not.toHaveBeenCalled();
    expect(f.storeOrigin).not.toHaveBeenCalled();
    expect(f.stderr.mock.calls.flat().join()).not.toContain(authorizationUrl);
  });

  it("从标准输入读取手动凭据并在验证后保存，输出无凭据", async () => {
    const token = `hoox_at_${"A".repeat(43)}`;
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      expect(input.toString().endsWith("/agent-access")).toBe(true);
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${token}`);
      return response({ canRead: true, expiresAt, autoRenew: true });
    });
    const f = fixture({
      fetcher,
      stdin: (async function* () {
        yield Buffer.from(`${token}\n`);
      })(),
    });
    expect(await runCli(["login", "--token-stdin"], f.dependencies)).toBe(0);
    expect(f.storeCredential).toHaveBeenCalledWith(origin, token);
    expect(f.storeOrigin).toHaveBeenCalledWith(origin);
    expect(f.stdout.mock.calls.flat().join()).not.toContain(token);
    expect(f.stdout.mock.calls.flat().join()).toContain(expiresAt);
    expect(f.stdout.mock.calls.flat().join()).toContain("自动续期");
    expect(f.openLoginPage).not.toHaveBeenCalled();
  });

  it("未设置 HOOX_URL 时使用已登录后台，环境变量可仅覆盖当前调用", async () => {
    const token = `hoox_at_${"B".repeat(43)}`;
    const loadCredential = vi.fn(async (_address: string) => token);
    const fetcher = vi.fn<typeof fetch>(async () => response({ canRead: true }));
    const f = fixture({
      env: { HOOX_LANG: "zh" },
      loadOrigin: async () => origin,
      loadCredential,
      fetcher,
    });
    expect(await runCli(["auth", "status"], f.dependencies)).toBe(0);
    expect(new URL(String(fetcher.mock.calls[0]?.[0])).origin).toBe(origin);
    expect(
      await runCli(["auth", "status"], {
        ...f.dependencies,
        env: { HOOX_LANG: "zh", HOOX_URL: otherOrigin },
      }),
    ).toBe(0);
    expect(new URL(String(fetcher.mock.calls[1]?.[0])).origin).toBe(otherOrigin);
    expect(loadCredential.mock.calls).toEqual([[origin], [otherOrigin]]);
    expect(f.storeOrigin).not.toHaveBeenCalled();
  });

  it("查询当前到期时间，过期时指引重新登录", async () => {
    const token = `hoox_at_${"C".repeat(43)}`;
    const f = fixture({
      env: { HOOX_LANG: "zh", HOOX_URL: origin, HOOX_TOKEN: token },
      fetcher: async () => response({ canRead: true, expiresAt, autoRenew: false }),
    });
    expect(await runCli(["auth", "status", "--json"], f.dependencies)).toBe(0);
    expect(JSON.parse(f.stdout.mock.calls[0]?.[0] ?? "{}")).toMatchObject({
      data: { expiresAt, autoRenew: false },
    });
    expect(
      await runCli(["auth", "status"], {
        ...f.dependencies,
        fetcher: async () => new Response(null, { status: 401 }),
      }),
    ).toBe(3);
    expect(f.stderr.mock.calls.flat().join()).toContain("请重新运行 hoox login");
    expect(f.stderr.mock.calls.flat().join()).not.toContain(token);
  });

  it("切换到已登录部署，拒绝切换到没有保存凭据的部署", async () => {
    const f = fixture({
      loadCredential: async (address) => (address === otherOrigin ? "stored-token" : undefined),
    });
    expect(await runCli(["use", otherOrigin], f.dependencies)).toBe(0);
    expect(await runCli(["use", origin], f.dependencies)).toBe(3);
    expect(f.storeOrigin.mock.calls).toEqual([[otherOrigin]]);
  });
});
