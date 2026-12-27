import { tenantId } from "@hoox/domain";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { PgSkillFilesystemCatalog } from "./pg-skill-filesystem.js";

function fixture(paths: string[], versions = ["0.9", "1.0"]) {
  const files = paths.map((normalized_path) => ({
    normalized_path,
    media_type: "text/plain",
    size_bytes: "1",
    content_digest: "f".repeat(64),
    blob_ref: `test/${normalized_path}`,
  }));
  const query = vi.fn(async (sql: string, _values?: readonly unknown[]) => ({
    rows: sql.includes("FROM skills skill")
      ? versions.map((version) => ({
          canonical_key: "demo",
          display_name: "Demo",
          publisher: "test",
          description: "示例",
          recommended_version: "1.0",
          compatibility: "all",
          security_status: "verified",
          version,
          files,
        }))
      : [],
  }));
  const release = vi.fn();
  const pool = { connect: async () => ({ query, release }) } as unknown as Pool;
  return { files, release, query, catalog: new PgSkillFilesystemCatalog(pool) };
}

describe("Skill 快照批量目录", () => {
  it("多个版本和嵌套目录只用一笔只读事务，文件仍按目录深度优先顺序展开", async () => {
    const { query, catalog } = fixture(["a.txt", "a/z.txt", "b.txt", "a/y.txt"]);
    const files = await catalog.listSnapshotFiles({
      tenantId: tenantId("tenant-a"),
      hiddenKeys: ["disabled"],
    });
    expect(files.map(({ segments }) => segments.join("/"))).toEqual([
      "demo/_metadata.json",
      ...["0.9", "1.0"].flatMap((version) =>
        ["a/y.txt", "a/z.txt", "a.txt", "b.txt"].map((path) => `demo/${version}/${path}`),
      ),
    ]);
    expect(query.mock.calls.map(([sql]) => sql.split(" ")[0])).toEqual([
      "BEGIN",
      "SELECT",
      "SELECT",
      "COMMIT",
    ]);
    expect(query.mock.calls[0]?.[0]).toContain("READ ONLY");
    expect(query.mock.calls[1]?.[1]).toEqual(["tenant-a", ""]);
    expect(query.mock.calls[2]?.[1]).toEqual([["disabled"]]);
  });

  it("255 条独立深分支在释放只读连接后各拆分一次，按层排序后深度优先展开", async () => {
    const branches = Array.from(
      { length: 255 },
      (_, i) => `d${String(i).padStart(3, "0")}/${"x/".repeat(149)}a.txt`,
    );
    const paths = ["SKILL.md", ...branches.toReversed()];
    const { catalog, files, release } = fixture(paths, ["1.0"]);
    let accesses = 0;
    for (const file of files) {
      const path = file.normalized_path;
      Object.defineProperty(file, "normalized_path", {
        get() {
          if (!release.mock.calls.length) throw new Error("仍持有数据库连接");
          accesses++;
          if (accesses > paths.length) throw new Error("重复读取同一路径");
          return path;
        },
      });
    }
    const result = await catalog.listSnapshotFiles({
      tenantId: tenantId("tenant-a"),
      packages: [["demo", "1.0"]],
    });
    expect(accesses).toBe(paths.length);
    expect(result.map(({ segments }) => segments.slice(2).join("/"))).toEqual([
      "SKILL.md",
      ...branches,
    ]);
  });

  it("大量版本之间允许事件循环处理取消，停止展开后续版本", async () => {
    const { catalog, files, release } = fixture(
      ["SKILL.md"],
      Array.from({ length: 100 }, (_, i) => String(i)),
    );
    const controller = new AbortController();
    const error = new Error("取消快照");
    let accesses = 0;
    Object.defineProperty(files[0], "normalized_path", {
      get() {
        if (++accesses === 1) setImmediate(() => controller.abort(error));
        return "SKILL.md";
      },
    });
    await expect(
      catalog.listSnapshotFiles({
        tenantId: tenantId("tenant-a"),
        hiddenKeys: [],
        signal: controller.signal,
      }),
    ).rejects.toBe(error);
    expect(release).toHaveBeenCalledTimes(1);
    expect(accesses).toBeLessThan(100);
  });

  it.each([
    { paths: ["file", "file/child"] },
    { paths: ["file/child", "file"] },
    { paths: ["../invalid"] },
    { paths: [`${"s/".repeat(257)}file`] },
    { paths: Array.from({ length: 257 }, (_, index) => String(index)) },
  ])("拒绝无效包 %#", async ({ paths }) => {
    const { catalog, query } = fixture(paths);
    await expect(
      catalog.listSnapshotFiles({ tenantId: tenantId("tenant-a"), packages: [["demo", "1.0"]] }),
    ).rejects.toThrow();
    expect(query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
  });
});
