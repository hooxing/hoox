import { randomBytes } from "node:crypto";
import { Resolver } from "node:dns";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { encodeControlledToolReceipt } from "@hoox/context-policy";
import {
  bindHttpToolRequest,
  canonicalJson,
  digestCanonical,
  type ExternalToolVersion,
  type Sha256Digest,
  validateExternalToolVersion,
} from "@hoox/domain";
import type { AdminHttpTrialResult } from "@hoox/protocol";
import {
  type ClaimedExecutionSnapshot,
  type ConfiguredEvaluationToolCall,
  type ConsumedExternalEffectAuthorization,
  type ExternalEffectPermit,
  type ExternalToolCallContext,
  type ExternalToolEvidence,
  type ExternalToolTransport,
  ExternalToolTransportError,
  type ExternalToolTransportResponse,
  type ValidatedExternalTarget,
} from "@hoox/run-contracts";
import ipaddr from "ipaddr.js";
import { type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import {
  ExternalDeliveryUnknown,
  externalFailure,
  knownExternalFailure,
  responseFailureCode,
} from "./external-tool-failure.js";
import { projectExternalToolResult } from "./external-tool-result.js";
import { createHttpExternalToolTransport } from "./http-external-tool.js";
import { registerRuntimeToolParameters } from "./tool-parameter-schemas.js";

export { externalToolFailure } from "./external-tool-failure.js";

export type ExternalAddressResolver = (hostname: string) => Promise<readonly string[]>;

const maxConcurrentDnsResolutions = 16;
let activeDnsResolutions = 0;

/** 使用可取消的独立 DNS resolver，并限制悬挂解析占用的资源数；配额只在 A/AAAA 回调结束后释放。 */
export function resolveExternalAddresses(
  hostname: string,
  signal?: AbortSignal,
): Promise<readonly string[]> {
  if (activeDnsResolutions >= maxConcurrentDnsResolutions)
    return Promise.reject(new Error("EXTERNAL_DNS_CAPACITY_EXHAUSTED"));
  if (signal?.aborted) return Promise.reject(new Error("EXTERNAL_DNS_CANCELLED"));
  const resolver = new Resolver();
  activeDnsResolutions += 1;
  return new Promise((resolve, reject) => {
    const addresses: string[] = [];
    let remaining = 2;
    let rejected = false;
    const finish = (error?: NodeJS.ErrnoException) => {
      remaining -= 1;
      if (error && error.code !== "ENODATA" && error.code !== "ENOTFOUND" && !rejected) {
        rejected = true;
        reject(error);
      }
      if (remaining !== 0) return;
      signal?.removeEventListener("abort", cancel);
      activeDnsResolutions -= 1;
      if (!rejected) {
        if (signal?.aborted) reject(new Error("EXTERNAL_DNS_CANCELLED"));
        else resolve(Object.freeze(addresses));
      }
    };
    const cancel = () => resolver.cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    for (const resolveFamily of [
      resolver.resolve4.bind(resolver),
      resolver.resolve6.bind(resolver),
    ]) {
      try {
        resolveFamily(hostname, (error, values) => {
          if (values) addresses.push(...values);
          finish(error ?? undefined);
        });
      } catch (error) {
        finish(error instanceof Error ? error : new Error("EXTERNAL_DNS_FAILED"));
      }
    }
  });
}

function canonicalHost(host: string) {
  return host.toLowerCase().replace(/^\[|\]$|\.$/gu, "");
}

function allowedAddress(address: string, allowPrivate: boolean) {
  if (!isIP(address) || address.includes("%")) return false;
  // 映射地址按实际的 IPv4 目标检查。隧道、转换及保留网段不受私网开关影响。
  const ip = ipaddr.process(address);
  if (ip.toString() === "168.63.129.16" || ip.toString() === "fd00:ec2::254") return false;
  const range = ip.range();
  if (range === "private" || range === "uniqueLocal") return allowPrivate;
  return range === "unicast" && (ip.kind() === "ipv4" || ip.match(ipaddr.IPv6.parse("2000::"), 3));
}

async function checkPlatformHosts(
  hostname: string,
  addresses: readonly string[],
  hosts: readonly string[],
  resolve?: ExternalAddressResolver,
) {
  const platform = new Set(hosts.map(canonicalHost).filter(Boolean));
  if (platform.size === 0) return;
  if (platform.has(canonicalHost(hostname))) throw new Error("EXTERNAL_TARGET_REJECTED");
  const destinations = new Set(addresses.map((address) => ipaddr.process(address).toString()));
  for (const host of platform) {
    // 部署端点可能通过 hosts 文件或容器解析，按平台客户端实际使用的系统解析器核对别名。
    const ips = isIP(host)
      ? [host]
      : resolve
        ? await resolve(host)
        : (await lookup(host, { all: true })).map((item) => item.address);
    if (
      !ips.length ||
      ips.some((ip) => {
        const clean = ip.split("%", 1)[0] ?? "";
        return !isIP(clean) || destinations.has(ipaddr.process(clean).toString());
      })
    )
      throw new Error("EXTERNAL_TARGET_REJECTED");
  }
}

export async function validateExternalHttpsTarget(
  input: string,
  options: {
    readonly allowPrivate?: boolean;
    readonly platformHosts?: readonly string[];
    readonly resolve?: ExternalAddressResolver;
    readonly signal?: AbortSignal;
  } = {},
): Promise<ValidatedExternalTarget> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("EXTERNAL_TARGET_INVALID");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
    throw new Error("EXTERNAL_TARGET_REJECTED");
  const hostname = url.hostname.replace(/^\[|\]$/gu, "");
  if (options.signal?.aborted) throw new Error("EXTERNAL_DNS_CANCELLED");
  const addresses = isIP(hostname)
    ? [hostname]
    : await (options.resolve ?? ((host) => resolveExternalAddresses(host, options.signal)))(
        hostname,
      );
  if (options.signal?.aborted) throw new Error("EXTERNAL_DNS_CANCELLED");
  if (
    addresses.length === 0 ||
    addresses.some((address) => !allowedAddress(address, options.allowPrivate === true))
  )
    throw new Error("EXTERNAL_TARGET_REJECTED");
  if (options.platformHosts?.length)
    await checkPlatformHosts(hostname, addresses, options.platformHosts, options.resolve);
  if (options.signal?.aborted) throw new Error("EXTERNAL_DNS_CANCELLED");
  const address = addresses[0];
  if (!address) throw new Error("EXTERNAL_TARGET_REJECTED");
  // Transport must pin one of these checked addresses for the connection and disable redirects.
  return Object.freeze({
    url,
    hostname,
    servername: hostname,
    hostHeader: url.host,
    address,
    addresses: Object.freeze([...addresses]),
  });
}

