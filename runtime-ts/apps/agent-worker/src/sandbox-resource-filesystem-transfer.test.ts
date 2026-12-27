import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { resourceId, resourceVersionId, tenantId } from "@hoox/domain";
import type { BlobStore } from "@hoox/persistence/blob";
import type { CurrentThreadResourceFile } from "@hoox/resource";
import type { ExecutionScope } from "@hoox/run-contracts";
import type { SandboxHandle } from "@hoox/sandbox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ManagedResourceFilesystemSnapshotMaterializer } from "./sandbox-resource-filesystem-materializer.js";

const execute = promisify(execFile);
const scope = {
  tenantId: tenantId("tenant-transfer"),
  threadId: "thread-transfer",
  workspaceId: "workspace-transfer",
  runId: "run-transfer",
  rootRunId: "run-transfer",
} as ExecutionScope;
const data = Buffer.from("原始数据");
const other = Buffer.from("变化数据");
const name = "引号'$ (空格) `反引号`\\文件.txt";
const commandAction = (cmd: string) => /'([a-z]+)' '\/\.hoox-resourcefs-/u.exec(cmd)?.[1];

function file(id: string, filename: string, bytes: Buffer): CurrentThreadResourceFile {
  const descriptor = {
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    mediaType: "text/plain",
  };
  return {
    name: filename,
    historyEntryName: filename,
    resourceId: resourceId(`resource-${id}`),
    versionId: resourceVersionId("version-transfer"),
    mediaType: descriptor.mediaType,
    path: `/resources/resource-${id}/version-transfer/${filename}`,
    sizeBytes: descriptor.size,
    object: {
      ...descriptor,
      tenantId: scope.tenantId,
      incarnationId: "incarnation-transfer",
      physicalObjectKey: id,
      purpose: "resource",
    },
  };
}

const fixtures: string[] = [];
afterEach(async () => {
  for (const root of fixtures.splice(0)) {
    // 测试目录模拟只读树的权限，回收时恢复测试用户的写权限。
    await execute("/bin/chmod", ["-R", "u+w", root]);
    await rm(root, { recursive: true, force: true });
  }
});

