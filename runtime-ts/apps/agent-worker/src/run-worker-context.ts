// RunWorker 单次执行的可变上下文；只在一次 execute 内共享，不是恢复事实源。
import type {
  ExecutionPhaseTimingObserver,
  IsoTimestamp,
  Run,
  Sha256Digest,
  TodoSnapshot,
  Workspace,
  WorkspaceRevisionId,
} from "@hoox/domain";
import type { DurableOperationLane } from "./durable-operation-lane.js";
import type {
  ExecutionAttemptStatus,
  ExecutionFence,
  ExecutionPersistencePort,
  ExecutionScope,
  ExecutionStage,
  RuntimeMutationResult,
  ModelCallFailure,
  StableWorkerErrorCode,
  ThreadSandboxLeaseRefV1,
} from "./ports.js";

export interface ExecutionContext {
  readonly finalReplyCode?: StableWorkerErrorCode;
  phaseTiming?: ExecutionPhaseTimingObserver;
  readonly scope: ExecutionScope;
  fence: ExecutionFence;
  attemptVersion: number;
  nextEventSequence: number;
  databaseNow: IsoTimestamp;
  readonly attemptId: string;
  run: Run;
  workspace: Workspace;
  currentRevisionId?: WorkspaceRevisionId;
  actualCommittedStage: ExecutionStage;
  actualAttemptStatus: ExecutionAttemptStatus;
  projectionVersion: number;
  readonly durableLane: DurableOperationLane;
  readonly toolStartedGates: Map<string, ToolStartedGate>;
  readonly activeToolPermits: Map<string, () => void>;
  readonly cleanupFacts: Map<string, CleanupReceiptFacts>;
  todo?: TodoSnapshot;
  readonly sandboxIdleAction: "pause" | "kill";
  stopped?:
    | "feature_disabled"
    | "agent_revision_revoked"
    | "external_tool_revoked"
    | "external_tool_snapshot_invalid"
    | "external_tool_result_unknown"
    | "cancelled"
    | "shutdown"
    | "timeout"
    | "fence_lost"
    | "unavailable"
    | "scope_mismatch";
  agentFailure?: StableWorkerErrorCode;
  /** 让本次 Attempt 停下的模型调用失败；只在收尾后写入后台诊断。 */
  modelCallFailure?: ModelCallFailure;
  externalToolRecovery?: Promise<RuntimeMutationResult>;
  modelCompleted: boolean;
  modelStopReason?: "stop" | "length" | "toolUse";
  eventAcceptanceOpen: boolean;
  adapterRejected: boolean;
  contextTurnOrdinal: number;
  /** 上一个节点的事件序号、其后是否出现过可展开的过程、本运行已发过的节点。 */
  readonly milestones: { after: number; hasProcess: boolean; readonly seen: Set<string> };
  finalization?: { readonly callId: string };
  abortPromise?: Promise<void>;
  abortSession?: () => Promise<void>;
  threadSandboxLease?: ThreadSandboxLeaseRefV1;
  sandboxPreparation?: "pending" | "unknown";
}

export interface ToolStartedGate {
  pendingResult?: boolean;
  readonly name: string;
  readonly committed: Promise<void>;
  authorizationRequested: boolean;
  todoWriteRequested: boolean;
  resolve(): void;
}

export interface CleanupReceiptFacts {
  readonly armedAt: IsoTimestamp;
  readonly identityDigest: Sha256Digest;
  readonly disposition?: "pause" | "close";
}

export type AppliedMutation = Extract<
  RuntimeMutationResult,
  { outcome: "applied" | "already_applied" }
>;

export type ClaimedExecution = Extract<
  Awaited<ReturnType<ExecutionPersistencePort["claim"]>>,
  { readonly outcome: "claimed" }
>;

/** 由已通过作用域校验的 claim 快照建立本次执行的初始可变上下文。 */
export function createExecutionContext(
  scope: ExecutionScope,
  claim: ClaimedExecution,
  durableLane: DurableOperationLane,
): ExecutionContext {
  return {
    scope,
    ...(claim.snapshot.finalReplyCode ? { finalReplyCode: claim.snapshot.finalReplyCode } : {}),
    sandboxIdleAction:
      typeof claim.snapshot.agent === "string"
        ? "kill"
        : claim.snapshot.agent.content.sandboxIdleAction,
    fence: claim.fence,
    attemptVersion: claim.snapshot.attempt.version,
    nextEventSequence: claim.snapshot.attempt.nextEventSequence,
    databaseNow: claim.databaseNow,
    attemptId: claim.snapshot.attempt.attemptId,
    run: claim.snapshot.run,
    workspace: claim.snapshot.workspace,
    ...(claim.snapshot.attempt.currentRevisionId === undefined
      ? {}
      : { currentRevisionId: claim.snapshot.attempt.currentRevisionId }),
    actualCommittedStage: claim.snapshot.attempt.stage,
    actualAttemptStatus: claim.snapshot.attempt.status,
    projectionVersion: claim.snapshot.attempt.projectionVersion,
    durableLane,
    toolStartedGates: new Map(),
    activeToolPermits: new Map(),
    cleanupFacts: new Map(),
    modelCompleted: false,
    eventAcceptanceOpen: true,
    adapterRejected: false,
    contextTurnOrdinal: 0,
    milestones: { after: -1, hasProcess: false, seen: new Set() },
  };
}
