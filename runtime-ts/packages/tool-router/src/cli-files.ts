import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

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

function cliDirectory() {
  return join(homedir(), ".hoox-cli");
}

function credentialName(origin: string) {
  return Buffer.from(origin).toString("base64url");
}

async function readPrivateCliFile(name: string, maximumBytes: number): Promise<string | undefined> {
  const path = join(cliDirectory(), name);
  try {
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

async function writePrivateCliFile(name: string, value: string): Promise<void> {
  const directory = cliDirectory();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const status = await lstat(directory);
  if (!status.isDirectory() || (process.platform !== "win32" && (status.mode & 0o077) !== 0))
    throw new Error("CLI_CREDENTIAL_DIRECTORY_NOT_PRIVATE");
  const temporary = join(directory, `.credential-${randomUUID()}`);
  try {
    await writeCliTextFile(temporary, value);
    await rename(temporary, join(directory, name));
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export function loadCliCredential(origin: string) {
  return readPrivateCliFile(credentialName(origin), 8192);
}

export function storeCliCredential(origin: string, credential: string) {
  return writePrivateCliFile(credentialName(origin), credential);
}

export function loadCliOrigin() {
  return readPrivateCliFile("active-origin", 512);
}

export function storeCliOrigin(origin: string) {
  return writePrivateCliFile("active-origin", origin);
}
