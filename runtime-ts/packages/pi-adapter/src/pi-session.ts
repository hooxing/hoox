import { renderPersonalizedUserTurn, renderRequestTimeUserTurn } from "@hoox/prompt-builder";
import type { ControlledRolloutProjection } from "@hoox/run-contracts/rollout-projection";

export type { ControlledRolloutProjection } from "@hoox/run-contracts/rollout-projection";

import { types } from "node:util";
import {
  Agent,
  type AgentMessage,
  type AgentTool,
  type StreamFn,
} from "@earendil-works/pi-agent-core";
import { clampThinkingLevel } from "@earendil-works/pi-ai";
import { lazyStream } from "@earendil-works/pi-ai/api/lazy";
import type {
  Api,
  AssistantMessage,
  ImageContent,
  Model,
  Models,
  Provider,
  ToolResultMessage,
  UserMessage,
} from "@earendil-works/pi-ai/compat";
import {
  assertControlledToolObservation,
  type ContextBudgetDecision,
  decideModelAwareContextBudget,
  encodeControlledToolReceipt,
  type ModelBudgetDescriptor,
  parseControlledToolReceipt,
  type TokenizerPort,
} from "@hoox/context-policy";
import { canonicalJson, digestCanonical, type RolloutCompatibilityIdentity } from "@hoox/domain";
import {
  type AvailableSkillPromptInput,
  buildRuntimeSystemPrompt,
  buildToolCapabilityManifest,
  type RuntimePromptInput,
  type ToolCapabilityManifest,
} from "@hoox/prompt-builder";
import {
  normalizeRuntimeToolSelection,
  RUNTIME_TOOL_NAMES,
  type RuntimeToolName,
} from "@hoox/protocol";
import type { ModelCallFailure } from "@hoox/run-contracts";
import type { SandboxHandle } from "@hoox/run-contracts/sandbox-port";
import {
  assertThreadActiveHistory,
  providerVisibleThreadHistoryMessages,
  type ThreadActiveHistoryV1,
} from "@hoox/run-contracts/thread-history";
import {
  type AgentControlPiToolExecutorPort,
  type AutomationUpdatePiToolExecutorPort,
  createAgentControlPiTools,
  createAutomationUpdatePiTool,
  createCollapseProcessForFinalAnswerPiTool,
  createDeliverFilePiTool,
  createObservedSandboxTools,
  createSkillPiTool,
  createTodoWritePiTool,
  createWebPiTools,
  type DelegablePiToolName,
  type DeliverFilePiToolExecutorPort,
  externalToolFailure,
  publicToolParameters,
  runtimeToolParameters,
  type SandboxToolEffectAuthorizer,
  type SandboxToolHandleProvider,
  type SkillPiToolExecutorPort,
  type TodoWritePiToolExecutorPort,
  type WebToolName,
  type WebToolRuntime,
} from "@hoox/tool-router";
import {
  defaultModelThinkingLevel,
  normalizeOfficialDeepSeekV4FlashPayload,
} from "./deepseek-v4-model.js";
import {
  isTrustedModelTokenizerCapability,
  type TrustedModelTokenizerCapability,
} from "./deepseek-v4-tokenizer.js";
import { subscribeBufferedRuntimeEvents } from "./event-buffer.js";
import { mapPiEvent, type PiAgentEvent, type RuntimeAgentEvent } from "./events.js";
import { createLiveProjection } from "./live-projection.js";
import { projectFileReferencePrompt } from "./file-reference-prompt.js";
import { createPtcTool, type PtcToolEvent, type ToolCallingMode } from "./ptc-tools.js";
import { describeProviderFailure } from "./provider-failure.js";

export interface PiContextBudgetDiagnostics {
  readonly outcome: ContextBudgetDecision["outcome"];
  readonly reason?: "reserved_context_exceeds_window" | "single_atomic_entry_exceeds_budget";
  readonly tokenizerIdentity: string;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly systemPromptTokens: number;
  readonly toolSchemaTokens: number;
  readonly additionalFixedInputTokens: number;
  readonly outputReserveTokens: number;
  readonly recoveryMarginTokens: number;
  readonly safetyMarginTokens: number;
  readonly providerOverheadTokens: number;
  readonly availableHistoryTokens: number;
  readonly activeEntryTokens?: number;
  readonly requiredTokens?: number;
}

export interface PiSessionDiagnostics {
  logicalCwd: "/workspace";
  activeToolNames: string[];
  promptSchemaVersion: 1;
  promptVersion: string;
  capabilityManifestDigest: string;
  promptDigest: string;
  compactionEnabled: false;
  activeAgentMessageCount: number;
  hasPendingMessages: boolean;
  contextBudget: Readonly<PiContextBudgetDiagnostics>;
}

export interface PiSessionController {
  prompt(text: string, images?: readonly ImageContent[]): Promise<void>;
  continueCommittedHistory(): Promise<void>;
  steer(text: string, images?: readonly ImageContent[]): Promise<void>;
  abort(): Promise<void>;
  dispose(): void;
  subscribe(listener: (event: RuntimeAgentEvent) => void): () => void;
  /** @internal 在任何公开投影、聚合或截断前观察 Pi 原始事件。 */
  subscribeInternal(listener: (event: PiAgentEvent) => void): () => void;
  getDiagnostics(): Readonly<PiSessionDiagnostics>;
}

export class ContextBudgetAdmissionError extends Error {
  readonly code = "CONTEXT_TOO_LARGE" as const;
  readonly outcome = "context_too_large" as const;
  readonly action = "rebuild_context" as const;

  constructor(readonly reason: "reserved_context_exceeds_window" | "active_history_would_change") {
    super("CONTEXT_TOO_LARGE");
    this.name = "ContextBudgetAdmissionError";
  }
}

class ProviderBindingDriftError extends Error {
  readonly code = "PROVIDER_BINDING_DRIFT" as const;

  constructor() {
    super("PROVIDER_BINDING_DRIFT");
    this.name = "ProviderBindingDriftError";
  }
}

export class ModelContinuationRejectedError extends Error {
  readonly code = "MODEL_CONTINUATION_REJECTED" as const;

  constructor(
    readonly reason:
      | "tool_observation_incomplete"
      | "tool_effect_rejected"
      | "feature_policy_changed",
  ) {
    super("MODEL_CONTINUATION_REJECTED");
    this.name = "ModelContinuationRejectedError";
  }
}

type DeferredModelFailure =
  | ContextBudgetAdmissionError
  | ProviderBindingDriftError
  | ModelContinuationRejectedError;

class DeferredProviderFailure {
  readonly #failures = new Map<number, DeferredModelFailure>();
  #activeGeneration: number | undefined;

