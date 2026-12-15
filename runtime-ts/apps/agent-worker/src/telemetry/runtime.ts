import { AsyncLocalStorage } from "node:async_hooks";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  Context,
  Model,
  Models,
  Provider,
} from "@earendil-works/pi-ai";
import {
  type Attributes,
  ROOT_CONTEXT,
  type Span,
  SpanKind,
  SpanStatusCode,
  type Tracer,
  trace,
} from "@opentelemetry/api";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import type { ExecutionScope, RuntimeEventV1, RuntimeMutation } from "../ports.js";
import type { RunPhaseTimingDiagnosticRecord } from "../run-phase-diagnostics.js";
import type { RunStartupTimingDiagnosticRecord } from "../run-startup-diagnostics.js";
import type { RunWorkerResult } from "../run-worker.js";
import type { TelemetryConfiguration } from "./configuration.js";
import {
  CONTENT_MAX_BYTES,
  captureModelInput,
  captureModelOutput,
  encodeContent,
  encodeToolResult,
} from "./content.js";
import { workerObservations } from "./observations.js";
import { createOtlpExporters, EXPORT_TIMEOUT_MS, type TelemetryExporters } from "./otlp.js";

const SERVICE = "hoox-agent-worker";
const MAX_ACTIVE_TOOLS = 128;
const SHUTDOWN_TIMEOUT_MS = 3000;
const sandboxToolErrors = new Set([
  "EXEC_TIMEOUT",
  "EXEC_UNAVAILABLE",
  "READ_UNAVAILABLE",
  "EDIT_UNAVAILABLE",
  "WRITE_UNAVAILABLE",
]);

type Result = "success" | "failure" | "unknown";
type TerminalRun = "succeeded" | "failed" | "cancelled";
type Tool = { span?: Span; args?: string; result?: string; unknown?: true };

interface Attempt {
  readonly id: string;
  readonly span: Span;
  readonly startedAt: number;
  readonly attributes: Attributes;
  readonly tools?: Map<string, Tool>;
  readonly closeModelSpans?: Set<Span>;
  suppressContent?: true;
  terminal?: TerminalRun;
  lastToolSequence: number;
  closed: boolean;
}

export function createWorkerTelemetry(
  configuration: TelemetryConfiguration | undefined,
  exporters?: TelemetryExporters,
): WorkerTelemetry {
  return new WorkerTelemetry(configuration, exporters);
}

export class WorkerTelemetry {
  readonly #attempts = new AsyncLocalStorage<Attempt>();
  readonly #instrumented = new WeakSet<Models>();
  readonly #tracerProvider: TracerProvider;
  readonly #meterProvider: MeterProvider;
  readonly #tracer: Tracer;
  readonly #runCount;
  readonly #runFailures;
  readonly #attemptCount;
  readonly #attemptDuration;
  readonly #modelDuration;
  readonly #firstText;
  readonly #stageDuration;
  readonly #saturation;
  readonly #inputTokens;
  readonly #outputTokens;
  readonly #cacheReadTokens;
  readonly #cacheWriteTokens;
  readonly #unsent;
  readonly contentEnabled: boolean;