async function harness() {
  const root = await mkdtemp(join(tmpdir(), "hoox-resourcefs-test-"));
  fixtures.push(root);
  await mkdir(join(root, "tmp"));
  const first = file("first", name, data);
  const second = file("second", "副本.txt", data);
  const empty = file("empty", "空.txt", Buffer.alloc(0));
  let current = [first, second, empty];
  const contents = new Map<string, Buffer>([
    ["first", data],
    ["second", data],
    ["empty", Buffer.alloc(0)],
  ]);
  const getBytes = vi.fn<BlobStore["getBytes"]>(async (_scope, ref) => {
    if (ref.kind !== "stable") throw new Error("只允许读取稳定对象");
    const result = contents.get(ref.physicalObjectKey);
    if (result === undefined) throw new Error("测试对象不存在");
    return result;
  });
  const materializer = new ManagedResourceFilesystemSnapshotMaterializer({
    readAccess: async () => ({ generation: "0", cloudDrive: false, skillCenter: false }),
    currentFiles: { listCurrentThreadFiles: async () => current },
    listAgentSkillPackages: async () => [],
    listHiddenSkillKeys: async () => [],
    resources: { list: async () => [], resolve: async () => undefined },
    history: {
      listRecentDirectories: async () => [],
      listRecentFiles: async () => [],
    },
    blobs: { getBytes } as unknown as BlobStore,
    skills: { listSnapshotFiles: async () => [] },
    skillContents: { read: async () => new Uint8Array() },
  });
  const sandbox = {
    id: "transfer-fixture",
    // Linux 执行实际 guest 程序，把系统路径和 root 权限映射到测试用户的临时目录。
    command: vi.fn<SandboxHandle["command"]>(async (command) => {
      const mapped = command
        .replace(/^if \[ "\$uid".*$/mu, "set --")
        .replace('root = Path("/resources")', `root = Path("${root}/resources")`)
        .replace('Path("/history")', `Path("${root}/history")`)
        .replace('Path("/thread-files")', `Path("${root}/thread-files")`)
        .replace('"/.hoox-resourcefs.lock"', `"${root}/publication.lock"`)
        .replace("stage = Path(stage_arg)", `stage = Path("${root}" + stage_arg)`)
        .replace('direct_input = Path("/tmp")', `direct_input = Path("${root}/tmp")`)
        .replaceAll(
          /'\/\.hoox-resourcefs-[a-f0-9-]+\/incoming\//gu,
          (path) => `'${root}${path.slice(1)}`,
        )
        .replace(
          "info.st_uid == 0 and info.st_gid == 0",
          "info.st_uid == os.getuid() and info.st_gid == os.getgid()",
        )
        // Linux 要求非 root 对跨父目录移动的目录有写权限。交换结束即恢复只读模式。
        .replace(
          "    reject_mounts(root)",
          "    reject_mounts(root)\n    tree.chmod(0o755)\n    if root.is_dir():\n        root.chmod(0o755)",
        )
        .replace(
          "@contextmanager\ndef publication_lock",
          "    root.chmod(0o555)\n\n@contextmanager\ndef publication_lock",
        )
        .replace(
          "        shutil.rmtree(path)",
          "        for parent, dirs, _ in os.walk(path):\n            os.chmod(parent, 0o700)\n        shutil.rmtree(path)",
        );
      try {
        const result = await execute("/bin/sh", ["-c", mapped]);
        return { ...result, exitCode: 0 };
      } catch (error) {
        const result = error as { code: number; stdout: string; stderr: string };
        if (
          ["publish", "cold", "commit"].includes(commandAction(command) ?? "") &&
          result.code !== 75 &&
          !result.stderr.includes("snapshot preparation superseded")
        ) {
          throw new Error(`测试快照发布失败\n${result.stderr}`);
        }
        return { stdout: result.stdout, stderr: result.stderr, exitCode: result.code };
      }
    }),
    writeFile: vi.fn<SandboxHandle["writeFile"]>(async (path, contents) => {
      await writeFile(root + path, contents);
    }),
    runCode: async () => ({ stdout: [], stderr: [] }),
    readFile: async () => {
      throw new Error("Worker 不得回读沙箱正文");
    },
    pause: async () => undefined,
    kill: async () => undefined,
  } satisfies SandboxHandle;
  const run = async (reuse = false) => {
    await materializer.materialize({
      scope,
      sandbox,
      signal: new AbortController().signal,
      reuse,
    });
  };
  const clear = () => {
    getBytes.mockClear();
    sandbox.writeFile.mockClear();
    sandbox.command.mockClear();
  };
  return {
    root,
    first,
    second,
    empty,
    sandbox,
    getBytes,
    clear,
    run,
    select: (files: CurrentThreadResourceFile[]) => {
      current = files;
    },
    fixture: (id: string, filename: string, bytes: Buffer) => {
      contents.set(id, bytes);
      return file(id, filename, bytes);
    },
    changeFirst: () => {
      const changed = file("changed", name, other);
      contents.set("changed", other);
      current = [changed, empty];
      return changed;
    },
  };
}

describe.skipIf(process.platform !== "linux")("ResourceFS guest 端到端物化", () => {
  it("保留特殊文件名、空文件、硬链接及只读权限，后续轮次重新授权并移除已删除路径", async () => {
    const h = await harness();
    await h.run();
    expect(h.sandbox.writeFile).toHaveBeenCalledTimes(1);
    expect(await readFile(h.root + h.first.path)).toEqual(data);
    expect(await readFile(h.root + h.second.path)).toEqual(data);
    const alias = await stat(join(h.root, "thread-files", name));
    expect(alias.ino).toBe((await stat(h.root + h.first.path)).ino);
    expect(alias.ino).not.toBe((await stat(h.root + h.second.path)).ino);
    expect(alias.mode & 0o777).toBe(0o444);
    expect((await stat(h.root + h.empty.path)).size).toBe(0);

    h.clear();
    await h.run(true);
    expect(h.getBytes).not.toHaveBeenCalled();
    expect(h.sandbox.writeFile).not.toHaveBeenCalled();
    expect(h.sandbox.command.mock.calls.map(([cmd]) => commandAction(cmd))).toEqual(["probe"]);

    const changed = h.changeFirst();
    h.clear();
    await h.run(true);
    expect(h.getBytes).toHaveBeenCalledTimes(1);
    expect(h.sandbox.writeFile).toHaveBeenCalledTimes(1);
    expect(await readFile(h.root + changed.path)).toEqual(other);
    await expect(lstat(h.root + h.first.path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(h.root + h.second.path)).rejects.toMatchObject({ code: "ENOENT" });

    h.clear();
    h.select([changed]);
    await h.run(true);
    expect(h.getBytes).not.toHaveBeenCalled();
    expect(h.sandbox.writeFile).not.toHaveBeenCalled();
    await expect(lstat(h.root + h.empty.path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(join(h.root, "thread-files"))).toEqual([name]);
  });

  it("重传同长度篡改文件，拒绝 guest 父路径符号链接，并清除额外文件", async () => {
    const h = await harness();
    await h.run();
    const tampered = h.root + h.first.path;
    await chmod(tampered, 0o644);
    await writeFile(tampered, other);
    await chmod(dirname(tampered), 0o755);
    await writeFile(join(dirname(tampered), "old.txt"), data);
    const target = join(h.root, "outside");
    await mkdir(target);
    await writeFile(join(target, "副本.txt"), data);
    const parent = dirname(h.root + h.second.path);
    await chmod(parent, 0o755);
    await chmod(dirname(parent), 0o755);
    await rm(parent, { recursive: true });
    await symlink(target, parent);
    h.clear();
    await h.run(true);
    expect(
      h.getBytes.mock.calls
        .flatMap(([, ref]) => (ref.kind === "stable" ? [ref.physicalObjectKey] : []))
        .sort(),
    ).toEqual(["first", "second"]);
    expect(await readFile(tampered)).toEqual(data);
    expect(await readFile(h.root + h.second.path)).toEqual(data);
    expect(await readFile(join(target, "副本.txt"))).toEqual(data);
    await expect(lstat(join(dirname(tampered), "old.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("截断、超长或符号链接上传均保留旧视图，重试成功才切换", async () => {
    const h = await harness();
    await h.run();
    const changed = h.changeFirst();
    const originalWrite = h.sandbox.writeFile.getMockImplementation();
    if (!originalWrite) throw new Error("测试传输缺少写入接口");
    for (const mode of ["truncated", "long", "symlink"]) {
      const raw = join(h.root, "raw");
      await writeFile(raw, other);
      h.sandbox.writeFile.mockImplementation(async (path, bytes) => {
        if (!(bytes instanceof Uint8Array)) throw new Error("测试数据必须为字节");
        if (mode === "symlink") {
          await symlink(raw, h.root + path);
          return;
        }
        await originalWrite(
          path,
          mode === "long" ? Buffer.concat([bytes, Buffer.from("x")]) : bytes.subarray(1),
        );
      });
      await expect(h.run(true)).rejects.toThrow("快照展开、校验或发布失败");
      expect(await readFile(h.root + h.first.path)).toEqual(data);
      expect(await readFile(raw)).toEqual(other);
      expect((await readdir(h.root)).some((path) => path.startsWith(".hoox-resourcefs-"))).toBe(
        false,
      );
    }
    h.sandbox.writeFile.mockImplementation(originalWrite);
    await h.run(true);
    expect(await readFile(h.root + changed.path)).toEqual(other);
  });

  it("并发刷新等待前一轮完整发布，延迟重放的发布命令失效", async () => {
    const h = await harness();
    await h.run();
    const changed = h.changeFirst();
    h.clear();
    const originalCommand = h.sandbox.command.getMockImplementation();
    if (!originalCommand) throw new Error("测试传输缺少命令接口");
    const waiting = Promise.withResolvers<string>();
    const resume = Promise.withResolvers<void>();
    h.sandbox.command.mockImplementation(async (command, control) => {
      if (commandAction(command) === "publish") {
        waiting.resolve(command);
        await resume.promise;
      }
      return await originalCommand(command, control);
    });
    const first = h.run(true);
    const latePublish = await Promise.race([
      waiting.promise,
      first.then(() => {
        throw new Error("测试刷新未发布");
      }),
    ]);
    const second = h.run(true);
    try {
      expect(await readFile(h.root + h.first.path)).toEqual(data);
      await expect(lstat(h.root + changed.path)).rejects.toMatchObject({ code: "ENOENT" });
      expect(
        h.sandbox.command.mock.calls.filter(([cmd]) => commandAction(cmd) === "probe"),
      ).toHaveLength(1);
    } finally {
      resume.resolve();
      await Promise.all([first, second]);
    }
    expect(
      h.sandbox.command.mock.calls.filter(([cmd]) => commandAction(cmd) === "probe"),
    ).toHaveLength(2);
    expect(h.getBytes).toHaveBeenCalledTimes(1);
    const stale = await originalCommand(latePublish);
    expect(stale.stderr).toContain("snapshot preparation superseded");
    expect(await readFile(h.root + changed.path)).toEqual(other);
  });

  describe.each([false, true])("准备期间文件目录变化，复用=%s", (reuse) => {
    it("新增文件留给下一轮", async () => {
      const h = await harness();
      if (reuse) await h.run();
      h.clear();
      const fresh = h.fixture("fresh", "新增.txt", other);
      const command = h.sandbox.command.getMockImplementation();
      if (!command) throw new Error("测试传输缺少命令接口");
      h.sandbox.command.mockImplementation(async (cmd, control) => {
        if (["cold", "probe"].includes(commandAction(cmd) ?? "")) {
          h.select([fresh, h.first, h.second, h.empty]);
        }
        return await command(cmd, control);
      });
      await h.run(reuse);
      await expect(lstat(h.root + fresh.path)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(h.root + h.first.path)).toEqual(data);
      expect(h.sandbox.writeFile).toHaveBeenCalledTimes(reuse ? 0 : 1);
      h.sandbox.command.mockImplementation(command);
      await h.run(true);
      expect(await readFile(h.root + fresh.path)).toEqual(other);
    });

    it.each([false, true])("移除或替换原正文时通过，替换=%s", async (replace) => {
      const h = await harness();
      if (reuse) await h.run();
      h.clear();
      const changed = h.fixture("changed", name, other);
      const change = () => {
        h.select(replace ? [changed, h.second, h.empty] : [h.second, h.empty]);
      };
      if (reuse) {
        const command = h.sandbox.command.getMockImplementation();
        if (!command) throw new Error("测试传输缺少命令接口");
        h.sandbox.command.mockImplementationOnce(async (cmd, control) => {
          change();
          return await command(cmd, control);
        });
      } else {
        const write = h.sandbox.writeFile.getMockImplementation();
        if (!write) throw new Error("测试传输缺少写入接口");
        h.sandbox.writeFile.mockImplementationOnce(async (path, bytes, control) => {
          await write(path, bytes, control);
          change();
        });
      }
      await h.run(reuse);
      await expect(lstat(h.root + h.first.path)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(h.root + h.second.path)).toEqual(data);
      if (replace) expect(await readFile(join(h.root, "thread-files", name))).toEqual(other);
      else
        await expect(lstat(join(h.root, "thread-files", name))).rejects.toMatchObject({
          code: "ENOENT",
        });
      const reads = h.getBytes.mock.calls.flatMap(([, ref]) =>
        ref.kind === "stable" ? [ref.physicalObjectKey] : [],
      );
      expect(reads.filter((key) => key === "second")).toHaveLength(reuse ? 0 : 1);
      expect(reads.filter((key) => key === "changed")).toHaveLength(replace ? 1 : 0);
    });

    it("多次替换后发布最近复核仍授权且已准备好的子集", async () => {
      const h = await harness();
      if (reuse) await h.run();
      h.clear();
      const volatile = Array.from({ length: 4 }, (_, index) =>
        h.fixture(`volatile-${index}`, name, Buffer.from(`body-${index}`)),
      );
      const pending = [...volatile];
      const selectNext = () => {
        const next = pending.shift();
        if (!next) throw new Error("文件变化后的重做次数超过上限");
        h.select([next, h.second]);
      };
      selectNext();
      let uploads = 0;
      const write = h.sandbox.writeFile.getMockImplementation();
      if (!write) throw new Error("测试传输缺少写入接口");
      h.sandbox.writeFile.mockImplementation(async (path, bytes, control) => {
        await write(path, bytes, control);
        uploads++;
        selectNext();
      });
      await h.run(reuse);
      expect(uploads).toBe(3);
      expect(await readdir(join(h.root, "thread-files"))).toEqual(["副本.txt"]);
      for (const file of [...volatile, h.first]) {
        await expect(lstat(h.root + file.path)).rejects.toMatchObject({ code: "ENOENT" });
      }
    });
  });

  it("冷建合并命令展开期间撤权，交付前修复已准备的视图", async () => {
    const h = await harness();
    const extra = h.fixture("extra", "混合包.bin", Buffer.alloc(96 * 1024, 42));
    h.select([h.first, h.second, h.empty, extra]);
    const command = h.sandbox.command.getMockImplementation();
    if (!command) throw new Error("测试传输缺少命令接口");
    h.sandbox.command.mockImplementation(async (cmd, control) => {
      const result = await command(cmd, control);
      if (commandAction(cmd) === "cold") h.select([h.second]);
      return result;
    });
    await h.run();
    expect(h.sandbox.writeFile).toHaveBeenCalledTimes(1);
    expect(await readdir(join(h.root, "thread-files"))).toEqual(["副本.txt"]);
    await expect(lstat(h.root + h.first.path)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(h.root + extra.path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("上传前拒绝路径穿越和文件占据父目录", async () => {
    const h = await harness();
    h.select([file("bad", "../outside", data)]);
    await expect(h.run()).rejects.toThrow("快照路径无效");
    h.select([file("first", "folder", data), file("first", "folder/child", data)]);
    await expect(h.run()).rejects.toThrow("快照路径冲突");
    expect(h.sandbox.writeFile).not.toHaveBeenCalled();
  });
});