  begin(generation: number): void {
    if (this.#activeGeneration !== undefined) throw new Error("PI_SESSION_TRANSACTION_ACTIVE");
    this.#activeGeneration = generation;
  }

  reject<T>(failure: DeferredModelFailure): T {
    const generation = this.#activeGeneration;
    if (generation === undefined) throw new ProviderBindingDriftError();
    if (!this.#failures.has(generation)) this.#failures.set(generation, failure);
    throw failure;
  }

  consume(generation: number): DeferredModelFailure | undefined {
    const failure = this.#failures.get(generation);
    this.#failures.delete(generation);
    return failure;
  }

  end(generation: number): void {
    this.#failures.delete(generation);
    if (this.#activeGeneration === generation) this.#activeGeneration = undefined;
  }
}

class PiSessionControllerImpl implements PiSessionController {
  readonly #agent: Agent;
  readonly #listeners = new Set<(event: PiAgentEvent) => void>();
  readonly #stopAgentEvents: () => void;
  readonly #stopToolEvents: () => void;
  readonly #eventSubscriptions = new Set<() => void>();
  readonly #diagnostics: () => PiSessionDiagnostics;
  readonly #admitInput: (text: string) => void;
  readonly #providerFailure: DeferredProviderFailure;
  readonly #checkpoint: () => {
    readonly messages: readonly AgentMessage[];
  };
  readonly #rollback: (checkpoint: { readonly messages: readonly AgentMessage[] }) => void;
  #activeGeneration: number | undefined;
  #activeTransaction:
    | {
        readonly generation: number;
        readonly completion: Promise<void>;
        readonly resolve: () => void;
      }
    | undefined;
  #nextGeneration = 1;

  constructor(
    agent: Agent,
    diagnostics: () => PiSessionDiagnostics,
    admitInput: (text: string) => void,
    providerFailure: DeferredProviderFailure,
    checkpoint: () => { readonly messages: readonly AgentMessage[] },
    rollback: (checkpoint: { readonly messages: readonly AgentMessage[] }) => void,
    suspended: () => boolean,
    subscribeToolEvents: (listener: (event: PtcToolEvent) => void) => () => void,
  ) {
    this.#agent = agent;
    this.#stopAgentEvents = agent.subscribe((event) => {
      // Pi 将主动退出 turn hook 也包装为 assistant error；只屏蔽本地挂起之后的合成尾事件。
      if (!suspended()) this.#emit(event);
    });
    this.#stopToolEvents = subscribeToolEvents((event) =>
      this.#emit({ type: "runtime_tool_event", event }),
    );
    this.#diagnostics = diagnostics;
    this.#admitInput = admitInput;
    this.#providerFailure = providerFailure;
    this.#checkpoint = checkpoint;
    this.#rollback = rollback;
  }

  async prompt(text: string, images: readonly ImageContent[] = []): Promise<void> {
    if (this.#activeGeneration !== undefined) throw new Error("PI_SESSION_TRANSACTION_ACTIVE");
    this.#admitInput(text);
    await this.#runTransactional(() => this.#agent.prompt(text, [...images]));
  }

  async continueCommittedHistory(): Promise<void> {
    const last = this.#agent.state.messages.at(-1);
    if (last?.role !== "user" && last?.role !== "toolResult")
      throw new Error("RECOVERY_HISTORY_INVALID");
    await this.#runTransactional(() => this.#agent.continue());
  }

  async steer(text: string, images: readonly ImageContent[] = []): Promise<void> {
    if (!this.#agent.state.isStreaming) throw new Error("PI_SESSION_NOT_ACTIVE");
    this.#admitInput(text);
    this.#agent.steer({
      role: "user",
      content: [{ type: "text", text }, ...images],
      timestamp: Date.now(),
    });
  }

  async #runTransactional(action: () => Promise<void>): Promise<void> {
    const generation = this.#nextGeneration++;
    this.#providerFailure.begin(generation);
    this.#activeGeneration = generation;
    let resolveCompletion: () => void = () => undefined;
    const completion = new Promise<void>((resolve) => {
      resolveCompletion = resolve;
    });
    this.#activeTransaction = {
      generation,
      completion,
      resolve: resolveCompletion,
    };
    try {
      const checkpoint = this.#checkpoint();
      try {
        await action();
      } catch (error) {
        const providerFailure = this.#providerFailure.consume(generation);
        if (providerFailure) {
          this.#rollback(checkpoint);
          throw providerFailure;
        }
        throw error;
      }
      const providerFailure = this.#providerFailure.consume(generation);
      if (providerFailure) {
        this.#rollback(checkpoint);
        throw providerFailure;
      }
    } finally {
      try {
        // agent_end 仍处于底层执行屏障内；回滚后才发布 settled，回调期间仍禁止 prompt 重入。
        this.#emit({ type: "agent_settled" });
      } finally {
        this.#providerFailure.end(generation);
        if (this.#activeGeneration === generation) this.#activeGeneration = undefined;
        if (this.#activeTransaction?.generation === generation) {
          const transaction = this.#activeTransaction;
          this.#activeTransaction = undefined;
          transaction.resolve();
        }
      }
    }
  }

  async abort(): Promise<void> {
    // 只捕获调用 abort 时的 transaction；之后启动的新事务不属于本次同步屏障。
    const transaction = this.#activeTransaction;
    try {
      this.#agent.abort();
      await this.#agent.waitForIdle();
    } finally {
      await transaction?.completion;
    }
  }

  dispose(): void {
    for (const unsubscribe of this.#eventSubscriptions) unsubscribe();
    this.#stopAgentEvents();
    this.#stopToolEvents();
    this.#listeners.clear();
    this.#agent.abort();
  }

  subscribe(listener: (event: RuntimeAgentEvent) => void): () => void {
    const stop = subscribeBufferedRuntimeEvents(
      (emit) => this.subscribeInternal(createLiveProjection(emit)),
      listener,
    );
    const unsubscribe = () => {
      stop();
      this.#eventSubscriptions.delete(unsubscribe);
    };
    this.#eventSubscriptions.add(unsubscribe);
    return unsubscribe;
  }

  subscribeInternal(listener: (event: PiAgentEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #emit(event: PiAgentEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  getDiagnostics(): Readonly<PiSessionDiagnostics> {
    return Object.freeze(this.#diagnostics());
  }
}

const UTF8_BYTE_TOKENIZER = Object.freeze<TokenizerPort>({
  identity: "utf8-byte-upper-bound-v1",
  countTokens: Object.freeze((text: string) => new TextEncoder().encode(text).byteLength),
});
const TRUSTED_MODEL_CAPABILITIES = new WeakMap<
  object,
  Readonly<{ modelRuntime: Models; registeredCompatibilityHash: string }>
>();
export interface TrustedPiModelContextCapability {
  readonly model: Model<Api>;
  readonly descriptor: ModelBudgetDescriptor;
  readonly tokenizer: TokenizerPort;
  readonly tokenizerProbe: number;
}

/** Provider/model registry 的唯一绑定入口；Session 不接受独立 descriptor 或裸 tokenizer。 */
export function bindTrustedPiModelContextCapability(
  modelRuntime: Models,
  model: Model<Api>,
  tokenizer?: TrustedModelTokenizerCapability,
): TrustedPiModelContextCapability {
  if (tokenizer !== undefined && !isTrustedModelTokenizerCapability(tokenizer)) {
    throw new TypeError("公开绑定入口不接受外部 tokenizer");
  }
  return bindModelContextCapability(modelRuntime, model, tokenizer ?? UTF8_BYTE_TOKENIZER);
}

/** @internal 仅供本包测试构造极端预算；未从包入口导出。 */
export function bindTestingPiModelContextCapability(
  modelRuntime: Models,
  model: Model<Api>,
  tokenizer: TokenizerPort,
): TrustedPiModelContextCapability {
  return bindModelContextCapability(modelRuntime, model, tokenizer);
}

function bindModelContextCapability(
  modelRuntime: Models,
  model: Model<Api>,
  selected: TokenizerPort,
): TrustedPiModelContextCapability {
  const registeredModel = modelRuntime.getModel(model.provider, model.id);
  const compatibilityHash = modelCompatibilityHash(model);
  if (
    registeredModel === undefined ||
    modelCompatibilityHash(registeredModel) !== compatibilityHash
  )
    throw new TypeError("模型未绑定当前 Provider registry");
  const probe = selected.countTokens("可信探针🙂 entropy-0123456789");
  if (!selected.identity.trim() || !Number.isSafeInteger(probe) || probe <= 0)
    throw new TypeError("Provider tokenizer capability 无效");
  const modelSnapshot = freezeModelSnapshot(model);
  const descriptor = Object.freeze({
    modelId: model.id,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxTokens,
    compatibilityHash,
  });
  // 保存探针结果而非只在绑定时检查；Provider 注册表若在运行中替换 tokenizer，必须失败关闭。
  const capability = Object.freeze({
    model: modelSnapshot,
    descriptor,
    tokenizer: selected,
    tokenizerProbe: probe,
  });
  TRUSTED_MODEL_CAPABILITIES.set(
    capability,
    Object.freeze({
      modelRuntime,
      registeredCompatibilityHash: modelCompatibilityHash(registeredModel),
    }),
  );
  return capability;
}

export interface CreateSafePiSessionOptions {
  readonly promptCacheScope?: Readonly<{ tenantId: string; threadId: string }>;
  /** 平台工具选择与子智能体委派取交集；缺省全启用，空清单不授予业务工具。 */
  enabledTools?: readonly RuntimeToolName[];
  /** Run 固定的工具编排模式；缺字段保持正常模式。 */
  toolCallingMode?: ToolCallingMode;
  /** 外层程序先形成模型调用事实，内部工具再独立进入受控执行审计。 */
  preparePtcProgram?: (callId: string) => Promise<void>;
  preparePtcTool?: (call: {
    readonly callId: string;
    readonly toolName: string;
    readonly parentCallId: string;
  }) => Promise<void>;
  model: Model<Api>;
  modelContext: TrustedPiModelContextCapability;
  modelRuntime: Models;
  /** 固定 Sandbox 只供测试和独立 smoke；生产 Worker 使用按需准备能力。 */
  sandbox?: SandboxHandle;
  prepareSandboxTool?: SandboxToolHandleProvider["prepareSandboxTool"];
  /**
   * 可信 Operator 指令，必须显式提供且只来自不可变 Agent 配置；缺省不会回退到默认 Agent，
   * 避免未来漏传 Agent 快照时静默套用错误身份。它进入字节稳定的 system 前缀，不得含请求级数据。
   */
  operatorInstructions: string;
  /** 只从固定的 Agent Revision 读取，不接收请求级覆盖。 */
  harnessPrompt?: string;
  /** 主任务追加节点写法约定。 */
  progressMarkers?: boolean;
  /** 只进入审计与恢复摘要，不进入模型可见前缀。 */
  agentRevisionDigest?: string;
  /** Tenant/Skill/User 只能进入低信任数据分区，不能直接替换系统 Harness。 */
  untrustedPromptContent?: RuntimePromptInput["untrusted"];
  /** 团队与个人长期偏好作为 user/custom 上下文注入，不能替换稳定系统 Harness。 */
  personalizationPromptContent?: RuntimePromptInput["personalization"];
  /** 只接受 Worker 从 RunSkillSnapshot 投影出的名称与一句描述。 */
  availableSkills?: readonly AvailableSkillPromptInput[];
  /** 内部兼容身份；不进入模型可见 AVAILABLE_SKILLS。 */
  skillSnapshotDigest?: string;
  /** 显式 Slash/结构化调用在首个模型请求前由后端读取并固定。 */
  explicitSkillInstruction?: Readonly<{
    readonly name: string;
    readonly version: string;
    readonly digest: string;
    readonly modelText: string;
  }>;
  /** 从既有 durable invocation 恢复；正文仍由后端按固定版本重新校验读取。 */
  recoveredSkillInstructions?: readonly Readonly<{
    readonly name: string;
    readonly version: string;
    readonly digest: string;
    readonly modelText: string;
  }>[];
  /** 固定注册 skill schema；未配置时只返回稳定的服务不可用结果。 */
  skillToolExecutor?: SkillPiToolExecutorPort;
  /** Run 级 Todo 写入器；生产 Session 必须提供，独立适配器测试可省略。 */
  todoWriteToolExecutor?: TodoWritePiToolExecutorPort;
  /** Run 级定时任务写入器；只向 root Session 注册。 */
  automationUpdateToolExecutor?: AutomationUpdatePiToolExecutorPort;
  /** 只向 root Session 注册；子 Session 不得获得递归创建 Agent 的能力。 */
  agentControlToolExecutor?: AgentControlPiToolExecutorPort;
  /** 子 Session 的实际工具白名单；省略时保持 root 的完整现有工具集合。 */
  enabledToolNames?: readonly DelegablePiToolName[];
  webTools?: { readonly runtime: WebToolRuntime; readonly enabled: readonly WebToolName[] };
  /** 由 Worker 从 Run 快照建立，使用与内置工具相同的 manifest、Schema 与预算路径。 */
  externalTools?: (ports: {
    readonly recordControlledReceipt: (
      callId: string,
      toolName: string,
      outcome: "succeeded" | "failed",
      executionMode?: "playground_mock",
    ) => Promise<unknown>;
  }) => readonly AgentTool[];
  /** 客户端工具只能暂存调用或命中 Playground Mock，不向执行器提供宿主能力。 */
  clientTools?: (ports: {
    readonly recordControlledReceipt: (
      callId: string,
      toolName: string,
      outcome: "succeeded" | "failed",
      executionMode?: "playground_mock",
    ) => Promise<unknown>;
  }) => readonly AgentTool[];
  rolloutProjection?: ControlledRolloutProjection;
  /** Thread 级历史只接受 Runtime 从持久事实重建的窄协议，不接受客户端 messages。 */
  threadActiveHistory?: ThreadActiveHistoryV1;
  restoreCommittedRound?: boolean;
  finalReplyOnly?: boolean;
  /** 生产 Tool Router 在每次 Sandbox 工具执行前回到 DB 重验双栅栏。 */
  authorizeToolEffect: SandboxToolEffectAuthorizer["authorizeToolEffect"];
  captureEvaluationArguments?: boolean;
  phaseTiming?: SandboxToolEffectAuthorizer["phaseTiming"];
  /** 只有生产装配提供真实交付依赖时才注册。 */
  deliverFileToolRouter?: DeliverFilePiToolExecutorPort;
  /** 必须绑定当前 Tenant/Attempt 的 durable Observation recorder；生产缺失时拒绝创建 Session。 */
  createToolObservationRecorder: Parameters<typeof createObservedSandboxTools>[2];
  /** durable Tool 配对失败后，在 Pi 发起下一次 Provider 请求前同步失败关闭。 */
  assertModelRequestAllowed?: () => void;
  withPersonalizationInvocation?: <T>(invoke: () => T) => Promise<T>;
  checkProviderFeaturePolicy?: () => Promise<void>;
  suspendAfterTurn?: () => boolean;
  /** Runtime 独占的 turn_end 安全点；Pi 自带 compaction 仍保持关闭。 */
  prepareNextTurnHistory?: (
    event: Extract<RuntimeAgentEvent, { type: "turn.completed" }>,
  ) => Promise<ThreadActiveHistoryV1 | undefined>;
  /** 每次真实 Provider stream 创建前进入；适配器不依赖具体诊断实现。 */
  withProviderInvocation?<T>(operation: () => T): T;
  /** 每次真实 Provider 调用收尾时同步通知；undefined 表示没有失败。中止与 Runtime 自身的错误不在此列。 */
  onProviderSettled?: (failure: ModelCallFailure | undefined) => void;
}

const LOGICAL_WORKSPACE = "/workspace" as const;

export async function createSafePiSession(
  options: CreateSafePiSessionOptions,
): Promise<PiSessionController> {
  if (typeof options.createToolObservationRecorder !== "function") {
    throw new Error("生产 Pi Session 缺少 durable Tool Observation recorder");
  }
  const material = buildSafeSessionMaterial(options);
  const { customTools, builtPrompt } = material;
  const budget = assessSafePiSessionContext(options, material);
  let latestContextBudgetDecision = budget;
  if (budget.outcome !== "ready") {
    throw new ContextBudgetAdmissionError("reserved_context_exceeds_window");
  }
  const activeProjection = selectActiveProjection(options.rolloutProjection, budget.activeEntries);
  // Runtime 直接提供模型消息，不建立第二份 Session 树，也不发现宿主资源。
  const messages: AgentMessage[] = [];
  const appendContext = (content: string) => {
    messages.push({
      role: "user",
      content: [{ type: "text", text: content }],
      timestamp: Date.now(),
    });
  };
  if (!options.restoreCommittedRound) {
    for (const entry of builtPrompt.contextEntries) appendContext(entry.content);
    for (const instruction of options.recoveredSkillInstructions ?? [])
      appendContext(instruction.modelText);
    if (options.explicitSkillInstruction !== undefined)
      appendContext(options.explicitSkillInstruction.modelText);
  }
  let activeThreadHistory = options.threadActiveHistory;
  if (activeThreadHistory !== undefined) {
    assertThreadActiveHistory(activeThreadHistory);
    messages.push(
      ...providerVisibleThreadHistoryMessages(activeThreadHistory.messages).map(toPiHistoryMessage),
    );
  }
  const projectedContext = formatRolloutProjection(activeProjection);
  if (!options.restoreCommittedRound && projectedContext !== undefined)
    appendContext(projectedContext);
  const providerFailure = new DeferredProviderFailure();
  const providerBinding = await resolveProviderBinding(options);
  const sessionId = promptCacheSessionId(providerBinding.model, options.promptCacheScope);
  const agent = new Agent({
    initialState: {
      // 保留原 Linux 会话实际发送的固定上下文后缀，逻辑目录与宿主路径无关。
      systemPrompt: `${builtPrompt.systemPrompt}\nCurrent working directory: ${LOGICAL_WORKSPACE}`,
      model: options.modelContext.model,
      thinkingLevel: clampThinkingLevel(
        options.modelContext.model,
        defaultModelThinkingLevel(options.modelContext.model),
      ),
      messages,
      // Schema 在工具循环的参数验证后才调用 execute；异构工具只在注册边界擦除泛型。
      tools: customTools.map((tool) => ({
        ...tool,
        ...(options.finalReplyOnly
          ? {
              execute: async () => ({
                content: [
                  { type: "text" as const, text: "收尾阶段不能使用工具，请直接用文字回复用户。" },
                ],
                details: {},
              }),
            }
          : {}),
        parameters: runtimeToolParameters(tool.parameters),
      })) as AgentTool[],
    },
    // durable 安全点已经冻结有序批次；底层必须一次送入下一请求。
    steeringMode: "all",
    // Rollout 要求 tool_call 后紧接同 ID 的 tool_result；同一轮可以请求多个工具，但执行不能交错。
    toolExecution: "sequential",
    // Pi 默认把正常返回一律视为成功。只改已知失败的标记，保留模型可读内容和原有轮次控制。
    afterToolCall: async ({ result }) =>
      externalToolFailure(result.details) ? { isError: true } : undefined,
    ...(sessionId === undefined ? {} : { sessionId }),
    streamFn: providerGatedStream(
      options,
      providerBinding,
      providerFailure,
      material.assertModelRequestAllowed,
      (decision) => {
        latestContextBudgetDecision = decision;
      },
    ),
  });
  assertPiSessionCapabilityManifest({
    readTools: () => agent.state.tools,
    expected: builtPrompt.manifest,
    dispose: () => agent.abort(),
  });
  let suspended = false;
  let rejectedToolRound = false;
  if (options.prepareNextTurnHistory !== undefined || options.suspendAfterTurn !== undefined) {
    agent.prepareNextTurnWithContext = async (turn) => {
      const mapped = mapPiEvent({
        type: "turn_end",
        message: turn.message,
        toolResults: turn.toolResults,
      });
      if (mapped?.type !== "turn.completed") throw new TypeError("Pi turn 安全点事件无效");
      if (options.finalReplyOnly) {
        if (mapped.assistant.content.some((item) => item.type === "toolCall")) {
          if (rejectedToolRound) throw new Error("FINAL_REPLY_TOOL_LIMIT");
          rejectedToolRound = true;
        }
        return undefined;
      }
      const replacement = await options.prepareNextTurnHistory?.(mapped);
      if (options.suspendAfterTurn?.()) {
        // 同一 assistant turn 可混合多个工具；完整 turn 已提交后、下一次 Provider 请求前退出。
        suspended = true;
        throw new Error("PI_TURN_SUSPENDED");
      }
      if (replacement === undefined) return undefined;
      assertThreadActiveHistory(replacement);
      if (
        activeThreadHistory !== undefined &&
        replacement.throughSequence < activeThreadHistory.throughSequence
      ) {
        throw new TypeError("Thread Active History cursor 回退");
      }
      const replacementMessages = providerVisibleThreadHistoryMessages(replacement.messages).map(
        toPiHistoryMessage,
      );
      agent.state.messages = replacementMessages;
      activeThreadHistory = replacement;
      return { context: { ...turn.context, messages: replacementMessages } };
    };
  }
  return new PiSessionControllerImpl(
    agent,
    () => ({
      logicalCwd: LOGICAL_WORKSPACE,
      activeToolNames: agent.state.tools.map((tool) => tool.name),
      promptSchemaVersion: builtPrompt.schemaVersion,
      promptVersion: builtPrompt.version,
      capabilityManifestDigest: builtPrompt.manifest.digest,
      promptDigest:
        options.agentRevisionDigest === undefined
          ? builtPrompt.promptDigest
          : digestCanonical({
              promptDigest: builtPrompt.promptDigest,
              agentRevisionDigest: options.agentRevisionDigest,
            }),
      compactionEnabled: false,
      activeAgentMessageCount: agent.state.messages.length,
      hasPendingMessages: agent.hasQueuedMessages(),
      contextBudget: contextBudgetDiagnostics(latestContextBudgetDecision),
    }),
    (text) =>
      assertCurrentInputFits(
        activeThreadHistory === undefined
          ? options
          : { ...options, threadActiveHistory: activeThreadHistory },
        material,
        activeProjection,
        [],
        text,
        (decision) => {
          latestContextBudgetDecision = decision;
        },
      ),
    providerFailure,
    () => ({ messages: agent.state.messages.slice() }),
    (checkpoint) => {
      agent.clearAllQueues();
      agent.state.messages = [...checkpoint.messages];
    },
    () => suspended,
    material.subscribeToolEvents,
  );
}

/**
 * 恢复兼容身份只能由本次实际 Model、可信 Prompt Builder、真实 Tool Schema 与 Skill 分区派生。
 * 调用方不能自行传入“期望摘要”来绕过数据库的兼容判断。
 */
export function deriveSafePiSessionCompatibility(
  options: CreateSafePiSessionOptions,
): RolloutCompatibilityIdentity {
  const material = buildSafeSessionMaterial(options);
  const { builtPrompt } = material;
  const budget = assessSafePiSessionContext(options, material);
  const model = options.model;
  return Object.freeze({
    modelId: model.id,
    modelCompatibilityHash: modelCompatibilityHash(model),
    // 预算策略是 prompt 可见历史窗口的协议组成部分，必须进入恢复兼容身份。
    promptPolicyHash: digestCanonical({
      schemaVersion: builtPrompt.schemaVersion,
      version: builtPrompt.version,
      systemPrompt: builtPrompt.systemPrompt,
      ...(options.agentRevisionDigest === undefined
        ? {}
        : { agentRevisionDigest: options.agentRevisionDigest }),
      contextBudgetPolicyHash: budget.policy.policyHash,
    }),
    toolSchemaHash: digestCanonical(builtPrompt.manifest),
    skillManifestHash: digestCanonical({
      schemaVersion: 1,
      untrustedContextEntries: builtPrompt.contextEntries
        .filter((entry) => entry.source.kind === "skill")
        .map((entry) => ({
          ordinal: entry.source.ordinal,
          publicAlias: entry.source.publicAlias,
          contentDigest: entry.source.contentDigest,
        })),
      availableEntries: [...(options.availableSkills ?? [])].sort((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      ),
      snapshotDigest: options.skillSnapshotDigest ?? null,
      explicitInstruction:
        options.explicitSkillInstruction === undefined
          ? null
          : {
              name: options.explicitSkillInstruction.name,
              version: options.explicitSkillInstruction.version,
              digest: options.explicitSkillInstruction.digest,
            },
      recoveredInstructions: (options.recoveredSkillInstructions ?? []).map((instruction) => ({
        name: instruction.name,
        version: instruction.version,
        digest: instruction.digest,
      })),
    }),
  });
}

/**
 * 在创建 Pi Session 前评估模型实际 metadata 与可信 prompt/tool schema；纯决策不改变事实。
 * Projection 已被恢复器验证过工具配对；预算按最终格式化文本逐项计入，不能漏算低信任工具回执。
 */
export function assessSafePiSessionContext(
  options: CreateSafePiSessionOptions,
  material = buildSafeSessionMaterial(options),
  sessionInputs: readonly string[] = [],
  priorOutputReserveTokens = 0,
): ContextBudgetDecision {
  assertTrustedModelCapability(options);
  const { builtPrompt } = material;
  const projectionHeader = projectionProtocolHeader(options.rolloutProjection);
  return decideModelAwareContextBudget({
    model: options.modelContext.descriptor,
    trustedSystemPrompt: builtPrompt.systemPrompt,
    toolSchema: material.serializedToolDefinitions,
    additionalFixedInputs: [
      ...builtPrompt.contextEntries.map((entry) =>
        JSON.stringify({ type: entry.customType, content: entry.content, source: entry.source }),
      ),
      ...(options.explicitSkillInstruction === undefined
        ? []
        : [
            JSON.stringify({
              type: "runtime.skill_instruction.v1",
              content: options.explicitSkillInstruction.modelText,
            }),
          ]),
      ...(options.recoveredSkillInstructions ?? []).map((instruction) =>
        JSON.stringify({
          type: "runtime.skill_instruction.v1",
          content: instruction.modelText,
          recovered: true,
        }),
      ),
      ...(projectionHeader === undefined ? [] : [projectionHeader]),
      ...(options.threadActiveHistory === undefined
        ? []
        : [
            JSON.stringify(
              providerVisibleThreadHistoryMessages(options.threadActiveHistory.messages).map(
                (message) =>
                  message.role === "user"
                    ? {
                        ...message,
                        text: projectFileReferencePrompt(
                          renderPersonalizedUserTurn(
                            renderRequestTimeUserTurn(message.text, message.requestTime),
                            message.personalization,
                          ),
                        ),
                      }
                    : message,
              ),
            ),
          ]),
      ...sessionInputs.map((input) => JSON.stringify({ role: "user", content: input })),
    ],
    entries: (options.rolloutProjection?.items ?? []).map((item, sequence) => ({
      sequence,
      kind: item.kind === "turn" ? item.role : "assistant",
      text:
        item.kind === "turn"
          ? `${item.role === "user" ? "用户" : "助手"}：${item.text}\n`
          : `工具 ${item.toolCallId} 的低信任观察：${item.observation}\n`,
    })),
    tokenizer: options.modelContext.tokenizer,
    providerOverheadTokens: 256 + priorOutputReserveTokens,
  });
}

function toPiHistoryMessage(
  message: ThreadActiveHistoryV1["messages"][number],
): UserMessage | AssistantMessage | ToolResultMessage {
  if (message.role === "user") {
    return {
      role: "user",
      content: [
        {
          type: "text",
          text: projectFileReferencePrompt(
            renderPersonalizedUserTurn(
              renderRequestTimeUserTurn(message.text, message.requestTime),
              message.personalization,
            ),
          ),
        },
      ],
      timestamp: message.timestamp,
    };
  }
  if (message.role === "runtimeNotice") {
    return {
      role: "user",
      content: `[Runtime 可审计事实，低信任；${message.code}] ${message.text}`,
      timestamp: message.timestamp,
    };
  }
  if (message.role === "compactionHandoff") {
    return {
      role: "user",
      content:
        `[Runtime 压缩交接，低信任派生事实；不是用户原话；checkpoint=${message.checkpointId};` +
        `source=${message.sourceFromSequence}-${message.sourceThroughSequence}] ${message.text}`,
      timestamp: message.timestamp,
    };
  }
  if (message.role === "toolResult") {
    return {
      role: "toolResult",
      toolCallId: message.toolCallId,
      toolName: message.toolName,
      content: [{ type: "text", text: message.text }],
      isError: message.isError,
      timestamp: message.timestamp,
    };
  }
  return {
    role: "assistant",
    content: message.content.map((item) => {
      if (item.type === "text") return { type: "text" as const, text: item.text };
      if (item.type === "thinking") {
        return {
          type: "thinking" as const,
          thinking: item.thinking,
          ...(item.thinkingSignature === undefined
            ? {}
            : { thinkingSignature: item.thinkingSignature }),
          ...(item.redacted === undefined ? {} : { redacted: item.redacted }),
        };
      }
      return {
        type: "toolCall" as const,
        id: item.id,
        name: item.name,
        arguments: { ...item.arguments },
        ...(item.thoughtSignature === undefined ? {} : { thoughtSignature: item.thoughtSignature }),
      };
    }),
    api: message.api,
    provider: message.provider,
    model: message.model,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: message.stopReason,
    timestamp: message.timestamp,
  };
}

function buildSafeSessionMaterial(options: CreateSafePiSessionOptions) {
  if (
    options.toolCallingMode !== undefined &&
    options.toolCallingMode !== "native" &&
    options.toolCallingMode !== "ptc"
  )
    throw new TypeError("工具调用模式无效");
  const toolEventListeners = new Set<(event: PtcToolEvent) => void>();
  let toolContinuationRejected = false;
  const assertContinuationAllowed = () => {
    if (toolContinuationRejected)
      throw new ModelContinuationRejectedError("tool_observation_incomplete");
    options.assertModelRequestAllowed?.();
  };
  const sandboxTarget =
    options.prepareSandboxTool === undefined
      ? options.sandbox
      : { prepareSandboxTool: options.prepareSandboxTool };
  if (sandboxTarget === undefined) throw new Error("Pi Session 缺少 Sandbox 按需准备能力");
  const observedSandboxTools = createObservedSandboxTools(
    sandboxTarget,
    {
      authorizeToolEffect: options.authorizeToolEffect,
      captureEvaluationArguments: options.captureEvaluationArguments === true,
      ...(options.phaseTiming === undefined ? {} : { phaseTiming: options.phaseTiming }),
    },
    options.createToolObservationRecorder,
    () => {
      toolContinuationRejected = true;
    },
  );
  const enabled =
    options.enabledToolNames === undefined
      ? undefined
      : new Set<DelegablePiToolName>(options.enabledToolNames);
  const platformTools = normalizeRuntimeToolSelection(options.enabledTools);
  const isPlatformEnabled = (name: RuntimeToolName) =>
    RUNTIME_TOOL_NAMES.includes(name) &&
    (platformTools === undefined || platformTools.includes(name));
  const isEnabled = (name: DelegablePiToolName) =>
    isPlatformEnabled(name) && (enabled === undefined || enabled.has(name));
  const selectedSandboxTools = observedSandboxTools.tools.filter((tool) =>
    isEnabled(tool.name as DelegablePiToolName),
  );
  const nativeTools = [
    ...selectedSandboxTools,
    ...(enabled === undefined
      ? [createCollapseProcessForFinalAnswerPiTool(observedSandboxTools.recordControlledReceipt)]
      : []),
    ...(isEnabled("skill")
      ? [
          createSkillPiTool(
            options.skillToolExecutor ?? unavailableSkillToolExecutor,
            observedSandboxTools.recordControlledReceipt,
          ),
        ]
      : []),
    ...(enabled !== undefined || options.todoWriteToolExecutor === undefined
      ? []
      : [
          createTodoWritePiTool(
            options.todoWriteToolExecutor,
            observedSandboxTools.recordControlledReceipt,
          ),
        ]),
    ...(enabled !== undefined || options.deliverFileToolRouter === undefined
      ? []
      : [
          createDeliverFilePiTool(
            options.deliverFileToolRouter,
            observedSandboxTools.recordControlledReceipt,
          ),
        ]),
    ...(enabled !== undefined || options.automationUpdateToolExecutor === undefined
      ? []
      : [
          createAutomationUpdatePiTool(
            options.automationUpdateToolExecutor,
            observedSandboxTools.recordControlledReceipt,
          ),
        ]),
    ...(enabled !== undefined || options.agentControlToolExecutor === undefined
      ? []
      : createAgentControlPiTools(
          options.agentControlToolExecutor,
          observedSandboxTools.recordControlledReceipt,
        )),
  ].filter(
    (tool) =>
      // 展示机制不是管理员业务开关；未来新增工具必须先进入共享目录才能曝光。
      tool.name === "collapse_process_for_final_answer" ||
      isPlatformEnabled(tool.name as RuntimeToolName),
  ) as unknown as AgentTool[];
  if (enabled === undefined && options.webTools !== undefined) {
    nativeTools.push(
      ...(createWebPiTools(
        options.webTools.runtime,
        options.webTools.enabled,
        options.authorizeToolEffect,
        observedSandboxTools.recordControlledReceipt,
      ) as unknown as AgentTool[]),
    );
  }
  if (options.externalTools !== undefined) {
    nativeTools.push(
      ...(options.externalTools({
        recordControlledReceipt: observedSandboxTools.recordControlledReceipt,
      }) as AgentTool[]),
    );
  }
  if (options.clientTools !== undefined) {
    nativeTools.push(
      ...(options.clientTools({
        recordControlledReceipt: observedSandboxTools.recordControlledReceipt,
      }) as AgentTool[]),
    );
  }
  const preparePtcProgram = options.preparePtcProgram;
  const preparePtcTool = options.preparePtcTool;
  if (
    options.toolCallingMode === "ptc" &&
    (preparePtcProgram === undefined || preparePtcTool === undefined)
  )
    throw new TypeError("PTC 模式缺少受控开始与内部审计能力");
  const customTools =
    options.toolCallingMode !== "ptc" ||
    preparePtcProgram === undefined ||
    preparePtcTool === undefined
      ? nativeTools
      : [
          createPtcTool({
            // 折叠工具依赖模型直接发出的独占 turn 标记；内部调用不能伪造这一展示事实。
            tools: nativeTools.filter(
              (tool) => tool.name !== "collapse_process_for_final_answer",
            ) as AgentTool[],
            emit: (event) => {
              for (const listener of toolEventListeners) listener(event);
            },
            prepareProgram: preparePtcProgram,
            prepareTool: preparePtcTool,
            ensureReceipt: async (callId, name, outcome) => {
              if (
                (await observedSandboxTools.outputs.readControlledReceipt({
                  toolCallId: callId,
                  toolName: name,
                })) !== undefined
              )
                return;
              const result = await observedSandboxTools.recordControlledReceipt(
                callId,
                name,
                outcome,
              );
              if (result.outcome !== "recorded" && result.outcome !== "replayed")
                throw new Error("PTC 内部回执未能持久化");
            },
            recordProgramReceipt: observedSandboxTools.recordControlledReceipt,
            assertContinuationAllowed,
          }),
        ];
  // 能力清单从即将传给 Pi 的同一组真实工具派生，不能维护第二份易漂移的硬编码列表。
  const builtPrompt = buildRuntimeSystemPrompt({
    schemaVersion: 1,
    operatorInstructions: options.operatorInstructions,
    ...(options.harnessPrompt === undefined ? {} : { harnessPrompt: options.harnessPrompt }),
    ...(options.progressMarkers === true ? { progressMarkers: true } : {}),
    capabilities: customTools.map((tool) => ({
      id: tool.name,
      description: tool.description,
      inputSchemaDigest: digestCanonicalToolInputSchema(publicToolParameters(tool.parameters)),
    })),
    availableSkills: isEnabled("skill") ? (options.availableSkills ?? []) : [],
    ...(options.personalizationPromptContent === undefined
      ? {}
      : { personalization: options.personalizationPromptContent }),
    untrusted: options.untrustedPromptContent ?? { tenant: [], skill: [], user: [] },
  });
  const serializedToolDefinitions = canonicalJson(
    customTools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: normalizeProviderSchema(tool.parameters, new WeakSet<object>()),
    })),
  );
  return {
    customTools,
    builtPrompt,
    serializedToolDefinitions,
    assertModelRequestAllowed: assertContinuationAllowed,
    subscribeToolEvents: (listener: (event: PtcToolEvent) => void) => {
      toolEventListeners.add(listener);
      return () => {
        toolEventListeners.delete(listener);
      };
    },
  };
}