  constructor(configuration: TelemetryConfiguration | undefined, exporters?: TelemetryExporters) {
    const resource = resourceFromAttributes({ "service.name": SERVICE });
    const sinks =
      exporters ??
      (configuration === undefined
        ? undefined
        : createOtlpExporters(configuration, (signal, reason, count) => {
            this.#unsent.add(count, {
              signal,
              reason,
              unit: signal === "traces" ? "span" : reason === "rejected" ? "data_point" : "batch",
            });
          }));
    this.#meterProvider = new MeterProvider({
      resource,
      readers:
        sinks === undefined
          ? []
          : [
              new PeriodicExportingMetricReader({
                exporter: sinks.metrics,
                exportIntervalMillis: 15_000,
                exportTimeoutMillis: EXPORT_TIMEOUT_MS + 200,
              }),
            ],
    });
    this.#tracerProvider = new TracerProvider({
      resource,
      sampler: new ParentBasedSampler({
        root: new TraceIdRatioBasedSampler(configuration?.sampleRate ?? 0),
      }),
      spanLimits: { attributeValueLengthLimit: CONTENT_MAX_BYTES },
      spanProcessors:
        sinks === undefined
          ? []
          : [
              new BatchSpanProcessor({
                exporter: sinks.traces,
                maxQueueSize: 1024,
                maxExportBatchSize: 64,
                scheduledDelayMillis: 1000,
                exportTimeoutMillis: EXPORT_TIMEOUT_MS + 200,
                selfObsMeterProvider: this.#meterProvider,
              }),
            ],
    });
    this.#tracer = this.#tracerProvider.getTracer(SERVICE);
    const meter = this.#meterProvider.getMeter(SERVICE);
    this.#runCount = meter.createCounter("hoox.run.completed", { unit: "{run}" });
    this.#runFailures = meter.createCounter("hoox.run.failed", { unit: "{run}" });
    this.#attemptCount = meter.createCounter("hoox.run.attempt.completed", { unit: "{attempt}" });
    this.#attemptDuration = meter.createHistogram("gen_ai.invoke_agent.duration", {
      unit: "s",
      advice: { explicitBucketBoundaries: [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300] },
    });
    this.#modelDuration = meter.createHistogram("gen_ai.client.inference.duration", {
      unit: "s",
      advice: {
        explicitBucketBoundaries: [
          0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92,
        ],
      },
    });
    this.#firstText = meter.createHistogram("hoox.model.first_text.duration", { unit: "s" });
    this.#stageDuration = meter.createHistogram("hoox.run.stage.duration", { unit: "s" });
    this.#saturation = meter.createCounter("hoox.run.saturation", { unit: "{error}" });
    this.#inputTokens = meter.createCounter("gen_ai.client.inference.usage.input_tokens", {
      unit: "{token}",
    });
    this.#outputTokens = meter.createCounter("gen_ai.client.inference.usage.output_tokens", {
      unit: "{token}",
    });
    // 缓存计数器只在 Provider 上报了任意用量时累加（含 0），未上报用量时不产生样本，
    // 使“上报 0”与“未上报”在后端可区分。
    this.#cacheReadTokens = meter.createCounter("gen_ai.client.inference.usage.cache_read_tokens", {
      unit: "{token}",
    });
    this.#cacheWriteTokens = meter.createCounter(
      "gen_ai.client.inference.usage.cache_write_tokens",
      { unit: "{token}" },
    );
    this.#unsent = meter.createCounter("hoox.otel.export.unsent");
    this.contentEnabled = configuration?.contentEnabled === true;
  }

  recordPhase(record: RunPhaseTimingDiagnosticRecord): void {
    this.#recordStage(
      record.context,
      "execution",
      record.phase,
      record.durationMs,
      Date.parse(record.startedAt),
      record.status,
      record.sandboxSource,
    );
  }

  recordStartup(record: RunStartupTimingDiagnosticRecord): void {
    this.#recordStage(
      record.context,
      "startup",
      "total",
      record.totalDurationMs,
      Date.parse(record.observedAt) - record.totalDurationMs,
    );
    for (const span of record.spans)
      this.#recordStage(record.context, "startup", span.phase, span.durationMs);
  }

  #recordStage(
    scope: { readonly runId: string; readonly attemptId: string },
    group: "startup" | "execution",
    phase: string,
    durationMs: number,
    startMs?: number,
    outcome?: string,
    sandboxSource?: RunPhaseTimingDiagnosticRecord["sandboxSource"],
  ): void {
    const attempt = this.#current(scope.attemptId);
    const labels = {
      "hoox.stage.group": group,
      "hoox.stage.name": phase,
      ...(outcome === undefined ? {} : { "hoox.outcome": outcome }),
      ...(sandboxSource === undefined ? {} : { "hoox.sandbox.source": sandboxSource }),
    };
    this.#stageDuration.record(durationMs / 1000, labels);
    attempt?.span.addEvent("hoox.run.stage", {
      ...labels,
      "hoox.duration_ms": durationMs,
      ...(startMs === undefined ? {} : { "hoox.started_at_ms": startMs }),
    });
    if (workerObservations.hasSubscribers)
      workerObservations.publish({
        kind: "stage",
        runId: scope.runId,
        attemptId: scope.attemptId,
        group,
        phase,
        durationMs,
        startMs,
        outcome,
        sandboxSource,
      });
  }

  async runAttempt(
    scope: ExecutionScope,
    id: string,
    execute: () => Promise<RunWorkerResult>,
  ): Promise<RunWorkerResult> {
    const attributes = {
      "hoox.run.id": scope.runId,
      "hoox.attempt.id": id,
      "hoox.thread.id": scope.threadId,
      "hoox.tenant.id": scope.tenantId,
      "gen_ai.conversation.id": scope.threadId,
    };
    const attempt = safely((): Attempt => {
      const span = this.#tracer.startSpan(
        "invoke_agent",
        {
          kind: SpanKind.INTERNAL,
          attributes: {
            ...attributes,
            "gen_ai.operation.name": "invoke_agent",
          },
        },
        ROOT_CONTEXT,
      );
      return {
        id,
        span,
        startedAt: performance.now(),
        attributes,
        ...(span.isRecording() ? { tools: new Map(), closeModelSpans: new Set() } : {}),
        closed: false,
        lastToolSequence: -1,
      };
    });
    if (attempt === undefined) return await execute();
    let result: RunWorkerResult | undefined;
    try {
      result = await this.#attempts.run(attempt, execute);
      return result;
    } finally {
      attempt.closed = true;
      const outcome = attempt.terminal ?? result?.outcome ?? "unknown";
      const category =
        outcome === "succeeded" || outcome === "waiting"
          ? "success"
          : outcome === "failed" || outcome === "cancelled"
            ? "failure"
            : "unknown";
      safely(() => {
        for (const { span } of attempt.tools?.values() ?? []) if (span) finish(span, "unknown");
        attempt.tools?.clear();
        for (const span of attempt.closeModelSpans ?? []) finish(span, "unknown");
        attempt.closeModelSpans?.clear();
        const labels = { "hoox.attempt.outcome": outcome, "hoox.outcome": category };
        attempt.span.setAttributes(labels);
        finish(attempt.span, category);
        this.#attemptCount.add(1, labels);
        this.#attemptDuration.record((performance.now() - attempt.startedAt) / 1000, {
          ...labels,
          "gen_ai.operation.name": "invoke_agent",
          ...(category === "success" ? {} : { "error.type": category }),
        });
        if (attempt.terminal !== undefined) {
          this.#runCount.add(1, { "hoox.run.status": attempt.terminal });
          if (attempt.terminal === "failed") this.#runFailures.add(1);
        }
      });
    }
  }

  recordMutation(
    attemptId: string,
    events: readonly RuntimeEventV1[],
    runStatus: RuntimeMutation["nextRunStatus"],
  ): void {
    const attempt = this.#current(attemptId);
    if (!attempt) return;
    if (runStatus === "succeeded" || runStatus === "failed" || runStatus === "cancelled")
      attempt.terminal = runStatus;
    safely(() => {
      for (const event of events) {
        // 幂等读回仍可确认首次提交；已经观察过的序号不可再次生成 Span。
        if (event.sequence <= attempt.lastToolSequence) continue;
        attempt.lastToolSequence = event.sequence;
        if (
          event.kind === "attempt_state_changed" &&
          event.payload.stage === "finished" &&
          "code" in event.payload &&
          typeof event.payload.code === "string" &&
          event.payload.code.startsWith("SANDBOX_")
        ) {
          this.#saturation.add(1, { "hoox.reason": "sandbox_error" });
          if (workerObservations.hasSubscribers)
            workerObservations.publish({
              kind: "sandbox_error",
              runId: attempt.attributes["hoox.run.id"],
            });
        }
        if (event.kind !== "agent_event") continue;
        const tool = event.payload;
        if (tool.type !== "tool.started" && tool.type !== "tool.completed") continue;
        if (
          tool.type === "tool.completed" &&
          tool.isError &&
          tool.failure !== undefined &&
          sandboxToolErrors.has(tool.failure.code)
        ) {
          this.#saturation.add(1, { "hoox.reason": "sandbox_tool_error" });
          if (workerObservations.hasSubscribers)
            workerObservations.publish({
              kind: "sandbox_tool_error",
              runId: attempt.attributes["hoox.run.id"],
            });
        }
        if (!attempt.tools) continue;
        if (tool.type === "tool.started") {
          const state = this.#tool(attempt, tool.callId);
          if (!state) {
            this.#unsent.add(1, { signal: "traces", reason: "active_tools_full", unit: "span" });
            continue;
          }
          if (state.span) continue;
          state.span = this.#tracer.startSpan(
            `execute_tool ${tool.name}`,
            {
              kind: SpanKind.INTERNAL,
              attributes: {
                ...attempt.attributes,
                "gen_ai.operation.name": "execute_tool",
                "gen_ai.tool.name": tool.name,
                "gen_ai.tool.type": "function",
                "gen_ai.tool.call.id": tool.callId,
              },
            },
            trace.setSpan(ROOT_CONTEXT, attempt.span),
          );
        } else {
          const state = attempt.tools?.get(tool.callId);
          attempt.tools?.delete(tool.callId);
          if (!state?.span) continue;
          if (state.args !== undefined)
            state.span.setAttribute("gen_ai.tool.call.arguments", state.args);
          const outcome = state.unknown === true ? "unknown" : tool.isError ? "failure" : "success";
          if (outcome === "success" && state.result !== undefined)
            state.span.setAttribute("gen_ai.tool.call.result", state.result);
          finish(state.span, outcome);
        }
      }
    });
  }

  markToolUnknown(attemptId: string, callId: string): void {
    const attempt = this.#current(attemptId);
    if (!attempt?.tools) return;
    safely(() => {
      const tool = this.#tool(attempt, callId);
      if (tool !== undefined) tool.unknown = true;
    });
  }

  /** 含客户端工具的调用参数和回执可能带业务秘密；即使部署启用正文遥测，也只导出元数据。 */
  suppressAttemptContent(attemptId: string): void {
    const attempt = this.#current(attemptId);
    if (attempt) attempt.suppressContent = true;
  }

  captureToolBody(attemptId: string, callId: string, kind: "args" | "result", body: unknown): void {
    if (!this.contentEnabled) return;
    const attempt = this.#current(attemptId);
    if (!attempt?.tools || attempt.suppressContent) return;
    safely(() => {
      const tool = this.#tool(attempt, callId);
      if (tool === undefined) return;
      const content = kind === "args" ? encodeContent(body) : encodeToolResult(body);
      if (content !== undefined) tool[kind] = content;
    });
  }

  instrumentModelRuntime(runtime: Models, model: Model<Api>): void {
    if (
      this.#instrumented.has(runtime) ||
      !("setProvider" in runtime) ||
      typeof runtime.setProvider !== "function"
    )
      return;
    const provider = runtime.getProvider(model.provider);
    if (provider === undefined) return;
    // 在绑定可信模型快照之前装饰同一 Provider；认证、路由、参数和返回的流对象保持不变。
    const instrumented: Provider = {
      ...provider,
      stream: (selected, context, options) =>
        this.#observeModel(selected, context, () => provider.stream(selected, context, options)),
      streamSimple: (selected, context, options) =>
        this.#observeModel(selected, context, () =>
          provider.streamSimple(selected, context, options),
        ),
    };
    runtime.setProvider(instrumented);
    this.#instrumented.add(runtime);
  }

  #observeModel(
    model: Model<Api>,
    context: Context,
    invoke: () => AssistantMessageEventStream,
  ): AssistantMessageEventStream {
    const attempt = this.#current();
    if (!attempt) return invoke();
    const startedAt = performance.now();
    let firstTextMs: number | undefined;
    const attributes = {
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": model.provider,
      "gen_ai.request.model": model.id,
    };
    const span = safely(() => {
      const child = attempt.span.isRecording()
        ? this.#tracer.startSpan(
            `chat ${model.id}`,
            {
              kind: SpanKind.CLIENT,
              attributes: { ...attempt.attributes, ...attributes },
            },
            trace.setSpan(ROOT_CONTEXT, attempt.span),
          )
        : undefined;
      if (child !== undefined) {
        attempt.closeModelSpans?.add(child);
        if (this.contentEnabled && !attempt.suppressContent)
          safely(() => captureModelInput(child, context));
      }
      return child;
    });
    const settle = (message?: AssistantMessage, failure?: unknown) => {
      if (attempt.closed) return;
      const outcome: Result =
        message === undefined || message.stopReason === "aborted"
          ? "unknown"
          : message.stopReason === "error" || message.errorMessage
            ? "failure"
            : "success";
      const responseModel = message?.responseModel;
      const labels = {
        ...attributes,
        ...(responseModel === undefined ? {} : { "gen_ai.response.model": responseModel }),
        ...(outcome === "success" ? {} : { "error.type": outcome }),
      };
      const durationMs = performance.now() - startedAt;
      const saturation = modelSaturation(message?.errorMessage ?? failure);
      this.#modelDuration.record(durationMs / 1000, labels);
      if (saturation !== undefined) this.#saturation.add(1, { "hoox.reason": saturation });
      if (firstTextMs !== undefined) {
        this.#firstText.record(firstTextMs / 1000, attributes);
        span?.setAttribute("hoox.model.first_text_ms", firstTextMs);
      }
      if (saturation !== undefined) span?.setAttribute("hoox.reason", saturation);
      if (workerObservations.hasSubscribers)
        workerObservations.publish({
          kind: "model",
          runId: attempt.attributes["hoox.run.id"],
          attemptId: attempt.id,
          startMs: performance.timeOrigin + startedAt,
          durationMs,
          firstTextMs,
          outcome,
          saturation,
        });
      if (message !== undefined) {
        const { usage } = message;
        // Pi 的 input 不含缓存命中与写入，GenAI input_tokens 包含所有输入 Token。
        const input = usage.input + usage.cacheRead + usage.cacheWrite;
        const usageReported = input + usage.output > 0;
        if (usageReported) {
          for (const [type, count] of [
            ["input", input],
            ["output", usage.output],
          ] as const) {
            if (!Number.isSafeInteger(count) || count < 0) continue;
            (type === "input" ? this.#inputTokens : this.#outputTokens).add(count, labels);
            span?.setAttribute(`gen_ai.usage.${type}_tokens`, count);
          }
          for (const [counter, count] of [
            [this.#cacheReadTokens, usage.cacheRead],
            [this.#cacheWriteTokens, usage.cacheWrite],
          ] as const) {
            if (Number.isSafeInteger(count) && count >= 0) counter.add(count, labels);
          }
        }
        const finishReason = message.stopReason === "toolUse" ? "tool_calls" : message.stopReason;
        if (span !== undefined) {
          span.setAttributes({ ...labels, "gen_ai.response.finish_reasons": [finishReason] });
          // 用量已上报时 0 也写出（上报 0）；整条用量缺失时不写，表示未上报。
          if (usageReported) {
            span.setAttribute("gen_ai.usage.cache_read.input_tokens", usage.cacheRead);
            span.setAttribute("gen_ai.usage.cache_write.input_tokens", usage.cacheWrite);
          }
          if (this.contentEnabled && !attempt.suppressContent)
            safely(() => captureModelOutput(span, message, finishReason));
        }
      }
      if (span !== undefined) {
        attempt.closeModelSpans?.delete(span);
        finish(span, outcome);
      }
    };
    let stream: AssistantMessageEventStream;
    try {
      stream = invoke();
    } catch (error) {
      safely(() => settle(undefined, error));
      throw error;
    }
    // Pi 流只有一个消费者。在 Provider 推送解析事件时计时，随后原样转交。
    safely(() => {
      const push = stream.push;
      stream.push = (event: AssistantMessageEvent) => {
        if (firstTextMs === undefined && event.type === "text_delta" && event.delta.length > 0) {
          firstTextMs = performance.now() - startedAt;
          stream.push = push;
        }
        push.call(stream, event);
      };
    });
    safely(
      () =>
        void stream.result().then(
          (message) => safely(() => settle(message)),
          (error) => safely(() => settle(undefined, error)),
        ),
    );
    return stream;
  }

  #current(attemptId?: string): Attempt | undefined {
    const attempt = this.#attempts.getStore();
    return attempt?.closed === false && (attemptId === undefined || attempt.id === attemptId)
      ? attempt
      : undefined;
  }

  #tool(attempt: Attempt, id: string): Tool | undefined {
    const tools = attempt.tools;
    if (!tools) return undefined;
    const existing = tools.get(id);
    if (existing !== undefined) return existing;
    if (tools.size >= MAX_ACTIVE_TOOLS) return undefined;
    const tool = {};
    tools.set(id, tool);
    return tool;
  }

  async flush(): Promise<void> {
    await this.#tracerProvider.forceFlush({ timeoutMillis: SHUTDOWN_TIMEOUT_MS });
    await this.#meterProvider.forceFlush();
  }

  async close(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const shutdown = async () => {
        await this.#tracerProvider.shutdown().catch(() => undefined);
        await this.#meterProvider.shutdown().catch(() => undefined);
      };
      await Promise.race([
        shutdown(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, SHUTDOWN_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}

function finish(span: Span, result: Result): void {
  span.setAttribute("hoox.outcome", result);
  if (result !== "success") {
    span.setAttribute("error.type", result);
    span.setStatus({ code: SpanStatusCode.ERROR });
  }
  span.end();
}

function modelSaturation(error: unknown): "provider_429" | "provider_quota" | undefined {
  const message = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  if (
    /\b(?:insufficient[_ ](?:quota|balance)|quota[_ ]exceeded|resource[_ ]exhausted)\b/iu.test(
      message,
    )
  )
    return "provider_quota";
  if (
    (typeof error === "object" && error !== null && "status" in error && error.status === 429) ||
    /\b429\b|\brate[_ ]limit(?:ed|[_ ]exceeded)?\b|\btoo many requests\b/iu.test(message)
  )
    return "provider_429";
  return undefined;
}

function safely<T>(action: () => T): T | undefined {
  try {
    return action();
  } catch {
    return undefined;
  }
}
