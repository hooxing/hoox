import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";

const env = {
  HOOX_LANG: "zh",
  HOOX_URL: "https://admin.example.invalid",
  HOOX_TOKEN: "placeholder",
};
const bytes = Uint8Array.of(0, 1, 127, 255);
const digest = `sha-256=:${createHash("sha256").update(bytes).digest("base64")}:`;
const downloadArgs = ["runs", "download", "tenant_test", "run_test", "artifact_test"];

function binary(size = bytes.length, contentDigest = digest) {
  return new Response(bytes, {
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(size),
      "content-digest": contentDigest,
    },
  });
}

it("列出 Run 的交付文件 ID、文件名和大小", async () => {
  const items = [{ id: "artifact_test", name: "通知.docx", sizeBytes: bytes.length }];
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({ version: "v1", requestId: "req_test", data: { items } }),
  );
  const stdout = vi.fn();
  expect(
    await runCli(["runs", "artifacts", "tenant_test", "run_test", "--json"], {
      env,
      fetcher,
      stdout,
    }),
  ).toBe(0);
  expect(String(fetcher.mock.calls[0]?.[0])).toBe(
    `${env.HOOX_URL}/v1/admin/control/runs/tenant_test/run_test/artifacts`,
  );
  expect(JSON.parse(stdout.mock.calls[0]?.[0])).toEqual({ ok: true, data: { items } });
});

it("校验下载并原样保存，拒绝覆盖并发生成的目标文件", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hoox-cli-download-test-"));
  try {
    const output = join(directory, "通知.docx");
    const fetcher = vi.fn<typeof fetch>(async () => binary());
    const args = [...downloadArgs, "-o", output, "--json"];
    const dependencies = { env, fetcher, stdout: vi.fn(), stderr: vi.fn() };
    expect(await runCli(args, dependencies)).toBe(0);
    expect(await readFile(output)).toEqual(Buffer.from(bytes));
    expect(fetcher.mock.calls[0]?.[1]?.redirect).toBe("error");
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("accept")).toBe(
      "application/octet-stream",
    );
    expect(await runCli(args, dependencies)).toBe(5);
    expect(fetcher).toHaveBeenCalledTimes(1);

    const conflict = join(directory, "并发.docx");
    const conflictFetcher = vi.fn<typeof fetch>(async () => {
      await writeFile(conflict, "existing", { flag: "wx" });
      return binary();
    });
    expect(
      await runCli([...downloadArgs, "-o", conflict, "--json"], {
        ...dependencies,
        fetcher: conflictFetcher,
      }),
    ).toBe(5);
    expect(await readFile(conflict, "utf8")).toBe("existing");
    expect((await readdir(directory)).sort()).toEqual(["并发.docx", "通知.docx"].sort());
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  [bytes.length - 1, digest],
  [bytes.length + 1, digest],
  [bytes.length, `sha-256=:${Buffer.alloc(32).toString("base64")}:`],
])("大小或摘要不匹配时没有输出文件（%#）", async (size, contentDigest) => {
  const directory = await mkdtemp(join(tmpdir(), "hoox-cli-download-test-"));
  try {
    const stdout = vi.fn();
    await runCli([...downloadArgs, "-o", join(directory, "文件.docx"), "--json"], {
      env,
      stdout,
      stderr: vi.fn(),
      fetcher: async () => binary(size, contentDigest),
    });
    expect(JSON.parse(stdout.mock.calls[0]?.[0])).toMatchObject({
      ok: false,
      error: { code: "ARTIFACT_INTEGRITY_MISMATCH" },
    });
    expect(await readdir(directory)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("缺少列取授权时明确提示重新登录和勾选的权限名称", async () => {
  const stdout = vi.fn();
  expect(
    await runCli(["runs", "artifacts", "tenant_test", "run_test", "--json"], {
      env,
      stdout,
      stderr: vi.fn(),
      fetcher: async (input) =>
        String(input).endsWith("/agent-access")
          ? Response.json({
              version: "v1",
              requestId: "req_test",
              data: { workspaceId: "tenant_test", delegatedScopes: ["skill:publish"] },
            })
          : Response.json(
              { version: "v1", requestId: "req_test", error: { code: "FORBIDDEN" } },
              { status: 403 },
            ),
    }),
  ).toBe(3);
  expect(JSON.parse(stdout.mock.calls[0]?.[0]).error.message).toContain(
    "缺少授权「下载本人个人空间里试跑和评测交付的文件（不含真实用户对话里的文件）」。请重新运行 hoox login",
  );
});
