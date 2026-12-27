import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { PersistenceError } from "./errors.js";

export const MAX_INLINE_TRAJECTORY_BYTES = 64 * 1024;
const compressionThreshold = 2 * 1024;
const raw = 0;
const zstd = 1;

// 封装为格式字节、12 字节随机数、密文和 16 字节认证标签。格式参与认证，数据库可按格式约束长度。
export class RunTrajectoryCipher {
  readonly #key: Buffer;
  constructor(secret: string) {
    if (Buffer.byteLength(secret) < 32)
      throw new TypeError("MODEL_CREDENTIAL_ENCRYPTION_KEY_TOO_SHORT");
    this.#key = Buffer.from(
      hkdfSync("sha256", secret, "hoox-run-trajectory", "aes-256-gcm-v1", 32),
    );
  }

  encrypt(body: Buffer, identity: Buffer): Buffer {
    if (body.length < 1 || body.length > MAX_INLINE_TRAJECTORY_BYTES)
      throw new PersistenceError("CONSTRAINT_VIOLATION", "运行轨迹正文长度无效");
    const compressed =
      body.length < compressionThreshold
        ? undefined
        : zstdCompressSync(body, { params: { [constants.ZSTD_c_compressionLevel]: 1 } });
    const payload = compressed && compressed.length < body.length ? compressed : body;
    const format = Buffer.from([payload === body ? raw : zstd]);
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, nonce);
    cipher.setAAD(Buffer.concat([identity, format]));
    return Buffer.concat([
      format,
      nonce,
      cipher.update(payload),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
  }

  decrypt(encrypted: Buffer, identity: Buffer, originalSize: number): Buffer {
    const invalid = () => new PersistenceError("CONSTRAINT_VIOLATION", "运行轨迹正文认证失败");
    if (
      !Number.isSafeInteger(originalSize) ||
      originalSize < 1 ||
      originalSize > MAX_INLINE_TRAJECTORY_BYTES ||
      encrypted.length < 30 ||
      encrypted.length > originalSize + 29
    )
      throw invalid();
    try {
      const format = encrypted.subarray(0, 1);
      const decipher = createDecipheriv("aes-256-gcm", this.#key, encrypted.subarray(1, 13), {
        authTagLength: 16,
      });
      decipher.setAAD(Buffer.concat([identity, format]));
      decipher.setAuthTag(encrypted.subarray(-16));
      const payload = Buffer.concat([
        decipher.update(encrypted.subarray(13, -16)),
        decipher.final(),
      ]);
      // 认证通过后才允许解压，同时限制解码窗口和输出，避免异常帧占用过多内存。
      if (format[0] === raw && payload.length === originalSize) return payload;
      if (format[0] === zstd && payload.length < originalSize) {
        const body = zstdDecompressSync(payload, {
          maxOutputLength: originalSize,
          params: { [constants.ZSTD_d_windowLogMax]: 16 },
        });
        if (body.length === originalSize) return body;
      }
    } catch {
      // 不向外传递底层错误和缓冲区。
      throw invalid();
    }
    throw invalid();
  }
}
