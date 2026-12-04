import { createHash } from "node:crypto";
import { type Sha256Digest, sha256Digest } from "./ids.js";

/** 对象按 UTF-16 码元排序自有可枚举字符串键，忽略值为 undefined 的字段；数组仅编码自有索引。 */
export function canonicalJson(value: unknown): string {
  return encode(value, new WeakSet());
}

function encode(value: unknown, ancestors: WeakSet<object>): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (typeof value !== "object") {
    throw new TypeError("规范 JSON 不接受非有限数字或其他非 JSON 值");
  }
  if (ancestors.has(value)) throw new TypeError("规范 JSON 不接受循环引用");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const items: string[] = [];
      for (let index = 0; index < value.length; index++) {
        if (!Object.hasOwn(value, index)) throw new TypeError("规范 JSON 不接受数组空槽");
        items.push(encode(value[index], ancestors));
      }
      return `[${items.join(",")}]`;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError("规范 JSON 只接受普通对象");
    }
    const fields: string[] = [];
    const object = value as Record<string, unknown>;
    for (const key of Object.keys(object).sort()) {
      const item = object[key];
      if (item !== undefined) fields.push(`${JSON.stringify(key)}:${encode(item, ancestors)}`);
    }
    return `{${fields.join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}

/** SHA-256 的输入是规范 JSON 的 UTF-8 字节。 */
export function digestCanonical(value: unknown): Sha256Digest {
  return sha256Digest(createHash("sha256").update(canonicalJson(value), "utf8").digest("hex"));
}
