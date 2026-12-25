import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCliCredential, storeCliCredential } from "@hoox/tool-router/cli-files";
import { describe, expect, it, vi } from "vitest";
import { type CliDependencies, runCli } from "../src/cli.js";

const origin = "https://admin.example.invalid";
const otherOrigin = "https://control.example.invalid:8443";
const saved = `hoox_at_${"a".repeat(43)}`;
const otherSaved = `hoox_at_${"b".repeat(43)}`;
const external = `hoox_at_${"e".repeat(43)}`;
const revokeUrl = `${origin}/v1/admin/control/cli-login/revoke`;
const revoked = (status: "revoked" | "inactive" = "revoked") =>
  Response.json({ version: "v1", requestId: "req_example", data: { status } });

function fixture(overrides: CliDependencies = {}) {
  const store = new Map([
    [origin, saved],
    [otherOrigin, otherSaved],
  ]);
  const output: string[] = [];
  const requests: { url: string; method: string; authorization: string | null; body: unknown }[] =
    [];
  let respond: () => Response | Promise<Response> = () => revoked();
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    requests.push({
      url: input.toString(),
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("authorization"),
      body: init?.body,
    });
    return respond();
  });
  const dependencies: CliDependencies = {
    env: { HOOX_LANG: "zh" },
    stdout: (text) => {
      output.push(text);
    },
    stderr: (text) => {
      output.push(text);
    },
    fetcher,
    sleep: async () => undefined,
    loadOrigin: async () => origin,
    loadCredential: async (value) => store.get(value),
    removeCredential: async (value) => {
      store.delete(value);
    },
    ...overrides,
  };
  const run = async (...args: string[]) => {
    output.length = 0;
    const code = await runCli(["logout", ...args], dependencies);
    const text = output.join("");
    for (const secret of [saved, otherSaved, external]) expect(text).not.toContain(secret);
    return { code, text };
  };
  return {
    store,
    requests,
    run,
    respondWith: (next: typeof respond) => {
      respond = next;
    },
  };
}

