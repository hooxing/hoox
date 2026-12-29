import { type Operations, routes } from "./admin-openapi.generated.js";
import { HooxError } from "./errors.js";

type Operation = keyof Operations;
export function adminQueryFields(operation: Operation): readonly string[] {
  return routes[operation].queryFields;
}
type Values = Record<string, string | number | boolean>;

type InputField<Key extends string, Value> = [Value] extends [never]
  ? { [K in Key]?: never }
  : Record<string, never> extends Value
    ? { [K in Key]?: Value }
    : { [K in Key]: Value };

type AdminRequest<Key extends Operation> = InputField<"path", Operations[Key]["path"]> &
  InputField<"query", Operations[Key]["query"]> &
  InputField<"headers", Operations[Key]["headers"]> &
  InputField<"body", Operations[Key]["body"]> & { signal?: AbortSignal };

interface AdminClientOptions {
  baseUrl: string;
  runtimeBaseUrl?: string;
  token: string;
  fetch?: typeof globalThis.fetch;
}

function baseUrl(value: string): string {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
  )
    throw new HooxError("管理 API 地址必须使用 HTTPS，本机回环地址可使用 HTTP", "INVALID_URL");
  return url.href.replace(/\/$/u, "");
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function invalidFields(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).flatMap((item) => {
    const field = record(item);
    if (
      !field ||
      typeof field.path !== "string" ||
      typeof field.code !== "string" ||
      typeof field.message !== "string" ||
      !field.message.length ||
      field.message.length > 500 ||
      /[\p{Cc}\p{Cf}]/u.test(field.message) ||
      field.path.length > 512 ||
      (field.path !== "" && !/^\/(?:[A-Za-z0-9_-]+\/){0,31}[A-Za-z0-9_-]+$/u.test(field.path)) ||
      !/^[A-Z][A-Z_0-9]{1,63}$/u.test(field.code)
    )
      return [];
    return [{ path: field.path, code: field.code, message: field.message }];
  });
}

export class HooxAdminClient {
  constructor(private readonly options: AdminClientOptions) {}

  async request<Key extends Operation>(
    operation: Key,
    input: AdminRequest<Key>,
  ): Promise<Operations[Key]["response"]> {
    const route = routes[operation];
    const path = route.path.replace(/\{([^}]+)\}/gu, (_, parameter: string) => {
      const value = (input.path as Values | undefined)?.[parameter];
      if (typeof value !== "string" || value === "" || value === "." || value === "..")
        throw new HooxError("请求缺少有效路径参数", "INVALID_REQUEST");
      return encodeURIComponent(value);
    });
    const adminBaseUrl = baseUrl(this.options.baseUrl);
    const origin =
      route.owner === "runtime"
        ? baseUrl(this.options.runtimeBaseUrl ?? `${adminBaseUrl}/api`)
        : adminBaseUrl;
    const url = new URL(`${origin}${path}`);
    for (const [key, value] of Object.entries(input.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers = new Headers(input.headers as Record<string, string> | undefined);
    headers.set("accept", route.accept);
    if (!("anonymous" in route)) headers.set("authorization", `Bearer ${this.options.token}`);
    if (input.body !== undefined) headers.set("content-type", "application/json");
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(url, {
        method: route.method,
        headers,
        redirect: "error",
        ...(input.signal === undefined ? {} : { signal: input.signal }),
        ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      });
    } catch {
      throw new HooxError("管理 API 请求未完成，请先核对写入结果", "NETWORK_ERROR");
    }
    if (response.ok && route.accept === "application/yaml") {
      if (!response.headers.get("content-type")?.startsWith("application/yaml"))
        throw new HooxError("管理 API 返回了无效响应", "INVALID_RESPONSE", response.status);
      return (await response.text()) as Operations[Key]["response"];
    }
    if (response.ok && route.accept === "application/octet-stream") {
      if (response.headers.get("content-type") !== route.accept) {
        await response.body?.cancel().catch(() => undefined);
        throw new HooxError("管理 API 返回了无效响应", "INVALID_RESPONSE", response.status);
      }
      return response as Operations[Key]["response"];
    }
    const envelope = record(await response.json().catch(() => undefined));
    if (!response.ok) {
      const error = record(envelope?.error);
      const failure = new HooxError(
        "管理 API 未能完成请求",
        typeof error?.code === "string" && /^[A-Z][A-Z_0-9]{1,63}$/u.test(error.code)
          ? error.code
          : `HTTP_${response.status}`,
        response.status,
        typeof envelope?.requestId === "string" &&
          /^[A-Za-z0-9_-]{1,128}$/u.test(envelope.requestId)
          ? envelope.requestId
          : undefined,
        error?.retryable === true,
      );
      const message = error?.message;
      const exposesMessage =
        (operation === "getEvaluationLocalGraderEvidence" && response.status === 403) ||
        ((operation === "createAgent" || operation === "saveAgentRevision") &&
          response.status === 400 &&
          typeof message === "string" &&
          /^content\.tools\.clientTools\[\d+\]\.inputSchema /u.test(message));
      const serverMessage =
        exposesMessage &&
        typeof message === "string" &&
        message.length > 0 &&
        message.length <= 500 &&
        !/[\p{Cc}\p{Cf}]/u.test(message)
          ? message
          : undefined;
      throw Object.assign(failure, {
        fields: invalidFields(envelope?.validationErrors),
        ...(serverMessage === undefined ? {} : { serverMessage }),
      });
    }
    if (
      envelope?.version !== "v1" ||
      typeof envelope.requestId !== "string" ||
      !("data" in envelope)
    )
      throw new HooxError("管理 API 返回了无效响应", "INVALID_RESPONSE", response.status);
    return envelope as Operations[Key]["response"];
  }
}