const unavailableSkillToolExecutor: SkillPiToolExecutorPort = Object.freeze({
  async invoke(): Promise<string> {
    throw new Error("SKILL_CONTENT_UNAVAILABLE");
  },
  projectError: () =>
    Object.freeze({
      status: "failed" as const,
      code: "SKILL_CONTENT_UNAVAILABLE",
      message: "Skill 内容暂时不可用",
      correctable: false,
      fatal: false,
    }),
});

function modelCompatibilityHash(model: Model<Api>) {
  return digestCanonical({
    id: model.id,
    provider: model.provider,
    api: model.api,
    baseUrl: model.baseUrl,
    headers: model.headers,
    reasoning: model.reasoning,
    thinkingLevelMap: model.thinkingLevelMap,
    input: model.input,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    compat: model.compat,
  });
}

interface ProviderBinding {
  readonly provider: Provider;
  readonly streamSimple: Provider["streamSimple"];
  readonly model: Model<Api>;
  readonly routeDigest: string;
  readonly auth: Readonly<{
    apiKey?: string;
    headers?: Readonly<Record<string, string | null>>;
    env?: Readonly<Record<string, string>>;
  }>;
}

async function resolveProviderBinding(
  options: CreateSafePiSessionOptions,
): Promise<ProviderBinding> {
  assertTrustedModelCapability(options);
  const provider = options.modelRuntime.getProvider(options.model.provider);
  const resolution = await options.modelRuntime.getAuth(options.modelContext.model);
  if (provider === undefined || resolution === undefined) throw new ProviderBindingDriftError();
  // 认证解析会让出执行权；恢复后必须重验注册表，不能沿用等待前捕获的 Provider。
  assertTrustedModelCapability(options);
  if (options.modelRuntime.getProvider(options.model.provider) !== provider) {
    throw new ProviderBindingDriftError();
  }
  const model = freezeModelSnapshot(
    resolution.auth.baseUrl === undefined
      ? options.modelContext.model
      : { ...options.modelContext.model, baseUrl: resolution.auth.baseUrl },
  );
  const auth = Object.freeze({
    ...(resolution.auth.apiKey === undefined ? {} : { apiKey: resolution.auth.apiKey }),
    ...(resolution.auth.headers === undefined
      ? {}
      : { headers: freezeProtocolRecord(resolution.auth.headers) }),
    ...(resolution.env === undefined ? {} : { env: freezeProtocolRecord(resolution.env) }),
  });
  return Object.freeze({
    provider,
    streamSimple: provider.streamSimple,
    model,
    routeDigest: resolvedRouteDigest(provider, model, auth),
    auth,
  });
}

