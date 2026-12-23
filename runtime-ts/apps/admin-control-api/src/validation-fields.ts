import type { ErrorEnvelope } from "@hoox/protocol";
import { declaredFields, unknownFieldMessage } from "@hoox/protocol";

export function invalidRequestFields(
  error: unknown,
  schema?: Readonly<{ body?: unknown; querystring?: unknown }>,
): NonNullable<ErrorEnvelope["validationErrors"]> {
  if (typeof error !== "object" || error === null) return [];
  if (!("validation" in error) || !Array.isArray(error.validation)) {
    if (
      "code" in error &&
      (error.code === "FST_ERR_CTP_INVALID_JSON_BODY" ||
        error.code === "FST_ERR_CTP_EMPTY_JSON_BODY")
    ) {
      return [{ path: "", code: "INVALID_JSON", message: "请求体须为有效 JSON" }];
    }
    return [];
  }
  const fields = new Map<string, NonNullable<ErrorEnvelope["validationErrors"]>[number]>();
  for (const item of error.validation.slice(0, 100)) {
    if (typeof item?.instancePath !== "string") continue;
    const required =
      item.keyword === "required" && typeof item.params?.missingProperty === "string";
    // 字段名来自调用方输入，只回显可安全放进路径的名称。
    const unknown =
      item.keyword === "additionalProperties" &&
      typeof item.params?.additionalProperty === "string" &&
      /^[A-Za-z0-9_-]{1,64}$/u.test(item.params.additionalProperty)
        ? item.params.additionalProperty
        : undefined;
    const path = required
      ? `${item.instancePath}/${item.params.missingProperty}`
      : unknown !== undefined
        ? `${item.instancePath}/${unknown}`
        : item.instancePath;
    if (
      path !== "" &&
      (path.length > 512 || !/^\/(?:[A-Za-z0-9_-]+\/){0,31}[A-Za-z0-9_-]+$/u.test(path))
    )
      continue;
    const limit = typeof item.params?.limit === "number" ? item.params.limit : undefined;
    const context = "validationContext" in error ? error.validationContext : undefined;
    const message = required
      ? "缺少必填项"
      : unknown !== undefined
        ? unknownFieldMessage(
            unknown,
            declaredFields(
              context === "querystring" ? schema?.querystring : schema?.body,
              item.instancePath,
            ),
          )
        : validationReason(item.keyword, limit);
    if (message === undefined) continue;
    const code = required ? "REQUIRED" : "INVALID_VALUE";
    const key = `${path}:${message}`;
    fields.set(key, { path, code, message });
    if (fields.size === 30) break;
  }
  return [...fields.values()];
}

function validationReason(keyword: unknown, limit?: number): string | undefined {
  switch (keyword) {
    case "additionalProperties":
      return "包含未声明的字段";
    case "type":
      return "字段类型无效";
    case "minimum":
      return `值不能小于 ${limit}`;
    case "maximum":
      return `值不能大于 ${limit}`;
    case "minLength":
    case "maxLength":
      return `字符数${keyword === "minLength" ? "至少" : "最多"}为 ${limit}`;
    case "minItems":
    case "maxItems":
      return `条目数${keyword === "minItems" ? "至少" : "最多"}为 ${limit}`;
    case "anyOf":
    case "oneOf":
      return undefined;
    default:
      return "字段值未通过校验";
  }
}
