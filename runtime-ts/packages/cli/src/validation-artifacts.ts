import { createHash } from "node:crypto";
import { CliError } from "./errors.js";

const maximumDownloadBytes = 32 * 1024 * 1024;

export async function readValidationArtifact(response: Response) {
  const length = response.headers.get("content-length");
  const sizeBytes = Number(length);
  const digest = /^sha-256=:([A-Za-z0-9+/]{43}=):$/u.exec(
    response.headers.get("content-digest") ?? "",
  )?.[1];
  if (
    length === null ||
    !/^\d{1,8}$/u.test(length) ||
    sizeBytes > maximumDownloadBytes ||
    digest === undefined ||
    response.body === null
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw new CliError(
      "service",
      "INVALID_ARTIFACT_METADATA",
      "后台没有返回可校验的文件大小和摘要，或文件超过 32 MiB。请在后台运行详情核对交付物。",
    );
  }

  const hash = createHash("sha256");
  const bytes = new Uint8Array(sizeBytes);
  const reader = response.body.getReader();
  let received = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value.byteLength > sizeBytes - received) throw invalidContent();
      bytes.set(chunk.value, received);
      hash.update(chunk.value);
      received += chunk.value.byteLength;
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof CliError) throw error;
    throw new CliError("service", "ARTIFACT_READ_FAILED", "下载中断，请检查网络后重新下载。");
  } finally {
    reader.releaseLock();
  }
  if (received !== sizeBytes || hash.digest("base64") !== digest) throw invalidContent();
  return { bytes, sizeBytes };
}

function invalidContent() {
  return new CliError(
    "service",
    "ARTIFACT_INTEGRITY_MISMATCH",
    "文件大小或摘要校验失败。请重新下载，仍失败时在后台运行详情核对交付物。",
  );
}