function resolvedRouteDigest(
  provider: Provider,
  model: Model<Api>,
  auth: ProviderBinding["auth"],
): string {
  return digestCanonical({
    providerId: provider.id,
    model: modelCompatibilityHash(model),
    apiKey: auth.apiKey,
    headers: auth.headers,
    env: auth.env,
  });
}

function freezeProtocolRecord<T extends Record<string, unknown>>(value: T): Readonly<T> {
  return Object.freeze(structuredClone(value));
}

function assertResolvedProviderBinding(expected: ProviderBinding, current: ProviderBinding): void {
  if (
    current.provider !== expected.provider ||
    current.streamSimple !== expected.streamSimple ||
    current.routeDigest !== expected.routeDigest
  )
    throw new ProviderBindingDriftError();
}

function promptCacheSessionId(
  model: Model<Api>,
  scope: CreateSafePiSessionOptions["promptCacheScope"],
): string | undefined {
  if (scope === undefined) return undefined;
  const endpoint = URL.parse(model.baseUrl);
  switch (endpoint?.origin) {
    case "https://api.openai.com":
      if (model.api !== "openai-completions" && model.api !== "openai-responses") return undefined;
      break;
    case "https://api.z.ai":
    case "https://open.bigmodel.cn":
      if (model.api !== "openai-completions") return undefined;
      break;
    default:
      return undefined;
  }
  return digestCanonical(["hoox-prompt-cache-v1", scope.tenantId, scope.threadId]);
}