describe("hoox logout", () => {
  it("撤销当前地址的凭据后删除本机副本，不动其他地址", async () => {
    const f = fixture();
    const result = await f.run("--json");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.text)).toEqual({ ok: true, origin, status: "revoked" });
    expect(f.requests).toEqual([
      { url: revokeUrl, method: "POST", authorization: `Bearer ${saved}`, body: undefined },
    ]);
    expect([...f.store.keys()]).toEqual([otherOrigin]);
  });

  it("显式地址和 HOOX_URL 的选择顺序与 login 一致", async () => {
    const explicit = fixture();
    expect((await explicit.run(otherOrigin)).code).toBe(0);
    expect(explicit.requests[0]?.authorization).toBe(`Bearer ${otherSaved}`);
    expect([...explicit.store.keys()]).toEqual([origin]);

    const fromEnv = fixture({ env: { HOOX_LANG: "zh", HOOX_URL: otherOrigin } });
    expect((await fromEnv.run()).code).toBe(0);
    expect([...fromEnv.store.keys()]).toEqual([origin]);
  });

  it("服务端说凭据本来就失效也算完全退出", async () => {
    const f = fixture();
    f.respondWith(() => revoked("inactive"));
    const result = await f.run("--json");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.text).status).toBe("inactive");
    expect(f.store.has(origin)).toBe(false);
  });

  it("重复退出是成功的空操作", async () => {
    const f = fixture();
    expect((await f.run()).code).toBe(0);
    const again = await f.run("--json");
    expect(again.code).toBe(0);
    expect(JSON.parse(again.text).status).toBe("not_logged_in");
    expect(f.requests).toHaveLength(1);
  });

  it.each([
    [
      "网络不通",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
    ["入口返回非信封 401", () => new Response("Unauthorized", { status: 401 })],
    ["旧服务端没有该接口", () => new Response("", { status: 404 })],
    ["服务端错误", () => new Response("", { status: 500 })],
    ["回了网页", () => new Response("<html></html>", { status: 200 })],
    [
      "响应缺少结果",
      () => Response.json({ version: "v1", requestId: "req_example", data: { status: "ok" } }),
    ],
  ])("%s：仍删本机凭据，提示去后台撤销并返回非 0", async (_name, respond) => {
    const f = fixture();
    f.respondWith(respond);
    const result = await f.run();
    expect(result.code).toBe(4);
    expect(result.text).toContain("REVOKE_UNCONFIRMED");
    expect(result.text).toContain("后台访问令牌");
    // 网络或入口问题不引导用户提交平台缺陷。
    expect(result.text).not.toContain("guide issues");
    expect([...f.store.keys()]).toEqual([otherOrigin]);
  });

  it("部署重启的 503 按退避重试", async () => {
    const f = fixture();
    const responses = [new Response("", { status: 503 }), revoked("inactive")];
    f.respondWith(() => responses.shift() as Response);
    expect((await f.run()).code).toBe(0);
    expect(f.requests).toHaveLength(2);
  });

  it("本机内容不是 login 凭据时不发送，删除后提示核对后台", async () => {
    const f = fixture();
    f.store.set(origin, "not-a-token");
    const result = await f.run();
    expect(result.code).toBe(4);
    expect(f.requests).toEqual([]);
    expect(f.store.has(origin)).toBe(false);
  });

  it("HOOX_TOKEN 不发送撤销，只退出 login 保存的凭据并提示", async () => {
    const f = fixture({ env: { HOOX_LANG: "zh", HOOX_TOKEN: external } });
    const result = await f.run();
    expect(result.code).toBe(0);
    expect(result.text).toContain("HOOX_TOKEN");
    expect(f.requests.map((request) => request.authorization)).toEqual([`Bearer ${saved}`]);

    const again = await f.run("--json");
    expect(again.code).toBe(0);
    expect(JSON.parse(again.text)).toMatchObject({ status: "not_logged_in" });
    expect(JSON.parse(again.text).notice).toContain("HOOX_TOKEN");
    expect(f.requests).toHaveLength(1);
  });

  it("--token-file 的文件不读取、不撤销，并提示", async () => {
    const readFile = vi.fn(async () => external);
    const f = fixture({ readFile });
    const result = await f.run("--token-file", "ci-token");
    expect(result.code).toBe(0);
    expect(result.text).toContain("--token-file");
    expect(readFile).not.toHaveBeenCalled();
    expect(f.requests.map((request) => request.authorization)).toEqual([`Bearer ${saved}`]);
  });

  it("本机删除失败时如实报错", async () => {
    const f = fixture({
      removeCredential: async () => {
        throw new Error("EACCES");
      },
    });
    const result = await f.run();
    expect(result.code).toBe(5);
    expect(result.text).toContain("CREDENTIAL_DELETE_FAILED");
  });

  it("英文提示与帮助可用", async () => {
    const f = fixture({ env: { HOOX_LANG: "en" } });
    f.respondWith(() => new Response("", { status: 404 }));
    expect((await f.run()).text).toContain("Admin access tokens");
    const help = await f.run("--help");
    expect(help.code).toBe(0);
    expect(help.text).toContain("hoox logout");
  });

  it.each(["zh", "en"])("%s 帮助写明 --token-stdin 保存的令牌也会被撤销", async (lang) => {
    const f = fixture({ env: { HOOX_LANG: lang } });
    const help = await f.run("--help");
    expect(help.code).toBe(0);
    expect(help.text).toContain("--token-stdin");
  });

  it("默认实现只删除凭据目录里当前地址的文件", async () => {
    const directory = await mkdtemp(join(tmpdir(), "hoox-logout-"));
    try {
      const store = join(directory, "credentials");
      await storeCliCredential(origin, saved, store);
      await storeCliCredential(otherOrigin, otherSaved, store);
      const output: string[] = [];
      const dependencies: CliDependencies = {
        env: { HOOX_LANG: "zh", HOOX_URL: origin, HOOX_CREDENTIAL_DIR: store },
        stdout: (text) => {
          output.push(text);
        },
        fetcher: async () => revoked(),
      };
      expect(await runCli(["logout"], dependencies)).toBe(0);
      expect(await runCli(["logout"], dependencies)).toBe(0);
      expect(await loadCliCredential(origin, store)).toBeUndefined();
      expect(await loadCliCredential(otherOrigin, store)).toBe(otherSaved);
      expect(await readdir(store)).toHaveLength(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
