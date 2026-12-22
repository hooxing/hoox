import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { type CliDependencies, runCli } from "../src/cli.js";

const origin = "https://admin.example.invalid";
const code = "ABCDEFGH";
const expiresAt = new Date(Date.now() + 60_000).toISOString();
const response = (data: object) => Response.json({ version: "v1", requestId: "req_example", data });

function fixture(overrides: CliDependencies) {
  const stdout = vi.fn<(text: string) => void>();
  const stderr = vi.fn<(text: string) => void>();
  const storeCredential = vi.fn(async (_origin: string, _token: string) => undefined);
  const openLoginPage = vi.fn<(url: URL) => void>();
  const dependencies = {
    env: { HOOX_URL: origin },
    stdout,
    stderr,
    storeCredential,
    openLoginPage,
    sleep: async () => undefined,
    ...overrides,
  };
  return { dependencies, stdout, stderr, storeCredential, openLoginPage };
}

describe("hoox login", () => {
  it("打印授权链接，等待审批，并使用本地生成的凭据领取", async () => {
    let proofHash: string | undefined;
    let token: string | undefined;
    let polls = 0;
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const body = JSON.parse(String(init?.body));
      if (input.toString().endsWith("/start")) {
        expect(Object.keys(body)).toEqual(["name", "proofHash"]);
        proofHash = body.proofHash;
        return response({ code, expiresAt, intervalSeconds: 2 });
      }
      expect(input.toString().endsWith("/redeem")).toBe(true);
      token = body.token;
      expect(createHash("sha256").update(body.token, "utf8").digest("hex")).toBe(proofHash);
      return response(++polls === 1 ? { status: "pending" } : { status: "authorized", expiresAt });
    });
    const f = fixture({ fetcher });
    expect(await runCli(["login", "--json"], f.dependencies)).toBe(0);
    expect(polls).toBe(2);
    expect(f.storeCredential).toHaveBeenCalledWith(origin, token);
    expect(f.openLoginPage.mock.calls[0]?.[0].href).toBe(
      `${origin}/admin/access-tokens?cli-code=${code}`,
    );
    expect(f.stderr.mock.calls[0]?.[0]).toContain(code);
    expect(f.stdout.mock.calls).toEqual([[`${JSON.stringify({ ok: true, expiresAt })}\n`]]);
  });

  it("从标准输入读取手动凭据并在验证后保存，输出无凭据", async () => {
    const token = `hoox_at_${"A".repeat(43)}`;
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      expect(input.toString().endsWith("/agent-access")).toBe(true);
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${token}`);
      return response({ canRead: true });
    });
    const f = fixture({
      fetcher,
      stdin: (async function* () {
        yield Buffer.from(`${token}\n`);
      })(),
    });
    expect(await runCli(["login", "--token-stdin"], f.dependencies)).toBe(0);
    expect(f.storeCredential).toHaveBeenCalledWith(origin, token);
    expect(f.stdout.mock.calls.flat().join()).not.toContain(token);
    expect(f.openLoginPage).not.toHaveBeenCalled();
  });
});