export function externalToolSchemaToTypeBox(schema: Record<string, unknown>): TSchema {
  const description =
    typeof schema.description === "string" ? { description: schema.description } : {};
  let result: TSchema;
  if (schema.enum) {
    const values = (schema.enum as Array<string | number | boolean>).map((v) => Type.Literal(v));
    const [first, ...rest] = values;
    const nonEmpty = [first ?? Type.Never(), ...rest] as [TSchema, ...TSchema[]];
    result = rest.length === 0 ? nonEmpty[0] : Type.Union(nonEmpty);
  } else
    switch (schema.type) {
      case "object": {
        const required = new Set(schema.required as string[]);
        result = Type.Object(
          Object.fromEntries(
            Object.entries(schema.properties as Record<string, Record<string, unknown>>).map(
              ([k, v]) => [
                k,
                required.has(k)
                  ? externalToolSchemaToTypeBox(v)
                  : Type.Optional(externalToolSchemaToTypeBox(v)),
              ],
            ),
          ) as Record<string, TSchema>,
          { additionalProperties: false, ...description },
        );
        break;
      }
      case "array":
        result = Type.Array(
          externalToolSchemaToTypeBox(schema.items as Record<string, unknown>),
          description,
        );
        break;
      case "string":
        result = Type.String(description);
        break;
      case "number":
        result = Type.Number(description);
        break;
      case "integer":
        result = Type.Integer(description);
        break;
      case "boolean":
        result = Type.Boolean(description);
        break;
      default:
        throw new Error("EXTERNAL_TOOL_SCHEMA_INVALID");
    }
  return result;
}

