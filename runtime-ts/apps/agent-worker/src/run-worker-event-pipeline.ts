// 单次 Run 的模型事件持久化流水线。root 与 SubAgent 共享 Attempt event sequence，
// 因此所有事件必须串行进入同一条编码队列；任何持久化失败都原子关闭事件入口。
import type { RuntimeAgentEvent } from "@hoox/pi-adapter";
import type {
  AgentSessionFactoryPort,
  ExecutionPersistencePort,
  RuntimeMutation,
  RuntimeMutationResult,
  ThreadContextAppendCommandV1,
  WorkerAgentSessionPort,
} from "./ports.js";
import type { ExecutionContext } from "./run-worker-context.js";
import { agentEvent, agentEventAt } from "./run-worker-events.js";
import {
  annotateMilestones,
  applyFinalizationTransition,
  classifyFinalizationTurn,
  closeEventAcceptance,
  registerToolStarted,
  stopReasonForFailedMutation,
  stopReasonForPendingSteers,
  updateAgentState,
} from "./run-worker-execution-state.js";
import { isApplied } from "./run-worker-fact-matching.js";

export type PendingThreadSteer = Extract<
  Awaited<ReturnType<ExecutionPersistencePort["readPendingThreadSteers"]>>,
  { readonly outcome: "pending" }
>["items"][number];

type TurnCompletedEvent = Extract<RuntimeAgentEvent, { type: "turn.completed" }>;
type SubagentToolEvent = Extract<RuntimeAgentEvent, { type: "tool.started" | "tool.completed" }>;
type TurnSafePointResult = Awaited<
  ReturnType<NonNullable<Parameters<AgentSessionFactoryPort["create"]>[0]["onTurnSafePoint"]>>
>;

/** RunWorker 提供的执行期操作；都已绑定当前 ExecutionContext。 */
export interface RunEventPipelineOperations {
  applyMutation(
    input: Omit<
      RuntimeMutation,
      | "schemaVersion"
      | "commandDigest"
      | "fence"
      | "expectedAttemptVersion"
      | "expectedProjectionVersion"
    >,
  ): Promise<RuntimeMutationResult>;
  requestAbort(): Promise<void>;
  prepareTurnContextAppend(
    event: TurnCompletedEvent,
    phase?: "commentary" | "final_answer",
  ): Promise<ThreadContextAppendCommandV1>;
  applyThreadSteer(item: PendingThreadSteer): Promise<RuntimeMutationResult>;
  readPendingThreadSteers(): ReturnType<ExecutionPersistencePort["readPendingThreadSteers"]>;
}

const maxBufferedEvents = 8;
const maxBufferDelayMs = 100;

export class RunEventPipeline {
  #chain: Promise<void> = Promise.resolve();
  #buffer: RuntimeAgentEvent[] = [];
  #flushTimer: ReturnType<typeof setTimeout> | undefined;
  #pendingChains = 0;
  #flushRequested = false;
  #firstTextSeen = false;

  constructor(
    private readonly context: ExecutionContext,
    private readonly operations: RunEventPipelineOperations,
  ) {}

  /** 当前已排队事件全部落盘（或被丢弃）后完成；调用时刻之后入队的事件不在等待范围内。 */
  get drained(): Promise<void> {
    this.#flush();
    return this.#chain;
  }

