import { tenantId } from "@hoox/domain";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { PgSkillFilesystemCatalog } from "./pg-skill-filesystem.js";

function fixture(paths: string[]) {
  const files = paths.map((normalized_path) => ({
    normalized_path,
    media_type: "text/plain",
    size_bytes: "1",
    content_digest: "f".repeat(64),
    blob_ref: `test/${normalized_path}`,
  }));
  const query = vi.fn(async (sql: string, _values?: readonly unknown[]) => ({
    rows: sql.includes("FROM skills skill")
      ? ["0.9", "1.0"].map((version) => ({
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
  const pool = { connect: async () => ({ query, release() {} }) } as unknown as Pool;
  return { query, catalog: new PgSkillFilesystemCatalog(pool) };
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

  it.each([
    { paths: ["file", "file/child"] },
    { paths: ["../invalid"] },
    { paths: Array.from({ length: 257 }, (_, index) => String(index)) },
  ])("拒绝无效包 %#", async ({ paths }) => {
    const { catalog, query } = fixture(paths);
    await expect(
      catalog.listSnapshotFiles({ tenantId: tenantId("tenant-a"), packages: [["demo", "1.0"]] }),
    ).rejects.toThrow();
    expect(query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
  });
});