export interface ExternalToolExecutionPorts {
  readonly warnInterruptedExternalCall?: (version: string, argsDigest: string | null) => boolean;
  readonly allowPrivateAddresses?: boolean;
  readonly platformHosts?: readonly string[];
  readonly runOrigin?: "normal" | "playground" | "evaluation" | "api";
  readonly playgroundMocks?: Readonly<Record<string, unknown>>;
  readonly evaluationToolResponses?: ClaimedExecutionSnapshot["evaluationToolResponses"];
  readonly checkConfiguredEvaluationTool?: (call: ConfiguredEvaluationToolCall) => Promise<void>;
  readonly resolveAddresses?: ExternalAddressResolver;
  readonly persistStarted: (input: {
    readonly callId: string;
    readonly toolName: string;
  }) => Promise<void>;
  /** 预检后领取并消费精确版本的一次性许可；返回后 Router 不再等待其他端口。 */
  readonly authorizeAndConsume: (input: {
    readonly evaluationArguments?: unknown;
    readonly callId: string;
    readonly toolName: string;
    readonly argsDigest: Sha256Digest;
    readonly toolVersionId: string;
  }) => Promise<
    Pick<ConsumedExternalEffectAuthorization, "localGraderCapture"> & {
      readonly permit: Pick<ExternalEffectPermit, "toolVersionId">;
    }
  >;
  readonly transport: ExternalToolTransport;
  readonly getCallContext: (callId: string) => ExternalToolCallContext;
  readonly recordReceipt: (input: {
    readonly callId: string;
    readonly receipt: string;
  }) => Promise<void>;
  /** 请求写出后必须将 Attempt 持久化转入恢复。 */
  readonly requireRecovery: (input: {
    readonly callId: string;
    readonly code: "EXTERNAL_TOOL_RESULT_UNKNOWN";
  }) => Promise<void>;
  readonly maxModelVisibleBytes?: number;
}

