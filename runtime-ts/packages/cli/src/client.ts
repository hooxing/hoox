import { CliError, type FieldError } from "./errors.js";
import {
  diagnoseEntryRejection,
  entryRejection,
  gatewayRetryDelays,
  gatewayStatuses,
  retryNotice,
} from "./gateway.js";

const maximumResponseBytes = 6_500_000;
const retryStatuses = new Set([408, 429, 500, 502, 503, 504]);
const base = "/v1/admin/control/agent-definitions";

export function controlOrigin(value: string | undefined): URL {
  try {
    const url = new URL(value ?? "");
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      (url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    )
      throw new Error();
    return url;
  } catch {
    throw new CliError(
      "usage",
      "INVALID_URL",
      "请用 hoox login <后台地址> 选择后台 HTTPS origin（本机可用 HTTP），或设置 HOOX_URL",
    );
  }
}

const fieldErrorMessages = new Map<string, string>([
  ["INVALID", "字段值无效"],
  ["REQUIRED", "缺少必填字段"],
  ["UNKNOWN_FIELD", "包含未知字段"],
  ["TOO_SMALL", "字段值低于允许范围"],
  ["TOO_LARGE", "字段值超过允许范围"],
  ["INVALID_TYPE", "字段类型无效"],
  ["INVALID_FORMAT", "字段格式无效"],
  ["CONFLICT", "字段与当前状态冲突"],
  ["UNKNOWN_SCHEMA_VERSION", "不支持的配置格式版本"],
  ["INVALID_VALUE", "字段值无效"],
  ["YAML_SYNTAX", "YAML 语法无效"],
  ["YAML_DUPLICATE_KEY", "YAML 中存在重复键"],
  ["YAML_ALIAS", "YAML 别名无效"],
  ["YAML_COMPLEXITY_LIMIT", "YAML 结构超过复杂度限制"],
  ["DOCUMENT_TOO_LARGE", "配置文件超过允许大小"],
]);

const knownAgentConfigurationPaths = [
  /^\/(?:schemaVersion|definition|revision)$/u,
  /^\/definition\/id$/u,
  /^\/revision\/(?:versionNotes|content)$/u,
  /^\/revision\/content\/(?:displayName|description|avatarRef|welcomeMessage|suggestedQuestions|operatorInstructions|harnessPrompt|model|tools|skillVersions|includeTenantSkills|sandboxTemplateId|sandboxIdleAction|browserEnabled|memory)$/u,
  /^\/revision\/content\/(?:suggestedQuestions|skillVersions)\/\d+(?:\/(?:skillId|version))?$/u,
  /^\/revision\/content\/(?:model|tools|memory)\/(?:mode|provider|model|toolCallingMode|longTermEnabled|builtinTools|externalTools|clientTools)$/u,
  /^\/revision\/content\/tools\/(?:builtinTools|externalTools|clientTools)\/\d+(?:\/(?:kind|versionId|name|description|inputSchema|waitTimeoutMs))?$/u,
  /^\/revision\/content\/tools\/clientTools\/\d+\/inputSchema\/.+$/u,
];

function knownAgentConfigurationPath(path: string): boolean {
  return knownAgentConfigurationPaths.some((pattern) => pattern.test(path));
}

export function fieldErrors(value: unknown): FieldError[] {
  if (!Array.isArray(value)) return [];
  const result: FieldError[] = [];
  let hiddenField = false;
  for (const item of value.slice(0, 100)) {
    if (!item || typeof item !== "object") continue;
    const error = item as Record<string, unknown>;
    if (typeof error.path !== "string" || typeof error.code !== "string") continue;
    const path = error.path.slice(0, 256);
    if (
      path === "/expectedGeneration" &&
      error.code === "STALE_GENERATION" &&
      typeof error.message === "string" &&
      /^expectedGeneration 已过期，当前 generation 为 \d{1,16}$/u.test(error.message)
    ) {
      result.push({
        path,
        code: error.code,
        message: `${error.message}。用 hoox agent revisions <definitionId> 查看 definition.generation。`,
      });
      continue;
    }
    if (!knownAgentConfigurationPath(path)) {
      hiddenField = true;
      continue;
    }
    const knownMessage = fieldErrorMessages.get(error.code.slice(0, 64));
    result.push({
      path,
      code: knownMessage ? error.code : "INVALID_VALUE",
      message: knownMessage ?? "字段值未通过校验",
    });
  }
  if (hiddenField) {
    result.push({ path: "配置", code: "INVALID_VALUE", message: "另有字段未通过校验" });
  }
  return result;
}

function requestIdOf(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(value) ? value : undefined;
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalidResponse();
  return value as Record<string, unknown>;
}

export function invalidResponse(): never {
  throw new CliError("service", "INVALID_RESPONSE", "后台返回了无效响应");
}

export class ControlClient {
  constructor(
    private readonly origin: URL,
    private readonly token: string,
    private readonly fetcher: typeof fetch,
    private readonly sleep: (milliseconds: number) => Promise<void>,
    private readonly notify: (message: string) => void = () => {},
  ) {}

