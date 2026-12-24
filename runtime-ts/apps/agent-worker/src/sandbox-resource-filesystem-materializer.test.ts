import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { resourceId, resourceVersionId, tenantId } from "@hoox/domain";
import type { HistoryFilesystemListEntry, ResourceFilesystemListEntry } from "@hoox/resource";
import type { ExecutionScope } from "@hoox/run-contracts";
import { describe, expect, it, vi } from "vitest";
import { ManagedResourceFilesystemSnapshotMaterializer } from "./sandbox-resource-filesystem-materializer.js";

const scope = Object.freeze({
  tenantId: tenantId("tenant-e2b-resourcefs"),
  threadId: "thread-e2b-resourcefs",
  runId: "run-e2b-resourcefs",
  rootRunId: "run-e2b-resourcefs",
  workspaceId: "workspace-e2b-resourcefs",
}) as ExecutionScope;

function digest(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

function resource(
  pathName: string,
  body: Uint8Array,
  versionCreatedAtEpochSeconds = 1,
): ResourceFilesystemListEntry {
  const sha256 = digest(body);
  return Object.freeze({
    resourceId: resourceId("resource-e2b"),
    versionId: resourceVersionId("version-e2b"),
    name: pathName,
    path: `/resources/resource-e2b/version-e2b/${pathName}`,
    mediaType: "text/plain",
    sizeBytes: body.byteLength,
    versionCreatedAtEpochSeconds,
    object: Object.freeze({
      tenantId: scope.tenantId,
      purpose: "resource" as const,
      sha256,
      size: body.byteLength,
      mediaType: "text/plain",
      incarnationId: "incarnation-e2b",
      physicalObjectKey: "opaque-e2b-key",
    }),
  });
}

function history(file: ResourceFilesystemListEntry, lastAttachedAtEpochSeconds: number) {
  return {
    ...file,
    threadId: scope.threadId,
    directoryName: "2026-08-14_测试任务",
    entryName: file.name,
    lastAttachedAtEpochSeconds,
  } satisfies HistoryFilesystemListEntry;
}

function harness(
  input: {
    readonly maxFiles?: number;
    readonly maxTotalBytes?: number;
    readonly attachmentBytes?: Uint8Array;
    readonly attachmentCount?: number;
    readonly chunkBytes?: number;
    readonly writeAttempts?: number;
    readonly writeConcurrency?: number;
    readonly writeAttemptTimeoutMs?: number;
    readonly cloudFiles?: (body: Uint8Array) => readonly ResourceFilesystemListEntry[];
    readonly historyFiles?: (body: Uint8Array) => readonly HistoryFilesystemListEntry[];
    readonly hiddenSkillKeys?: readonly string[];
    readonly readAccess?: () => Promise<{
      generation: string;
      cloudDrive: boolean;
      skillCenter: boolean;
    }>;
  } = {},
) {
  const resourceBody = input.attachmentBytes ?? new TextEncoder().encode("resource-body");
  const skillBody = new TextEncoder().encode("skill-body");
  const writes: { path: string; body: Uint8Array }[] = [];
  const commands: string[] = [];
  const reads = vi.fn(async (_context: unknown, ref: { size: number }) =>
    resourceBody.subarray(0, ref.size),
  );
  const materializer = new ManagedResourceFilesystemSnapshotMaterializer(
    {
      readAccess:
        input.readAccess ??
        (async () => ({ generation: "0", cloudDrive: true, skillCenter: true })),
      currentFiles: {
        listCurrentThreadFiles: async () =>
          Array.from({ length: input.attachmentCount ?? 1 }, (_, index) => {
            const name = index === 0 ? "资料.txt" : `附件-${index}.txt`;
            return resource(name, resourceBody);
          }),
      },
      listAgentSkillPackages: async () => [["configured", "2.0.0"]],
      listHiddenSkillKeys: async () => input.hiddenSkillKeys ?? [],
      resources: {
        list: async () =>
          input.cloudFiles?.(resourceBody) ?? [
            resource("资料.txt", resourceBody),
            resource("其他对话.txt", resourceBody, 2),
          ],
        resolve: async () => undefined,
      },
      history: {
        listRecentDirectories: async () => [
          {
            threadId: scope.threadId,
            name: "2026-08-14_测试任务",
            createdAt: "2026-08-14T00:00:00.000Z",
            lastFileAt: "2026-08-14T00:00:00.000Z",
            fileCount: 1,
          },
        ],
        listThreadIds: async () => [scope.threadId],
        resolveDirectory: async () => undefined,
        listThreadFiles: async () =>
          input.historyFiles?.(resourceBody) ?? [history(resource("资料.txt", resourceBody), 1)],
        resolveHistoryFile: async () => undefined,
        resolveThreadFile: async () => undefined,
      },
      blobs: {
        getBytes: reads,
      } as never,
      skills: {
        listDirectory: async ({ segments }) => {
          if (segments.length === 0) return [{ kind: "directory" as const, name: "demo" }];
          if (["demo", "configured/2.0.0"].includes(segments.join("/"))) {
            return [
              {
                kind: "file" as const,
                name: "SKILL.md",
                mediaType: "text/markdown",
                sizeBytes: skillBody.byteLength,
                contentDigest: digest(skillBody),
              },
            ];
          }
          return undefined;
        },
        resolveFile: async () => ({
          mediaType: "text/markdown",
          sizeBytes: skillBody.byteLength,
          contentDigest: digest(skillBody),
          source: { kind: "inline" as const, body: skillBody },
        }),
      },
      skillContents: { read: async () => skillBody },
    },
    input,
  );
  const commandsResult = vi.fn((kind: string) => ({
    stdout: kind === "init" ? "-\n" : "",
    stderr: "",
    exitCode: 0,
  }));
  const sandbox = {
    id: "sandbox-e2b-resourcefs",
    command: vi.fn(async (command: string) => {
      commands.push(command);
      return commandsResult(action(command));
    }),
    runCode: async () => ({ stdout: [], stderr: [] }),
    readFile: async () => "",
    writeFile: vi.fn(async (path: string, body: string | Uint8Array) => {
      writes.push({
        path,
        body: typeof body === "string" ? new TextEncoder().encode(body) : body,
      });
    }),
    pause: async () => undefined,
    kill: async () => undefined,
  };
  return { materializer, sandbox, writes, commands, reads, commandsResult };
}

function action(command: string): string {
  return /'([a-z]+)' '\/\.hoox-resourcefs-/u.exec(command)?.[1] ?? "chunk";
}

function assembly(commands: readonly string[]) {
  const matched = commands.find((command) =>
    ["cold", "commit", "assemble"].includes(action(command)),
  );
  const encoded = /'([a-zA-Z0-9+/=]+)' '-' '\d+' '[0-9:-]+'$/u.exec(matched ?? "")?.[1];
  if (!encoded) throw new Error("缺少测试清单");
  return JSON.parse(gunzipSync(Buffer.from(encoded, "base64")).toString("utf8"));
}

function materialize(
  h: ReturnType<typeof harness>,
  reuse = false,
  signal = new AbortController().signal,
  snapshotMode?: "bounded",
) {
  return h.materializer.materialize({
    scope,
    sandbox: h.sandbox,
    signal,
    reuse,
    ...(snapshotMode === undefined ? {} : { snapshotMode }),
  });
}

describe("E2B/AGS ResourceFS 快照传输", () => {
  it("同批传输当前附件、云盘、历史与市场 Skill，保留视图路径且供应商不接收对象键", async () => {
    const h = harness();
    await materialize(h);
    const plan = assembly(h.commands);
    expect(plan.files.map(([path]: [string]) => path)).toEqual(
      expect.arrayContaining([
        "resource-e2b/version-e2b/资料.txt",
        "resource-e2b/version-e2b/其他对话.txt",
        "history/2026-08-14_测试任务/资料.txt",
        "skills/demo/SKILL.md",
      ]),
    );
    expect(plan.files).toHaveLength(4);
    expect(plan.aliases).toEqual([
      [`.thread-files/${scope.threadId}/files/资料.txt`, expect.any(Number)],
    ]);
    expect(plan.batches).toHaveLength(1);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]?.body.byteLength).toBe(49);
    expect(JSON.stringify({ plan, commands: h.commands })).not.toContain("opaque-e2b-key");
  });

  it("本空间停用的 Skill 不进入市场目录", async () => {
    const h = harness({ hiddenSkillKeys: ["demo"] });
    await materialize(h);
    const paths = assembly(h.commands).files.map(([path]: [string]) => path);
    expect(paths.filter((path: string) => path.startsWith("skills/"))).toEqual([]);
  });

  it("对话累计附件仍不占可选文件预算，固定 Skill 保持原路径", async () => {
    const h = harness({
      attachmentCount: 9,
      attachmentBytes: Buffer.alloc(16 * 1024 * 1024),
      chunkBytes: 16 * 1024 * 1024,
      maxTotalBytes: 1,
      readAccess: async () => ({ generation: "0", cloudDrive: false, skillCenter: false }),
    });
    await materialize(h);
    expect(h.writes.filter(({ body }) => body.byteLength === 16 * 1024 * 1024)).toHaveLength(9);
    const plan = assembly(h.commands);
    expect(plan.aliases).toHaveLength(9);
    expect(plan.files.map(([path]: [string]) => path)).toContain(
      "skills/configured/2.0.0/SKILL.md",
    );
  });

  it("实际内容匹配时只探测，局部损坏时只下载不匹配文件", async () => {
    const h = harness();
    h.commandsResult.mockImplementation((kind) => ({
      stdout: kind === "init" ? "-\n" : kind === "probe" ? "view:1:1111\n" : "",
      stderr: "",
      exitCode: 0,
    }));
    await materialize(h, true);
    expect(h.commands.map(action)).toEqual(["probe"]);
    expect(h.reads).not.toHaveBeenCalled();
    expect(h.writes).toHaveLength(0);
    h.commandsResult.mockImplementation((kind) => ({
      stdout: kind === "init" ? "-\n" : kind === "probe" ? "view:0:0111\n" : "",
      stderr: "",
      exitCode: 0,
    }));
    await materialize(h, true);
    const plan = assembly(h.commands);
    expect(plan.keep).toEqual([1, 2, 3]);
    expect(plan.batches).toEqual([[0]]);
    expect(h.reads).toHaveBeenCalledTimes(1);
    expect(h.writes).toHaveLength(1);
  });

  it("探测回执不可信或复制间漂移时使用完整重建", async () => {
    const h = harness();
    h.commandsResult.mockImplementation((kind) => ({
      stdout: kind === "init" ? "-\n" : kind === "probe" ? "view:1:0111\n" : "",
      stderr: "",
      exitCode: 0,
    }));
    await materialize(h, true);
    expect(assembly(h.commands).keep).toEqual([]);
    expect(h.writes).toHaveLength(1);

    const drift = harness();
    let assembled = false;
    drift.commandsResult.mockImplementation((kind) => {
      const changed = kind === "assemble" && !assembled;
      if (changed) assembled = true;
      return {
        stdout: kind === "init" ? "-\n" : kind === "probe" ? "view:0:1111\n" : "",
        stderr: "",
        exitCode: changed ? 75 : 0,
      };
    });
    await materialize(drift, true);
    expect(drift.commands.map(action)).toEqual([
      "probe",
      "init",
      "assemble",
      "cleanup",
      "init",
      "assemble",
      "publish",
    ]);
    expect(drift.writes).toHaveLength(1);
  });

  it("策略变动或切换失败关闭，最终清理私有 staging", async () => {
    const old = { generation: "0", cloudDrive: true, skillCenter: true };
    const changed = harness({
      readAccess: vi
        .fn()
        .mockResolvedValueOnce(old)
        .mockResolvedValueOnce(old)
        .mockResolvedValue({ ...old, generation: "1" }),
    });
    await expect(materialize(changed)).rejects.toThrow("功能策略已变化");
    expect(changed.commands.map(action)).toEqual(["cleanup"]);
    const failure = harness();
    failure.commandsResult.mockImplementation((kind) => ({
      stdout: kind === "init" ? "-\n" : "",
      stderr: "",
      exitCode: kind === "cold" ? 1 : 0,
    }));
    await expect(materialize(failure)).rejects.toThrow("快照展开、校验或发布失败");
    expect(failure.commands.map(action).at(-1)).toBe("cleanup");
  });

  it("大文件仍分块，数据面故障时重试并降低共享分块预算", async () => {
    const h = harness({ chunkBytes: 8, writeConcurrency: 1, writeAttempts: 1 });
    const write = h.sandbox.writeFile.getMockImplementation();
    if (!write) throw new Error("测试夹具没有写入接口");
    h.sandbox.writeFile.mockImplementation(async (path, body) => {
      if (typeof body !== "string" && body.byteLength === 8) throw new Error("数据面停顿");
      await write(path, body);
    });
    await materialize(h);
    const parts = h.writes.filter(
      (w) => w.path.endsWith("body-0") || w.path.includes("body-0.hooxpart-"),
    );
    expect(parts.every((part) => part.body.byteLength <= 2)).toBe(true);
    expect(Buffer.concat(parts.map(({ body }) => Buffer.from(body))).toString()).toBe(
      "resource-body",
    );
  });

  it("冷建单包直传失败时清理临时路径并退回原暂存目录", async () => {
    const h = harness({ writeAttempts: 1 });
    const write = h.sandbox.writeFile.getMockImplementation();
    if (!write) throw new Error("测试夹具没有写入接口");
    h.sandbox.writeFile.mockImplementation(async (path, body) => {
      if (path.startsWith("/tmp/")) throw new Error("单包直传失败");
      await write(path, body);
    });
    await materialize(h);
    expect(h.commands.map(action)).toEqual(["cleanup", "init", "commit"]);
    expect(h.writes[0]?.path).toMatch(/^\/\.hoox-resourcefs-.*\/incoming\/body-0$/u);
  });

  it("等待并发写入收口再清理，中断后不发布", async () => {
    const h = harness({ chunkBytes: 8, writeConcurrency: 3 });
    const abort = new AbortController();
    let active = 0;
    h.sandbox.writeFile.mockImplementation(async () => {
      active++;
      await Promise.resolve();
      abort.abort(new Error("中断"));
      active--;
      throw abort.signal.reason;
    });
    h.commandsResult.mockImplementation((kind) => {
      if (kind === "cleanup") expect(active).toBe(0);
      return { stdout: kind === "init" ? "-\n" : "", stderr: "", exitCode: 0 };
    });
    await expect(materialize(h, false, abort.signal)).rejects.toThrow("中断");
    expect(h.commands.map(action)).not.toContain("publish");
    expect(h.commands.map(action).at(-1)).toBe("cleanup");
  });

  it("可选快照数量上限保持不变，拒绝时不写入沙箱", async () => {
    const h = harness({ maxFiles: 1 });
    await expect(materialize(h)).rejects.toThrow("文件数量超过上限");
    expect(h.commands).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
  });

  it.each([{ maxFiles: 1 }, { maxTotalBytes: 13 }])(
    "E2B 可选文件超限时取最新云盘版本，保留当前对话和固定 Skill",
    async (limits) => {
      const h = harness({
        ...limits,
        cloudFiles: (body) => [resource("较旧.txt", body, 1), resource("最新.txt", body, 3)],
      });
      await materialize(h, false, undefined, "bounded");
      const plan = assembly(h.commands);
      expect(plan.files.map(([path]: [string]) => path).sort()).toEqual([
        "RESOURCEFS-NOTICE.txt",
        "resource-e2b/version-e2b/最新.txt",
        "resource-e2b/version-e2b/资料.txt",
        "skills/configured/2.0.0/SKILL.md",
      ]);
      expect(Buffer.from(h.writes[0]?.body ?? []).toString()).toContain("部分已授权");
      expect(h.reads).toHaveBeenCalledTimes(2);
    },
  );

  it("合并比较云盘版本和历史附加时间，时间相同按路径稳定选取", async () => {
    const h = harness({
      maxFiles: 3,
      cloudFiles: (body) => [
        resource("cloud-tie.txt", body, 4),
        resource("cloud-new.txt", body, 6),
        resource("cloud-old.txt", body, 1),
      ],
      historyFiles: (body) => [
        history(resource("history-z.txt", body, 9), 4),
        history(resource("history-a.txt", body, 1), 4),
        history(resource("history-new.txt", body, 1), 5),
      ],
    });
    await materialize(h, false, undefined, "bounded");
    expect(
      assembly(h.commands)
        .files.map(([path]: [string]) => path)
        .sort(),
    ).toEqual([
      "RESOURCEFS-NOTICE.txt",
      "history/2026-08-14_测试任务/history-a.txt",
      "history/2026-08-14_测试任务/history-new.txt",
      "resource-e2b/version-e2b/cloud-new.txt",
      "resource-e2b/version-e2b/资料.txt",
      "skills/configured/2.0.0/SKILL.md",
    ]);
  });

  it("放不进剩余容量的文件跳过，仍选入较旧的小文件", async () => {
    const h = harness({
      maxTotalBytes: 8,
      cloudFiles: (body) => [
        resource("older-small.txt", body.subarray(0, 3), 1),
        resource("middle-large.txt", body.subarray(0, 6), 2),
      ],
      historyFiles: (body) => [history(resource("new-small.txt", body.subarray(0, 5)), 3)],
    });
    await materialize(h, false, undefined, "bounded");
    expect(
      assembly(h.commands)
        .files.map(([path]: [string]) => path)
        .sort(),
    ).toEqual([
      "RESOURCEFS-NOTICE.txt",
      "history/2026-08-14_测试任务/new-small.txt",
      "resource-e2b/version-e2b/older-small.txt",
      "resource-e2b/version-e2b/资料.txt",
      "skills/configured/2.0.0/SKILL.md",
    ]);
  });

  it("未超限时保留全部云盘、历史、公开 Skill 及必需文件", async () => {
    const bounded = harness();
    const original = harness();
    await materialize(bounded, false, undefined, "bounded");
    await materialize(original);
    const plan = assembly(bounded.commands);
    expect(
      plan.files.filter(([path]: [string]) => path !== "skills/configured/2.0.0/SKILL.md"),
    ).toEqual(assembly(original.commands).files);
    expect(plan.files).toContainEqual(["skills/configured/2.0.0/SKILL.md", 10, expect.any(String)]);
  });

  it("复核发现更新的可选文件时保留已准备且有效的文件", async () => {
    let reads = 0;
    const h = harness({
      maxFiles: 1,
      cloudFiles: (body) => [
        resource("prepared.txt", body, 1),
        ...(++reads > 1 ? [resource("arrived.txt", body, 9)] : []),
      ],
      historyFiles: () => [],
    });
    await materialize(h, false, undefined, "bounded");
    expect(h.commands.map(action)).toEqual(["cold"]);
    expect(assembly(h.commands).files.map(([path]: [string]) => path)).toContain(
      "resource-e2b/version-e2b/prepared.txt",
    );
    expect(h.reads).toHaveBeenCalledTimes(2);
  });
});