export function createExternalToolAgentTool(
  version: ExternalToolVersion,
  ports: ExternalToolExecutionPorts,
  credential?: string,
): AgentTool<TSchema, unknown> {
  const tool = validateExternalToolVersion(version);
  const configured =
    ports.runOrigin === "evaluation"
      ? ports.evaluationToolResponses?.find((entry) => entry.toolName === tool.modelToolName)
      : undefined;
  const parameters = externalToolSchemaToTypeBox(tool.inputSchema as Record<string, unknown>);
  // Pi 预校验失败会跳过 execute，丢失受控回执并回显原参。让路由在授权前按发布的完整约束校验。
  registerRuntimeToolParameters(parameters, Type.Object({}, { additionalProperties: true }));
  let resultUnknown = false;
  return {
    name: tool.modelToolName,
    label: tool.modelToolName,
    description: tool.description,
    parameters,
    execute: async (callId: string, rawArgs: unknown, signal?: AbortSignal) => {
      if (resultUnknown) throw new Error("EXTERNAL_TOOL_RESULT_UNKNOWN");
      const receipt = (outcome: "succeeded" | "failed") =>
        encodeControlledToolReceipt(tool.modelToolName, outcome);
      if (!validateExternalToolArguments(tool, rawArgs)) {
        await ports.persistStarted({ callId, toolName: tool.modelToolName });
        await ports.recordReceipt({ callId, receipt: receipt("failed") });
        return {
          content: [
            { type: "text", text: externalFailure("EXTERNAL_TOOL_INVALID_ARGUMENTS").message },
          ],
          details: { error: "EXTERNAL_TOOL_INVALID_ARGUMENTS" },
        };
      }
      const args = rawArgs;
      const mockKey = [tool.toolVersionId, tool.modelToolName].find(
        (key) =>
          ports.runOrigin === "playground" && Object.hasOwn(ports.playgroundMocks ?? {}, key),
      );
      if (mockKey !== undefined) {
        await ports.persistStarted({ callId, toolName: tool.modelToolName });
        await ports.recordReceipt({
          callId,
          receipt: encodeControlledToolReceipt(tool.modelToolName, "succeeded", "playground_mock"),
        });
        const mockValue = ports.playgroundMocks?.[mockKey];
        return {
          content: [{ type: "text", text: `[Playground Mock] ${canonicalJson(mockValue)}` }],
          details: { executionMode: "mock", mockResult: mockValue },
        };
      }
      const argsDigest = digestCanonical(args);
      const failed = async (
        code: "PLAYGROUND_MOCK_NOT_CONFIGURED" | ExternalToolTransportError["safeCode"],
        httpStatus?: number,
      ) => {
        await ports.recordReceipt({ callId, receipt: receipt("failed") });
        return {
          content: [
            {
              type: "text" as const,
              text:
                code === "PLAYGROUND_MOCK_NOT_CONFIGURED"
                  ? "外部工具调用未完成。"
                  : externalFailure(code, httpStatus).message,
            },
          ],
          details: { error: code, ...(httpStatus === undefined ? {} : { httpStatus }) },
        };
      };
      const finishResponse = async (response: ExternalToolTransportResponse) => {
        const result = projectExternalToolResult(
          tool,
          credential,
          response,
          ports.maxModelVisibleBytes,
        );
        await ports.recordReceipt({
          callId,
          receipt: receipt(response.rejectedStatus === undefined ? "succeeded" : "failed"),
        });
        return response.rejectedStatus === undefined
          ? result
          : {
              ...result,
              details: {
                ...result.details,
                error: responseFailureCode(response.rejectedStatus),
                httpStatus: response.rejectedStatus,
              },
            };
      };
      if (ports.runOrigin === "playground") {
        await ports.persistStarted({ callId, toolName: tool.modelToolName });
        return failed("PLAYGROUND_MOCK_NOT_CONFIGURED");
      }
      if (configured !== undefined) {
        await ports.persistStarted({ callId, toolName: tool.modelToolName });
        const body = Buffer.from(configured.body);
        try {
          if (
            ports.checkConfiguredEvaluationTool === undefined ||
            body.byteLength > tool.maxResponseBytes
          )
            throw new Error("EXTERNAL_EFFECT_NOT_AUTHORIZED");
          await ports.checkConfiguredEvaluationTool({
            callId,
            toolName: tool.modelToolName,
            toolVersionId: tool.toolVersionId,
            evaluationArguments: args,
          });
        } catch (error) {
          await ports.recordReceipt({ callId, receipt: receipt("failed") });
          throw error;
        }
        const { status } = configured;
        const rejected = status < 200 || status >= 300;
        if (tool.source === "http" && rejected && (status < 400 || tool.resultPolicy !== "content"))
          return failed(responseFailureCode(status), status);
        return finishResponse({
          body,
          contentType:
            tool.source === "http" && isJsonText(configured.body)
              ? "application/json"
              : "text/plain",
          ...(rejected ? { rejectedStatus: status } : {}),
        });
      }
      let invocation: Parameters<ExternalToolTransport["invoke"]>[0];
      try {
        await ports.persistStarted({ callId, toolName: tool.modelToolName });
        if (
          tool.sideEffect !== "read_only" &&
          ports.warnInterruptedExternalCall?.(tool.toolVersionId, tool.httpSpec ? null : argsDigest)
        ) {
          await ports.recordReceipt({ callId, receipt: receipt("failed") });
          return {
            content: [
              {
                type: "text",
                text: tool.httpSpec
                  ? "上次写入的结果未知，本次任务已暂停该工具版本的所有写入。请先用只读工具核实。"
                  : "上次写入的结果未知，本次任务不会再次发送这笔写入。请先用只读工具核实。若无法核实，请在最终回复中如实说明哪一笔需要用户到业务系统确认。请继续完成其余部分。",
              },
            ],
            details: { error: "EXTERNAL_TOOL_CHECK_PREVIOUS_RESULT" },
          };
        }
        // 总超时从 DNS 预检开始计算，Transport 共用同一绝对截止时间。
        const deadlineAt = Date.now() + tool.timeoutMs;
        const target = await withDeadline(
          validateExternalHttpsTarget(tool.endpoint, {
            ...(ports.platformHosts ? { platformHosts: ports.platformHosts } : {}),
            ...(signal ? { signal } : {}),
            ...(ports.allowPrivateAddresses === undefined
              ? {}
              : { allowPrivate: ports.allowPrivateAddresses }),
            ...(ports.resolveAddresses === undefined ? {} : { resolve: ports.resolveAddresses }),
          }),
          deadlineAt,
        );
        invocation = {
          tool,
          target,
          arguments: args,
          callContext: ports.getCallContext(callId),
          ...(tool.httpMethod === undefined ? {} : { method: tool.httpMethod }),
          ...(credential === undefined ? {} : { credential }),
          idempotencyKey: callId,
          timeoutMs: tool.timeoutMs,
          deadlineAt,
          maxResponseBytes: tool.maxResponseBytes,
          redirect: "error",
          ...(signal === undefined ? {} : { signal }),
        };
      } catch (error) {
        return failed(
          error instanceof ExternalToolTransportError
            ? error.safeCode
            : "EXTERNAL_TOOL_UNAVAILABLE",
        );
      }
      // 发包许可由 Worker 在此一次性领取。消费失败由 Worker 分类，不能变成可继续的模型结果。
      let consumed: Awaited<ReturnType<ExternalToolExecutionPorts["authorizeAndConsume"]>>;
      try {
        consumed = await ports.authorizeAndConsume({
          ...(ports.runOrigin === "evaluation" ? { evaluationArguments: args } : {}),
          callId,
          toolName: tool.modelToolName,
          toolVersionId: tool.toolVersionId,
          argsDigest,
        });
        if (consumed?.permit?.toolVersionId !== tool.toolVersionId)
          throw new Error("EXTERNAL_EFFECT_NOT_AUTHORIZED");
      } catch (error) {
        await ports.recordReceipt({ callId, receipt: receipt("failed") });
        throw error;
      }
      try {
        const capture = consumed.localGraderCapture;
        let response: Awaited<ReturnType<ExternalToolTransport["invoke"]>>;
        if (capture === undefined) {
          response = await ports.transport.invoke(invocation);
        } else {
          let evidence: ExternalToolEvidence | "incomplete" | null | undefined;
          try {
            response = await ports.transport.invoke({
              ...invocation,
              idempotencyKey: capture.idempotencyKey,
              captureEvidence: (value) => {
                evidence = value;
              },
            });
          } catch (error) {
            if (!knownExternalFailure(tool, error)) resultUnknown = true;
            if (
              evidence === undefined &&
              error instanceof ExternalToolTransportError &&
              error.disposition === "not_sent"
            )
              evidence = null;
            throw error;
          } finally {
            // 写入缺失由读取端对照已消费许可识别，工具成败仍按实际传输结算。
            await capture
              .record(evidence === undefined ? "incomplete" : evidence)
              .catch(() => undefined);
          }
        }
        if (response.body.byteLength > tool.maxResponseBytes)
          throw new ExternalDeliveryUnknown("EXTERNAL_TOOL_RESPONSE_LIMIT");
        return await finishResponse(response);
      } catch (error) {
        const reason = knownExternalFailure(tool, error);
        if (reason) return failed(reason.safeCode, reason.httpStatus);
        resultUnknown = true;
        try {
          await ports.requireRecovery({ callId, code: "EXTERNAL_TOOL_RESULT_UNKNOWN" });
        } catch {
          throw new Error("EXTERNAL_TOOL_RECOVERY_UNAVAILABLE");
        }
        throw new Error("EXTERNAL_TOOL_RESULT_UNKNOWN");
      }
    },
  };
}

