import { ExternalToolSchemaKeywordError } from "@hoox/domain";
import { CliError, type FieldError } from "./errors.js";
import {
  diagnoseEntryRejection,
  entryRejection,
  gatewayRetryDelays,
  gatewayStatuses,
  retryNotice,
} from "./gateway.js";
import { messages } from "./i18n/index.js";

const maximumResponseBytes = 6_500_000;
const retryStatuses = new Set([408, 429, 500, 502, 503, 504]);
const base = "/v1/admin/control/agent-definitions";
/** 汇总被隐藏字段用的占位路径，写入 --json，取值不随语言变化。 */
export const otherFieldsPath = "配置";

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
    throw new CliError("usage", "INVALID_URL", messages().invalidUrl);
  }
}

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
        message: messages().staleGenerationHint(error.message),
      });
      continue;
    }
    if (!knownAgentConfigurationPath(path)) {
      hiddenField = true;
      continue;
    }
    if (
      error.code === "UNSUPPORTED_SCHEMA_KEYWORD" &&
      /^\/revision\/content\/tools\/clientTools\/\d+\/inputSchema$/u.test(path)
    ) {
      const rejected =
        typeof error.message === "string"
          ? /^不支持 ([\w$]+)。/u.exec(error.message)?.[1]
          : undefined;
      const { keyword } = new ExternalToolSchemaKeywordError(rejected ?? "");
      result.push({
        path,
        code: error.code,
        message: messages().unsupportedSchemaKeyword(keyword),
      });
      continue;
    }
    const code = error.code.slice(0, 64);
    const codes: Readonly<Record<string, string>> = messages().fieldCodes;
    const knownMessage = Object.hasOwn(codes, code) ? codes[code] : undefined;
    result.push({
      path,
      code: knownMessage ? error.code : "INVALID_VALUE",
      message: knownMessage ?? messages().fieldRejected,
    });
  }
  if (hiddenField) {
    result.push({
      path: otherFieldsPath,
      code: "INVALID_VALUE",
      message: messages().otherFieldsRejected,
    });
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
  throw new CliError("service", "INVALID_RESPONSE", messages().invalidResponse);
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
            const rejection = entryRejection(
              await diagnoseEntryRejection(this.origin, this.token, this.fetcher),
            );
            throw new CliError(rejection.kind, rejection.code, rejection.message);
          }
          throw new CliError(
            "authentication",
            response.status === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
            response.status === 401 ? messages().unauthorized : messages().forbidden,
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
            throw new CliError("service", "TRANSACTION_OUTCOME_UNKNOWN", messages().outcomeUnknown);
          }
          throw new CliError(
            "service",
            response.status >= 500 ? "HTTP_ERROR" : `HTTP_${response.status}`,
            detail?.retryable === false || response.status < 500
              ? messages().serviceFailed
              : messages().serviceUnavailable,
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
        if (attempt >= 2) throw new CliError("service", "NETWORK_ERROR", messages().requestFailed);
        await this.sleep(250 * 2 ** attempt);
        continue;
      }
      if (response.ok && options.yaml) {
        if (!response.headers.get("content-type")?.startsWith("application/yaml"))
          invalidResponse();
        if (text.includes(this.token))
          throw new CliError("service", "SENSITIVE_RESPONSE", messages().sensitiveResponse);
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
            response.status === 404 ? messages().agentNotFound : messages().validationFailed,
            fieldErrors(envelope.validationErrors),
            details,
          );
        throw new CliError(
          "service",
          `HTTP_${response.status}`,
          messages().serviceFailed,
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