  async request(
    path: string,
    options: { body?: object; key?: string; yaml?: boolean } = {},
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.token}`,
      accept: options.yaml ? "application/yaml" : "application/json",
    };
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    if (body !== undefined) headers["content-type"] = "application/json";
    if (options.key) headers["idempotency-key"] = options.key;
    // 网关状态按部署重启的时长退避；其他可重试错误沿用三次短重试。
    for (let attempt = 0; attempt <= gatewayRetryDelays.length; attempt += 1) {
      let response: Response;
      let text: string;
      try {
        response = await this.fetcher(new URL(`${base}${path}`, this.origin), {
          method: body === undefined ? "GET" : "POST",
          headers,
          ...(body === undefined ? {} : { body }),
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        });
        if (response.status === 401 || response.status === 403) {
          const enveloped = response.headers.get("content-type")?.includes("json") === true;
          void response.body?.cancel().catch(() => {});
          if (response.status === 401 && !enveloped) {
            const rejection =
              entryRejection[await diagnoseEntryRejection(this.origin, this.token, this.fetcher)];
            throw new CliError(rejection.kind, rejection.code, rejection.message);
          }
          throw new CliError(
            "authentication",
            response.status === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
            response.status === 401
              ? "后台凭据无效、已过期或已撤销。请重新运行 hoox login。"
              : "当前身份无权执行此操作，请运行 hoox auth status 查看权限",
          );
        }
        if (response.status >= 500 || retryStatuses.has(response.status)) {
          let detail: Record<string, unknown> | undefined;
          let requestId: string | undefined;
          const mediaType = response.headers
            .get("content-type")
            ?.split(";", 1)[0]
            ?.trim()
            .toLowerCase();
          if (!mediaType || mediaType === "application/json" || mediaType.endsWith("+json")) {
            try {
              const failed = record(JSON.parse(await readResponse(response)));
              requestId = requestIdOf(failed.requestId);
              detail = record(failed.error);
            } catch {
              // 网关可能没有返回有效信封，保留按 HTTP 状态判断的退路。
            }
          } else {
            void response.body?.cancel().catch(() => {});
          }
          const gateway = gatewayStatuses.has(response.status);
          const delay = gateway ? gatewayRetryDelays[attempt] : 250 * 2 ** attempt;
          if (
            detail?.retryable !== false &&
            retryStatuses.has(response.status) &&
            (gateway ? delay !== undefined : attempt < 2)
          ) {
            if (gateway) this.notify(retryNotice(response.status, attempt));
            await this.sleep(delay as number);
            continue;
          }
          if (detail?.code === "TRANSACTION_OUTCOME_UNKNOWN") {
            throw new CliError(
              "service",
              "TRANSACTION_OUTCOME_UNKNOWN",
              "写入结果未知，请先核对后台草稿，不要直接重复推送",
            );
          }
          throw new CliError(
            "service",
            response.status >= 500 ? "HTTP_ERROR" : `HTTP_${response.status}`,
            detail?.retryable === false || response.status < 500
              ? "后台服务未能完成请求"
              : "后台服务暂时不可用",
            [],
            gateway || requestId
              ? {
                  retryable: gateway ? detail?.retryable !== false : detail?.retryable === true,
                  ...(requestId ? { requestId } : {}),
                }
              : undefined,
          );
        }
        text = await readResponse(response);
      } catch (error) {
        if (error instanceof CliError) throw error;
        if (attempt >= 2)
          throw new CliError(
            "service",
            "NETWORK_ERROR",
            "后台请求失败或超时；未确认 push 结果时请先核对后台草稿，勿直接重复推送",
          );
        await this.sleep(250 * 2 ** attempt);
        continue;
      }
      if (response.ok && options.yaml) {
        if (!response.headers.get("content-type")?.startsWith("application/yaml"))
          invalidResponse();
        if (text.includes(this.token))
          throw new CliError("service", "SENSITIVE_RESPONSE", "后台响应包含敏感凭据，已拒绝输出");
        return text;
      }
      let envelope: Record<string, unknown>;
      try {
        envelope = record(JSON.parse(text));
      } catch {
        return invalidResponse();
      }
      if (!response.ok) {
        const requestId = requestIdOf(envelope.requestId);
        const details = requestId ? { retryable: false, requestId } : undefined;
        if ([400, 404, 409, 422].includes(response.status))
          throw new CliError(
            "validation",
            `HTTP_${response.status}`,
            response.status === 404
              ? "找不到指定的 Agent 或版本。请核对 ID；当前身份看不到的对象也按找不到处理。"
              : "配置校验失败、目标不存在或版本冲突",
            fieldErrors(envelope.validationErrors),
            details,
          );
        throw new CliError(
          "service",
          `HTTP_${response.status}`,
          "后台服务未能完成请求",
          [],
          details,
        );
      }
      return envelope.data ?? invalidResponse();
    }
    return invalidResponse();
  }
}

async function readResponse(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumResponseBytes) {
        await reader.cancel();
        return invalidResponse();
      }
      chunks.push(value);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } finally {
    reader.releaseLock();
  }
}