function isJsonText(body: string): boolean {
  try {
    JSON.parse(body);
    return true;
  } catch {
    return false;
  }
}

/** DNS 预检超过整次调用截止时间时以未写出失败结束；底层解析无法取消，但不再等待其结果。 */
async function withDeadline<T>(promise: Promise<T>, deadlineAt: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ExternalToolTransportError("not_sent", "EXTERNAL_TOOL_TIMEOUT")),
          Math.max(0, deadlineAt - Date.now()),
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function validateExternalToolArguments(
  tool: ExternalToolVersion,
  value: unknown,
): value is Record<string, unknown> {
  if (tool.httpSpec) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    try {
      bindHttpToolRequest(tool.endpoint, tool.httpSpec, value as Record<string, unknown>);
    } catch {
      return false;
    }
  }
  return Value.Check(
    externalToolSchemaToTypeBox(tool.inputSchema as Record<string, unknown>),
    value,
  );
}
/** 网页试用复用正式请求的目标、签名和结果处理。临时上下文和随机根只在本次调用内有效。 */
export async function runHttpToolTrial(
  input: {
    target: ValidatedExternalTarget;
    deadlineAt: number;
    tool: ExternalToolVersion;
    credential?: string;
    trialId: string;
    arguments: Readonly<Record<string, unknown>>;
  },
  transport?: ExternalToolTransport,
): Promise<Omit<AdminHttpTrialResult, "durationMs">> {
  const { tool, credential, trialId, target, deadlineAt } = input;
  if (target.url.origin !== tool.endpoint)
    return { status: "blocked", failure: { code: "EXTERNAL_TOOL_UNAVAILABLE" } };
  if (Date.now() >= deadlineAt)
    return { status: "unavailable", failure: { code: "EXTERNAL_TOOL_TIMEOUT" } };
  if (!tool.httpSpec || !validateExternalToolArguments(tool, input.arguments))
    return { status: "unavailable", failure: { code: "EXTERNAL_TOOL_INVALID_ARGUMENTS" } };
  try {
    const response = await (
      transport ?? createHttpExternalToolTransport({ identityRootKey: randomBytes(32) })
    ).invoke({
      tool,
      ...(credential === undefined ? {} : { credential }),
      arguments: input.arguments,
      method: tool.httpSpec.method,
      target,
      timeoutMs: tool.timeoutMs,
      maxResponseBytes: tool.maxResponseBytes,
      deadlineAt,
      redirect: "error",
      idempotencyKey: trialId,
      callContext: { tenantId: trialId, threadId: trialId, runId: trialId },
    });
    if (response.body.byteLength > tool.maxResponseBytes)
      throw new ExternalDeliveryUnknown("EXTERNAL_TOOL_RESPONSE_LIMIT");
    const result = projectExternalToolResult(tool, credential, response);
    if (response.rejectedStatus !== undefined) {
      return {
        status: "rejected",
        failure: {
          code: responseFailureCode(response.rejectedStatus),
          httpStatus: response.rejectedStatus,
        },
        ...("withheld" in result.details
          ? {}
          : { content: result.content[0]?.text ?? "", truncated: result.details.truncated }),
      };
    }
    if ("withheld" in result.details) return { status: "withheld" };
    return {
      status: "success",
      content: result.content[0]?.text ?? "",
      truncated: result.details.truncated,
    };
  } catch (error) {
    const reason = knownExternalFailure(tool, error);
    if (reason)
      return {
        status: reason.disposition === "not_sent" ? "unavailable" : "rejected",
        failure: {
          code: reason.safeCode,
          ...(reason.httpStatus === undefined ? {} : { httpStatus: reason.httpStatus }),
        },
      };
    return { status: "unknown", failure: { code: "EXTERNAL_TOOL_RESULT_UNKNOWN" } };
  }
}
export function checkHttpToolTarget(
  endpoint: string,
  timeoutMs: number,
  policy: Parameters<typeof validateExternalHttpsTarget>[1],
) {
  return withDeadline(
    validateExternalHttpsTarget(endpoint, { ...policy, signal: AbortSignal.timeout(timeoutMs) }),
    Date.now() + timeoutMs,
  );
}
