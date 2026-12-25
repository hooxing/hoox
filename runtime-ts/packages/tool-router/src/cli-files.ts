import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export async function readCliTextFile(path: string, maximumBytes: number): Promise<string> {
  if (!(await lstat(path)).isFile()) throw new Error("CLI_FILE_NOT_REGULAR");
  const flags =
    process.platform === "win32" ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NONBLOCK;
  const file = await open(path, flags);
  try {
    if (!(await file.stat()).isFile()) throw new Error("CLI_FILE_NOT_REGULAR");
    const buffer = Buffer.alloc(maximumBytes + 1);
    let size = 0;
    while (size < buffer.length) {
      const result = await file.read(buffer, size, buffer.length - size, null);
      if (result.bytesRead === 0) break;
      size += result.bytesRead;
    }
    if (size > maximumBytes) throw new Error("CLI_FILE_TOO_LARGE");
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size));
  } finally {
    await file.close();
  }
}

export async function writeCliTextFile(path: string, content: string): Promise<void> {
  await writeFile(path, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
}

export async function writeCliBinaryFile(path: string, content: Uint8Array): Promise<void> {
  const output = resolve(path);
  const directory = await mkdtemp(join(dirname(output), ".hoox-download-"));
  const temporary = join(directory, "content");
  try {
    await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
    // 同目录硬链接同时发布完整文件并拒绝覆盖并发创建的目标。
    await link(temporary, output);
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 长时间读取前先确认输出路径空闲；最终写入仍以 wx 标志为准。 */
export async function assertCliOutputAvailable(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
      return;
    throw error;
  }
  throw new Error("CLI_FILE_EXISTS");
}

/**
 * 读取用户指定的目录用于上传。隐藏文件（含 `.env`、`.git`）不读取并返回名单；
 * 符号链接与特殊文件直接拒绝，避免把目录外的内容带出去。
 */
export async function readCliDirectory(
  root: string,
  limits: { readonly maximumBytes: number; readonly maximumFiles: number },
): Promise<{ files: { path: string; content: Buffer }[]; skipped: string[] }> {
  const files: { path: string; content: Buffer }[] = [];
  const skipped: string[] = [];
  let total = 0;
  async function visit(directory: string, prefix: string) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = `${prefix}${entry.name}`;
      if (entry.name.startsWith(".")) skipped.push(path);
      else if (entry.isDirectory()) await visit(join(directory, entry.name), `${path}/`);
      else if (!entry.isFile()) throw new Error("CLI_FILE_NOT_REGULAR");
      else {
        if (files.length >= limits.maximumFiles) throw new Error("CLI_DIRECTORY_TOO_LARGE");
        const content = await readFile(join(directory, entry.name));
        total += content.byteLength;
        if (total > limits.maximumBytes) throw new Error("CLI_DIRECTORY_TOO_LARGE");
        files.push({ path, content });
      }
    }
  }
  if (!(await lstat(root)).isDirectory()) throw new Error("CLI_DIRECTORY_REQUIRED");
  await visit(root, "");
  return { files, skipped };
}

function cliDirectory(override?: string) {
  return override?.trim() ? resolve(override) : join(homedir(), ".hoox-cli");
}

function credentialName(origin: string) {
  return Buffer.from(origin).toString("base64url");
}

async function requirePrivateCliDirectory(directory: string) {
  const status = await lstat(directory);
  if (!status.isDirectory() || (process.platform !== "win32" && (status.mode & 0o077) !== 0))
    throw new Error("CLI_CREDENTIAL_DIRECTORY_NOT_PRIVATE");
}

async function readPrivateCliFile(
  name: string,
  maximumBytes: number,
  override?: string,
): Promise<string | undefined> {
  const directory = cliDirectory(override);
  const path = join(directory, name);
  try {
    await requirePrivateCliDirectory(directory);
    const status = await lstat(path);
    if (!status.isFile() || (process.platform !== "win32" && (status.mode & 0o077) !== 0))
      throw new Error("CLI_CREDENTIAL_NOT_PRIVATE");
    return await readCliTextFile(path, maximumBytes);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
}

async function writePrivateCliFile(name: string, value: string, override?: string): Promise<void> {
  const directory = cliDirectory(override);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await requirePrivateCliDirectory(directory);
  const temporary = join(directory, `.credential-${randomUUID()}`);
  try {
    await writeCliTextFile(temporary, value);
    await rename(temporary, join(directory, name));
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export function loadCliCredential(origin: string, directory?: string) {
  return readPrivateCliFile(credentialName(origin), 8192, directory);
}

export function storeCliCredential(origin: string, credential: string, directory?: string) {
  return writePrivateCliFile(credentialName(origin), credential, directory);
}

export async function removeCliCredential(origin: string, directory?: string): Promise<void> {
  await unlink(join(cliDirectory(directory), credentialName(origin))).catch((error) => {
    if (error?.code !== "ENOENT") throw error;
  });
}

export function loadCliOrigin(directory?: string) {
  return readPrivateCliFile("active-origin", 512, directory);
}

export function storeCliOrigin(origin: string, directory?: string) {
  return writePrivateCliFile("active-origin", origin, directory);
}