  /** 订阅 root Session 的公开事件，按到达顺序串行持久化。 */
  subscribe(session: Pick<WorkerAgentSessionPort, "subscribe">): () => void {
    const context = this.context;
    const unsubscribe = session.subscribe((event) => {
      if (!context.eventAcceptanceOpen) return;
      const firstText =
        event.type === "message.delta" && event.delta.length > 0 && !this.#firstTextSeen;
      if (firstText) this.#firstTextSeen = true;
      if (!firstText && (event.type === "message.delta" || event.type === "thinking.delta")) {
        this.#buffer.push(event);
        if (this.#buffer.length >= maxBufferedEvents) {
          this.#flush();
        } else {
          this.#flushTimer ??= setTimeout(() => {
            this.#flushTimer = undefined;
            if (this.#pendingChains > 0) {
              this.#flushRequested = true;
              return;
            }
            this.#flush();
          }, maxBufferDelayMs);
        }
        return;
      }
      if (event.type === "message.completed" || event.type === "thinking.completed") {
        // 连续文本增量与紧随的完成事件合批提交，避免尾部多做一次写入和唤醒。
        const batch = this.#takeBuffer();
        batch.push(event);
        this.#enqueue(batch);
        return;
      }
      this.#flush();
      if (event.type === "tool.completed") {
        const release = context.activeToolPermits.get(event.callId);
        if (release !== undefined) {
          context.activeToolPermits.delete(event.callId);
          release();
        }
      }
      if (event.type === "turn.completed") {
        for (const release of context.activeToolPermits.values()) release();
        context.activeToolPermits.clear();
        return;
      }
      const gate = event.type === "tool.started" ? registerToolStarted(context, event) : undefined;
      this.#enqueue([event], gate);
    });
    return () => {
      unsubscribe();
      this.#flush();
    };
  }

  #takeBuffer(): RuntimeAgentEvent[] {
    if (this.#flushTimer !== undefined) clearTimeout(this.#flushTimer);
    this.#flushTimer = undefined;
    this.#flushRequested = false;
    if (this.#buffer.length === 0) return [];
    const batch = this.#buffer;
    this.#buffer = [];
    return batch;
  }

  #flush(): void {
    const batch = this.#takeBuffer();
    if (batch.length === 0) return;
    this.#enqueue(batch);
  }

  #enqueue(
    events: readonly RuntimeAgentEvent[],
    gate?: ReturnType<typeof registerToolStarted>,
  ): void {
    const context = this.context;
    const operations = this.operations;
    this.#pendingChains += 1;
    this.#chain = this.#chain.then(async () => {
      try {
        if (!context.eventAcceptanceOpen) return;
        const firstSequence = context.nextEventSequence;
        const encoded = annotateMilestones(context, events, firstSequence).map((event, index) =>
          agentEventAt(firstSequence + index, event),
        );
        if (encoded.length === 0) return;
        const started = events[0];
        const persisted = await operations.applyMutation({
          idempotencyKey: `${context.attemptId}/event/${firstSequence}`,
          events: encoded,
          outbox: [],
          ...(started?.type === "tool.started"
            ? { effectInvocation: { callId: started.callId, toolName: started.name } }
            : {}),
        });
        if (!isApplied(persisted)) {
          closeEventAcceptance(context);
          context.stopped = stopReasonForFailedMutation(persisted.outcome);
          await operations.requestAbort();
          return;
        }
        if (context.eventAcceptanceOpen)
          for (const event of events) updateAgentState(context, event);
      } catch {
        context.adapterRejected = true;
        context.agentFailure = "EVENT_REJECTED";
        closeEventAcceptance(context);
        await operations.requestAbort();
      } finally {
        gate?.resolve();
        this.#pendingChains -= 1;
        if (this.#pendingChains === 0 && this.#flushRequested) {
          this.#flush();
        }
      }
    });
  }

  /** SubAgent 工具事件；失败会向调用方抛出，同时不阻塞后续排队事件 drain。 */
  persistSubagentToolEvent(event: SubagentToolEvent): Promise<void> {
    const context = this.context;
    const operations = this.operations;
    this.#flush();
    const gate = event.type === "tool.started" ? registerToolStarted(context, event) : undefined;
    // root 与 Child 共享 Attempt event sequence；必须共用一条编码队列，禁止在进入
    // durable lane 前分别读取同一个 nextEventSequence 并制造伪 conflict。
    const persistence = this.#chain.then(async () => {
      try {
        if (!context.eventAcceptanceOpen) {
          throw new Error("SubAgent 工具事件入口已关闭");
        }
        if (event.type === "tool.started") context.milestones.hasProcess = true;
        const encoded = agentEvent(context, event);
        const persisted = await operations.applyMutation({
          idempotencyKey: `${context.attemptId}/subagent/tool/${event.callId}/${event.type}`,
          events: [encoded],
          outbox: [],
          ...(event.type === "tool.started"
            ? { effectInvocation: { callId: event.callId, toolName: event.name } }
            : {}),
        });
        if (!isApplied(persisted)) {
          closeEventAcceptance(context);
          context.stopped = stopReasonForFailedMutation(persisted.outcome);
          throw new Error(`SubAgent ${event.type} 持久化失败`);
        }
      } finally {
        gate?.resolve();
      }
    });
    this.#chain = persistence.catch(() => undefined);
    return persistence;
  }

  /**
   * turn 安全点：原子提交 Thread Context 与终答收口事件，然后一次性合并当前已排队的 steer。
   * 任何失败都关闭事件入口并抛出，使 Pi 中止本 Attempt。
   */
  async commitTurnSafePoint(
    event: TurnCompletedEvent,
    waitingForClient = false,
  ): Promise<TurnSafePointResult> {
    const context = this.context;
    const operations = this.operations;
    // turn 安全点可能从 Pi 的 prepare hook 进入，而流式公开事件仍在异步持久化队列中。
    // 必须先排空已发布事件，禁止 Thread Context 越过 thinking/message 终态。
    await this.drained;
    if (!context.eventAcceptanceOpen) throw new Error("Thread Context 写入口已关闭");
    const finalization = classifyFinalizationTurn(context, event);
    const append = await operations.prepareTurnContextAppend(event, finalization.phase);
    const persisted = await operations.applyMutation({
      idempotencyKey: append.idempotencyKey,
      events: finalization.event === undefined ? [] : [agentEvent(context, finalization.event)],
      outbox: [],
      threadContextAppend: append,
    });
    if (!isApplied(persisted) || persisted.receipt.threadContext === undefined) {
      closeEventAcceptance(context);
      context.stopped = stopReasonForFailedMutation(persisted.outcome);
      throw new Error("Thread Context turn 安全点提交失败");
    }
    applyFinalizationTransition(context, finalization);
    const throughSequence = persisted.receipt.threadContext.lastSequence;
    if (waitingForClient) return { throughSequence };
    // 先持久化完整 assistant/tool 配对，再一次读取当前安全点已经排队的全部 steer；
    // 新到达的输入留给后续安全点，避免持续写入让本次 Provider continuation 饥饿。
    const pending = await operations.readPendingThreadSteers();
    if (pending.outcome === "pending") {
      const steers = [];
      for (const item of pending.items) {
        const steered = await operations.applyThreadSteer(item);
        if (!isApplied(steered)) {
          closeEventAcceptance(context);
          context.stopped = stopReasonForFailedMutation(steered.outcome);
          throw new Error("Thread steer 安全点提交失败");
        }
        steers.push({
          receiptId: item.receiptId,
          inputText: item.inputText,
          ...(item.attachments === undefined ? {} : { attachments: item.attachments }),
          ...(steered.receipt.threadSteer?.requestTime === undefined
            ? {}
            : { requestTime: steered.receipt.threadSteer.requestTime }),
        });
      }
      return { throughSequence, steers };
    }
    if (pending.outcome !== "none") {
      closeEventAcceptance(context);
      context.stopped = stopReasonForPendingSteers(pending.outcome);
      throw new Error("Thread steer 安全点不可继续");
    }
    return { throughSequence };
  }
}
