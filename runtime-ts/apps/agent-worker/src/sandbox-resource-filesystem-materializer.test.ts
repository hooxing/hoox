import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { resourceId, resourceVersionId, tenantId } from "@hoox/domain";
import type { HistoryFilesystemListEntry, ResourceFilesystemListEntry } from "@hoox/resource";
import type { ExecutionScope } from "@hoox/run-contracts";
import { describe, expect, it, vi } from "vitest";
import { measureSandboxPreparation } from "./sandbox-preparation-timing.js";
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
    readonly historyFiles?: (
      body: Uint8Array,
      threadIds?: readonly string[],
    ) => readonly HistoryFilesystemListEntry[];
    readonly directoryCount?: number;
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
        listRecentDirectories: async () =>
          Array.from({ length: input.directoryCount ?? 1 }, (_, index) => ({
            threadId: `thread-${index}`,
          })),
        listRecentFiles: async ({ threadIds }) =>
          input.historyFiles?.(resourceBody, threadIds) ?? [
            history(resource("资料.txt", resourceBody), 1),
          ],
      },
      blobs: {
        getBytes: reads,
      } as never,
      skills: {
        listSnapshotFiles: async (input) => {
          const roots =
            "packages" in input
              ? input.packages
              : input.hiddenKeys.includes("demo")
                ? []
                : [["demo"]];
          return roots.map((root) => ({
            segments: [...root, "SKILL.md"],
            file: {
              mediaType: "text/markdown",
              sizeBytes: skillBody.byteLength,
              contentDigest: digest(skillBody),
              source: { kind: "inline" as const, body: skillBody },
            },
          }));
        },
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
    writeFile: vi.fn(
      async (path: string, body: string | Uint8Array, _control?: { timeoutMs?: number }) => {
        writes.push({
          path,
          body: typeof body === "string" ? new TextEncoder().encode(body) : body,
        });
      },
    ),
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
  it.each([1, 80, 700])(
    "冷建 %i 个历史目录只读三轮，混合大小正文单包上传且不重复读取同一版本",
    async (count) => {
      const bytes = Buffer.alloc(96 * 1024, 7);
      const historyFiles = vi.fn((body: Uint8Array) =>
        Array.from({ length: count }, (_, index) => ({
          ...history(resource("共享.txt", body.subarray(0, 512)), 1),
          threadId: `thread-${index}`,
          directoryName: `目录-${index}`,
        })),
      );
      const readAccess = vi.fn(async () => ({
        generation: "0",
        cloudDrive: true,
        skillCenter: true,
      }));
      const h = harness({
        attachmentBytes: bytes,
        maxFiles: 100,
        historyFiles,
        readAccess,
        cloudFiles: (body) => [resource("共享.txt", body.subarray(0, 512))],
      });
      // 超限时仍保留两个必需文件、100 个可选文件和一份容量提示。
      const fileCount = count > 98 ? 103 : count + 4;
      const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
      try {
        await measureSandboxPreparation({ ...scope, attemptId: "attempt-batch" }, undefined, () =>
          materialize(h, false, undefined, "bounded"),
        );
        expect(JSON.parse(info.mock.calls[0]?.[0])).toMatchObject({
          directoryQueries: 21,
          files: fileCount,
        });
      } finally {
        info.mockRestore();
      }
      expect(historyFiles).toHaveBeenCalledTimes(3);
      expect(readAccess).toHaveBeenCalledTimes(6);
      expect(h.commands.map(action)).toEqual(["cold"]);
      expect(h.writes).toHaveLength(1);
      expect(h.reads).toHaveBeenCalledTimes(2);
      expect(assembly(h.commands).files).toHaveLength(fileCount);
      if (count <= 98)
        expect(h.writes[0]?.body.byteLength).toBe(bytes.byteLength + (count + 1) * 512 + 20);
    },
  );

  it("上传后历史文件失权时，发布前裁剪已撤销的路径", async () => {
    const historyFiles = vi
      .fn<(body: Uint8Array) => readonly HistoryFilesystemListEntry[]>()
      .mockImplementationOnce((body) => [history(resource("临时.txt", body), 1)])
      .mockReturnValue([]);
    const h = harness({ historyFiles });
    await materialize(h, false, undefined, "bounded");
    expect(h.commands.map(action)).toEqual(["init", "assemble", "assemble", "publish"]);
    const plans = h.commands
      .filter((cmd) => action(cmd) === "assemble")
      .map((cmd) => assembly([cmd]));
    expect(plans[0].files).toContainEqual([
      "history/2026-08-14_测试任务/临时.txt",
      13,
      expect.any(String),
    ]);
    expect(plans[1].files).not.toContainEqual([
      "history/2026-08-14_测试任务/临时.txt",
      13,
      expect.any(String),
    ]);
    expect(plans[1].fromStaging).toBe(true);
    expect(h.writes).toHaveLength(1);
  });

  it("冷建发布期间历史版本漂移时，交付前重新准备变更正文", async () => {
    let round = 0;
    const h = harness({
      historyFiles: (body) => [
        history(resource("文件.txt", ++round <= 2 ? body : body.subarray(0, 3)), 1),
      ],
    });
    await materialize(h, false, undefined, "bounded");
    expect(h.commands.map(action)).toEqual(["cold", "probe", "init", "assemble", "publish"]);
    expect(assembly(h.commands.filter((cmd) => action(cmd) === "assemble")).files).toContainEqual([
      "history/2026-08-14_测试任务/文件.txt",
      3,
      expect.any(String),
    ]);
    expect(round).toBe(4);
  });

  it("发布前批量查询期间取消时清理直传包，不启动发布命令", async () => {
    const controller = new AbortController();
    let round = 0;
    const h = harness({
      historyFiles: () => {
        if (++round === 2) controller.abort(new Error("取消目录复查"));
        return [];
      },
    });
    await expect(materialize(h, false, controller.signal, "bounded")).rejects.toThrow(
      "取消目录复查",
    );
    expect(h.commands.map(action)).toEqual(["cleanup"]);
    expect(h.writes).toHaveLength(1);
  });

  it("同一路径更换对象代次时不能复用读取结果", async () => {
    const h = harness({
      cloudFiles: () => [],
      historyFiles: (body) => {
        const entry = history(resource("资料.txt", body), 1);
        return [{ ...entry, object: { ...entry.object, incarnationId: "incarnation-changed" } }];
      },
    });
    await materialize(h);
    expect(h.reads).toHaveBeenCalledTimes(2);
  });

  it.each([
    { sizes: [600, 600, 30], expected: [1230, 600, 600, 30] },
    { sizes: [1536], expected: [1536, 1536, 1536, 1024, 512] },
  ])("默认重试下超出 1 MiB 即超时，按原批次或分块降级 $sizes", async ({ sizes, expected }) => {
    const calls: string[] = [];
    const h = harness({
      attachmentCount: 0,
      attachmentBytes: Buffer.alloc(1536 * 1024),
      hiddenSkillKeys: ["demo"],
      cloudFiles: (body) => {
        calls.push("list");
        return sizes.map((size, index) => resource(`${index}.txt`, body.subarray(0, size * 1024)));
      },
      historyFiles: () => [],
    });
    h.commandsResult.mockImplementation((kind) => {
      calls.push(kind);
      return { stdout: kind === "init" ? "-" : "", stderr: "", exitCode: 0 };
    });
    h.sandbox.writeFile.mockImplementation(async (path, body, control) => {
      const size = Buffer.byteLength(body) / 1024;
      calls.push(`${path.startsWith("/tmp/") ? "direct" : "stage"}-${size}`);
      if (size > 1024) throw new Error(`请求超时 ${control?.timeoutMs}`);
    });
    await materialize(h);
    const writes = h.sandbox.writeFile.mock.calls;
    expect(writes.map(([, body]) => Buffer.byteLength(body) / 1024)).toEqual(expected);
    if (sizes.length > 1) {
      expect(calls).toEqual([
        "list",
        "direct-1230",
        "cleanup",
        "list",
        "init",
        "stage-600",
        "stage-600",
        "stage-30",
        "list",
        "commit",
        "list",
      ]);
      expect(writes[0]?.[2]?.timeoutMs).toBe(3000);
    } else {
      expect(
        writes.every(
          ([path, , control]) => !path.startsWith("/tmp/") && control?.timeoutMs === 30_000,
        ),
      ).toBe(true);
      expect(h.commands.map(action)).toEqual(["init", "chunk", "chunk", "commit"]);
    }
  });

  it("AGS 严格模式按目录顺序分批，超出 512 个可选文件后停止读历史", async () => {
    const batches: string[][] = [];
    const files = (body: Uint8Array) =>
      Array.from({ length: 12 }, (_, index) => resource(`${index}.txt`, body));
    const h = harness({
      directoryCount: 5000,
      cloudFiles: files,
      historyFiles: (body, ids) => {
        if (!ids) throw new Error("不应读取全部历史");
        batches.push([...ids]);
        return ids.flatMap((threadId) =>
          files(body).map((file) => ({ ...history(file, 1), threadId, directoryName: threadId })),
        );
      },
    });
    await expect(materialize(h)).rejects.toThrow("快照文件数量超过上限");
    expect(batches.map((batch) => batch.length)).toEqual([16, 16, 16]);
    expect(batches.flat()).toEqual(Array.from({ length: 48 }, (_, i) => `thread-${i}`));
    expect(h.reads).not.toHaveBeenCalled();
    expect(h.commands).toHaveLength(0);
    expect(h.writes).toHaveLength(0);
  });

  it("AGS 发布前后独立复查每批历史目录，包括末批", async () => {
    const batches: string[][] = [];
    const h = harness({
      directoryCount: 17,
      cloudFiles: () => [],
      historyFiles: (body, ids) => {
        if (!ids) throw new Error("缺少历史目录范围");
        batches.push([...ids]);
        return ids.map((threadId) => ({
          ...history(resource("历史.txt", body), 1),
          threadId,
          directoryName: threadId,
        }));
      },
    });
    await materialize(h);
    const ids = Array.from({ length: 17 }, (_, i) => `thread-${i}`);
    expect(batches).toEqual(
      Array.from({ length: 3 }, () => [ids.slice(0, 16), ids.slice(16)]).flat(),
    );
    expect(assembly(h.commands).files).toContainEqual([
      "history/thread-16/历史.txt",
      13,
      expect.any(String),
    ]);
  });

  it("混合包直传失败后按原大小分批，超过单包容量时直接分批", async () => {
    for (const size of [96 * 1024, 1024 * 1024]) {
      const h = harness({ attachmentBytes: Buffer.alloc(size) });
      const write = h.sandbox.writeFile.getMockImplementation();
      if (!write) throw new Error("测试夹具缺少写入接口");
      h.sandbox.writeFile.mockImplementation(async (path, body) => {
        if (path.startsWith("/tmp/")) throw new Error("直传失败");
        await write(path, body);
      });
      await materialize(h);
      expect(h.commands.map(action)).toEqual(
        size < 1024 * 1024 ? ["cleanup", "init", "commit"] : ["init", "commit"],
      );
      expect(h.writes).toHaveLength(4);
    }
  });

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
    const h = harness();
    const write = h.sandbox.writeFile.getMockImplementation();
    if (!write) throw new Error("测试夹具没有写入接口");
    h.sandbox.writeFile.mockImplementation(async (path, body) => {
      if (path.startsWith("/tmp/")) throw new Error("单包直传失败");
      await write(path, body);
    });
    await materialize(h);
    expect(h.commands.map(action)).toEqual(["cleanup", "init", "commit"]);
    expect(h.sandbox.writeFile).toHaveBeenCalledTimes(2);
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