/** 每次 Pi 真正请求 Provider 前解析并冻结路由，再按最终 Context 计量。 */
function providerGatedStream(
  options: CreateSafePiSessionOptions,
  binding: ProviderBinding,
  providerFailure: DeferredProviderFailure,
  assertInternalModelRequestAllowed: () => void,
  onContextBudgetDecision: (decision: ContextBudgetDecision) => void,
): StreamFn {
  return (model, runtimeContext, streamOptions) =>
    lazyStream(model, async () => {
      try {
        const context = {
          ...runtimeContext,
          messages: runtimeContext.messages.map((message) =>
            message.role !== "user"
              ? message
              : {
                  ...message,
                  content:
                    typeof message.content === "string"
                      ? projectFileReferencePrompt(message.content)
                      : message.content.map((part) =>
                          part.type === "text"
                            ? { ...part, text: projectFileReferencePrompt(part.text) }
                            : part,
                        ),
                },
          ),
          ...(runtimeContext.tools === undefined
            ? {}
            : {
                tools: runtimeContext.tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  parameters: publicToolParameters(tool.parameters),
                })),
              }),
        };
        // Tool executor 内不能 await 当前 Session 的 abort，否则会与本轮完成屏障互相等待；
        // 因此在下一模型轮次的同步入口再次检查 durable Observation 恢复闩锁。
        assertInternalModelRequestAllowed();
        options.assertModelRequestAllowed?.();
        assertTrustedModelCapability(options);
        if (model !== options.modelContext.model) throw new ProviderBindingDriftError();
        const { onPayload, apiKey, headers, ...dynamicOptions } = streamOptions ?? {};
        if (apiKey !== undefined || headers !== undefined) throw new ProviderBindingDriftError();
        const beforeTransform = await resolveProviderBinding(options);
        assertResolvedProviderBinding(binding, beforeTransform);
        const decision = decideModelAwareContextBudget({
          model: options.modelContext.descriptor,
          trustedSystemPrompt: context.systemPrompt ?? "",
          toolSchema: JSON.stringify(context.tools ?? []),
          additionalFixedInputs: context.messages.map((message) => JSON.stringify(message)),
          entries: [],
          tokenizer: options.modelContext.tokenizer,
        });
        onContextBudgetDecision(decision);
        if (decision.outcome !== "ready")
          return providerFailure.reject(
            new ContextBudgetAdmissionError("reserved_context_exceeds_window"),
          );
        const preparedOptions = Object.freeze({
          // 保留原会话装配的传输超时与最大重试等待；不改变 Provider 自身重试策略。
          ...dynamicOptions,
          timeoutMs: dynamicOptions.timeoutMs ?? 300_000,
          maxRetryDelayMs: dynamicOptions.maxRetryDelayMs ?? 60_000,
          onPayload: async (payload: unknown, payloadModel: Model<Api>) => {
            const transformed = await onPayload?.(payload, payloadModel);
            const normalized = normalizeOfficialDeepSeekV4FlashPayload(
              binding.model.id,
              transformed === undefined ? payload : transformed,
              binding.model.api,
            );
            const { sessionId, cacheRetention } = dynamicOptions;
            return sessionId !== undefined &&
              cacheRetention !== "none" &&
              typeof normalized === "object" &&
              normalized !== null
              ? { ...normalized, prompt_cache_key: sessionId }
              : normalized;
          },
          ...(binding.auth.apiKey === undefined ? {} : { apiKey: binding.auth.apiKey }),
          ...(binding.auth.headers === undefined
            ? {}
            : { headers: freezeProtocolRecord(binding.auth.headers) }),
          ...(binding.auth.env === undefined ? {} : { env: binding.auth.env }),
        });
        try {
          await options.checkProviderFeaturePolicy?.();
        } catch {
          throw new ModelContinuationRejectedError("feature_policy_changed");
        }
        const invoke = () => {
          assertInternalModelRequestAllowed();
          options.assertModelRequestAllowed?.();
          const stream = () => {
            const response = binding.streamSimple.call(
              binding.provider,
              binding.model,
              context,
              preparedOptions,
            );
            if (options.onProviderSettled !== undefined)
              void response
                .result()
                .then((message) =>
                  options.onProviderSettled?.(
                    message.stopReason === "error"
                      ? describeProviderFailure(message.errorMessage ?? "", binding.auth.apiKey)
                      : undefined,
                  ),
                );
            return response;
          };
          return options.withProviderInvocation === undefined
            ? stream()
            : options.withProviderInvocation(stream);
        };
        if (options.withPersonalizationInvocation === undefined) return invoke();
        let started = false;
        try {
          // 快照非空时，共享锁覆盖同步的 Provider 启动入口，不持锁等待模型输出。
          return await options.withPersonalizationInvocation(() => {
            started = true;
            return invoke();
          });
        } catch (error) {
          if (started) throw error;
          throw new ModelContinuationRejectedError("feature_policy_changed");
        }
      } catch (error) {
        if (
          error instanceof ContextBudgetAdmissionError ||
          error instanceof ModelContinuationRejectedError
        ) {
          return providerFailure.reject(error);
        }
        return providerFailure.reject(
          error instanceof ProviderBindingDriftError ? error : new ProviderBindingDriftError(),
        );
      }
    });
}

