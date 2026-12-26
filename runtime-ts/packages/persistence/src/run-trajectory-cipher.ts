import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { PersistenceError } from "./errors.js";

// 正文在绑定 SQL 参数前加密，防止慢查询参数和约束错误详情记录明文。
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
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, nonce);
    cipher.setAAD(identity);
    const bytes = cipher.update(body);
    return Buffer.concat([nonce, bytes, cipher.final(), cipher.getAuthTag()]);
  }

  decrypt(encrypted: Buffer, identity: Buffer): Buffer {
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.#key, encrypted.subarray(0, 12), {
        authTagLength: 16,
      });
      decipher.setAAD(identity);
      decipher.setAuthTag(encrypted.subarray(-16));
      return Buffer.concat([decipher.update(encrypted.subarray(12, -16)), decipher.final()]);
    } catch {
      throw new PersistenceError("CONSTRAINT_VIOLATION", "运行轨迹正文认证失败");
    }
  }
}
