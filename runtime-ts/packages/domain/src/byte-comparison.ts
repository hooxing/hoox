import { timingSafeEqual } from "node:crypto";

/** 等长输入按字节做常量时间比较；长度不同直接返回 false，不隐藏长度差异。 */
export function bytesEqualConstantTime(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}