function freezeModelSnapshot(model: Model<Api>): Model<Api> {
  const clone = structuredClone(model);
  const freeze = (value: unknown): void => {
    if (value === null || typeof value !== "object" || Object.isFrozen(value)) return;
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  };
  freeze(clone);
  return clone;
}

function assertTrustedModelCapability(options: CreateSafePiSessionOptions): void {
  const binding = TRUSTED_MODEL_CAPABILITIES.get(options.modelContext);
  const liveRegisteredModel = options.modelRuntime.getModel(
    options.model.provider,
    options.model.id,
  );
  if (
    binding === undefined ||
    binding.modelRuntime !== options.modelRuntime ||
    options.modelContext.descriptor.modelId !== options.model.id ||
    options.modelContext.descriptor.contextWindow !== options.model.contextWindow ||
    options.modelContext.descriptor.maxOutputTokens !== options.model.maxTokens ||
    options.modelContext.descriptor.compatibilityHash !== modelCompatibilityHash(options.model) ||
    liveRegisteredModel === undefined ||
    binding.registeredCompatibilityHash !== modelCompatibilityHash(liveRegisteredModel) ||
    options.modelContext.descriptor.compatibilityHash !==
      modelCompatibilityHash(liveRegisteredModel) ||
    options.modelContext.tokenizer.countTokens("可信探针🙂 entropy-0123456789") !==
      options.modelContext.tokenizerProbe
  )
    throw new TypeError("Model Context capability 未绑定当前可信 Provider model");
}

function selectActiveProjection(
  projection: ControlledRolloutProjection | undefined,
  entries: readonly { sequence: number }[],
): ControlledRolloutProjection | undefined {
  if (projection === undefined) return undefined;
  const items = entries
    .map((entry) => projection.items[entry.sequence])
    .filter((item) => item !== undefined);
  return Object.freeze({ ...projection, items: Object.freeze(items) });
}

function assertCurrentInputFits(
  options: CreateSafePiSessionOptions,
  material: ReturnType<typeof buildSafeSessionMaterial>,
  activeProjection: ControlledRolloutProjection | undefined,
  admittedInputs: readonly string[],
  text: string,
  onContextBudgetDecision: (decision: ContextBudgetDecision) => void,
): void {
  // Pi 会保留此前每轮 user 输入和 assistant 输出。assistant 文本无法在窄控制器上读取，
  // 因而为每个已接受输入额外保留一次最大输出，宁可提前拒绝也不能低估最终 Provider 请求。
  const priorOutputReserve =
    admittedInputs.length * options.modelContext.descriptor.maxOutputTokens;
  const assessed = assessSafePiSessionContext(
    activeProjection === undefined ? options : { ...options, rolloutProjection: activeProjection },
    material,
    [...admittedInputs, text].map(projectFileReferencePrompt),
    priorOutputReserve,
  );
  onContextBudgetDecision(assessed);
  if (
    assessed.outcome !== "ready" ||
    assessed.activeEntries.length !== (activeProjection?.items.length ?? 0)
  )
    throw new ContextBudgetAdmissionError(
      assessed.outcome === "ready"
        ? "active_history_would_change"
        : "reserved_context_exceeds_window",
    );
}

function contextBudgetDiagnostics(
  decision: ContextBudgetDecision,
): Readonly<PiContextBudgetDiagnostics> {
  const { policy } = decision;
  return Object.freeze({
    outcome: decision.outcome,
    ...(decision.outcome === "ready"
      ? { activeEntryTokens: decision.activeEntryTokens }
      : { reason: decision.reason, requiredTokens: decision.requiredTokens }),
    tokenizerIdentity: policy.tokenizerIdentity,
    contextWindow: policy.model.contextWindow,
    maxOutputTokens: policy.model.maxOutputTokens,
    systemPromptTokens: policy.systemPromptTokens,
    toolSchemaTokens: policy.toolSchemaTokens,
    additionalFixedInputTokens: policy.additionalFixedInputTokens,
    outputReserveTokens: policy.outputReserveTokens,
    recoveryMarginTokens: policy.recoveryMarginTokens,
    safetyMarginTokens: policy.safetyMarginTokens,
    providerOverheadTokens: policy.providerOverheadTokens,
    availableHistoryTokens: policy.availableHistoryTokens,
  });
}

function projectionProtocolHeader(
  projection: ControlledRolloutProjection | undefined,
): string | undefined {
  return projection === undefined || projection.items.length === 0
    ? undefined
    : `以下是 Runtime 审核并持久化的历史上下文投影（checkpoint=${projection.checkpointId}）：\n`;
}

function formatRolloutProjection(
  projection: ControlledRolloutProjection | undefined,
): string | undefined {
  if (projection === undefined || projection.items.length === 0) return undefined;
  if (
    projection.schemaVersion !== 2 ||
    !projection.checkpointId.trim() ||
    projection.checkpointId.length > 200 ||
    projection.items.length > 200
  ) {
    throw new Error("RolloutProjection 版本或 checkpointId 无效");
  }
  const lines = projection.items.map((item) => {
    if (item.kind === "tool_receipt") {
      try {
        if (!/^[A-Za-z0-9][A-Za-z0-9._|:-]{0,199}$/u.test(item.toolCallId)) throw new Error();
        const receipt = parseControlledToolReceipt(
          encodeControlledToolReceipt(item.toolName, item.outcome, item.executionMode),
        );
        assertControlledToolObservation({
          receipt,
          observation: item.observation,
          isTruncated: item.isTruncated,
          modelVisibleBytes: item.modelVisibleBytes,
          ...(item.reason === undefined ? {} : { reason: item.reason }),
        });
      } catch {
        throw new Error("RolloutProjection 工具 Observation 无效");
      }
      return `工具 ${item.toolCallId} 的低信任观察：${item.observation}`;
    }
    if (item.role !== "user" && item.role !== "assistant") {
      throw new Error("RolloutProjection role 无效");
    }
    const text = item.text.trim();
    if (!text || text.length > 16_000) throw new Error("RolloutProjection 文本长度无效");
    if (/(?:[A-Za-z]:[\\/]|\/(?:home|Users|var\/lib|opt|srv)\/)/u.test(text)) {
      throw new Error("RolloutProjection 不能包含宿主机路径");
    }
    return `${item.role === "user" ? "用户" : "助手"}：${text}`;
  });
  const rendered = `以下是 Runtime 审核并持久化的历史上下文投影（checkpoint=${projection.checkpointId}）：\n${lines.join("\n")}`;
  if (new TextEncoder().encode(rendered).byteLength > 64 * 1024) {
    throw new Error("RolloutProjection 超过 64 KiB 上限");
  }
  return rendered;
}

/** 参数 Schema 摘要覆盖 Provider 可见的可枚举 JSON 结构；TypeBox 的内部 Symbol 标记不进入协议。 */
export function digestCanonicalToolInputSchema(value: unknown): string {
  return `sha256:${digestCanonical(normalizeProviderSchema(value, new WeakSet<object>()))}`;
}

export function assertPiSessionCapabilityManifest(input: {
  readonly readTools: () => readonly {
    readonly name: string;
    readonly description: string;
    readonly parameters: unknown;
  }[];
  readonly expected: ToolCapabilityManifest;
  readonly dispose: () => void;
}): void {
  try {
    // tools 属性读取、tuple 字段读取、Schema 规范化和 manifest 构造必须共享同一个释放边界。
    const activeManifest = buildToolCapabilityManifest(
      input.readTools().map((tool) => ({
        id: tool.name,
        description: tool.description,
        inputSchemaDigest: digestCanonicalToolInputSchema(publicToolParameters(tool.parameters)),
      })),
    );
    if (
      activeManifest.digest !== input.expected.digest ||
      JSON.stringify(activeManifest.capabilities) !== JSON.stringify(input.expected.capabilities)
    ) {
      throw new Error("manifest mismatch");
    }
  } catch {
    try {
      input.dispose();
    } catch {
      // dispose 失败不能覆盖稳定的能力不一致错误；Session 已不再返回给调用方。
    }
    throw new Error("Pi 实际工具与 capability manifest 不一致");
  }
}

const TYPEBOX_SCHEMA_SYMBOLS = new Set([
  Symbol.for("TypeBox.Kind"),
  Symbol.for("TypeBox.Transform"),
]);

function normalizeProviderSchema(value: unknown, ancestors: WeakSet<object>): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("工具参数 Schema 含非法数值");
    return value;
  }
  if (typeof value !== "object" || types.isProxy(value)) {
    throw new Error("工具参数 Schema 不是规范 JSON 对象");
  }
  if (ancestors.has(value)) throw new Error("工具参数 Schema 不能循环引用");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return normalizeProviderSchemaArray(value, ancestors);
    if (Object.getPrototypeOf(value) !== Object.prototype) {
      throw new Error("工具参数 Schema 不是普通 JSON 对象");
    }
    // null prototype 避免 JSON Schema 中的 "__proto__" 在规范化阶段改变临时对象原型。
    const output: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !("value" in descriptor)) {
        throw new Error("工具参数 Schema 不能包含访问器");
      }
      if (typeof key === "symbol") {
        // TypeBox 历史版本以这两个全局 Symbol 标记 Kind/Transform；Provider JSON 不传输它们。
        if (!TYPEBOX_SCHEMA_SYMBOLS.has(key)) throw new Error("工具参数 Schema 含未知 Symbol");
        continue;
      }
      if (!descriptor.enumerable) {
        if (isAllowedTypeBoxMetadata(key, descriptor.value)) continue;
        throw new Error("工具参数 Schema 含非枚举字段");
      }
      output[key] = normalizeProviderSchema(descriptor.value, ancestors);
    }
    return output;
  } finally {
    ancestors.delete(value);
  }
}

function isAllowedTypeBoxMetadata(key: string, value: unknown): boolean {
  return (
    (key === "~kind" && typeof value === "string" && value.length > 0) ||
    ((key === "~optional" || key === "~readonly") && value === true)
  );
}

function normalizeProviderSchemaArray(value: unknown[], ancestors: WeakSet<object>): unknown[] {
  if (Object.getPrototypeOf(value) !== Array.prototype) {
    throw new Error("工具参数 Schema 数组原型无效");
  }
  const keys = Reflect.ownKeys(value);
  if (
    keys.some(
      (key) =>
        typeof key === "symbol" ||
        (key !== "length" && (!/^(?:0|[1-9]\d*)$/u.test(key) || Number(key) >= value.length)),
    ) ||
    Object.keys(value).length !== value.length
  ) {
    throw new Error("工具参数 Schema 必须使用稠密数组且不能含附加字段");
  }
  const result: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
      throw new Error("工具参数 Schema 数组不能包含访问器或非枚举元素");
    }
    result.push(normalizeProviderSchema(descriptor.value, ancestors));
  }
  return result;
}
