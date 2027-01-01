import { randomUUID } from "node:crypto";
import {
  type EvaluationArgumentEvidence,
  type EvaluationAssertionResult,
  type EvaluationCheckVerdict,
  type EvaluationEvidence,
  type EvaluationReviewerPort,
  type EvaluationReviewRequest,
  evaluateCase,
} from "@hoox/admin-control";
import type {
  AgentRevisionContentDto,
  EvaluationCaseResult,
  EvaluationPriorTurn,
  EvaluationRedesignAssertion,
  EvaluationReviewerModel,
} from "@hoox/protocol";
import { UNJUDGED_EVIDENCE_ATTEMPT } from "./evaluation-final-reply.js";
import { refreshEvaluationBatch } from "./pg-evaluation.js";
import type { EvaluationCommand, EvaluationCommandResult } from "./pg-evaluation-command.js";
import {
  type EvaluationSql,
  remainingEvaluationMs,
  withEvaluationDeadline,
} from "./pg-evaluation-deadline.js";
import { evaluationReplayColumn } from "./pg-evaluation-import.js";
import { type Pool, TransactionCommitUnknownError, withTransaction } from "./postgres.js";

type Lease = EvaluationCommand & { caseId: string; currentRunId?: string };
type DialogueTurn = {
  run_id: string;
  input: string;
  turn_number: number;
  attempt_id: string | null;
  goal: string;
  max_turns: number;
  created_at: Date;
};
type Decision = { action: "reply" | "completed" | "blocked" | "simulation_error"; text: string };
type Simulation = { goal: string; turns: readonly { user: string; assistant?: string }[] };
type ReviewSnapshot = {
  input_text: string;
  turns: DialogueTurn[];
  prior_turns: EvaluationPriorTurn[] | null;
  assertions: EvaluationRedesignAssertion[];
  revision_content: AgentRevisionContentDto;
  reviewer_model: EvaluationReviewerModel | null;
  reviewer_rubric: string | null;
  include_tool_results: boolean;
};
type ToolResults = readonly unknown[] | "未提供";
type ReviewUsage = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly pricing?: {
    readonly currency: string;
    readonly inputPerMillion?: number;
    readonly outputPerMillion?: number;
  };
};
// 写账不能占满下一断言的取证预算；每笔从确认用量起单独限时，含池等待和 COMMIT。
const USAGE_APPEND_TIMEOUT_MS = 1_000;
const ARGUMENT_RETENTION_TIMEOUT_MS = 1_000;
const EVIDENCE_TIMEOUT_MS = 15_000;
// 覆盖评审输出上限 8192 token 按实测最慢约 48 token/s 生成的耗时（约 171 秒）。
const REVIEW_TIMEOUT_MS = 180_000;
const REVIEW_SETTLEMENT_MARGIN_MS = 10_000;
type ArgumentRetentionIssue = "backlog" | "delete_failed" | "commit_unknown";
type WriteFailure = "write_failed" | "commit_unknown";
type UsageFailure = { assertionIndex: number; outcome: "attempt_denied" | WriteFailure };
function writeFailure(error: unknown): WriteFailure {
  return error instanceof TransactionCommitUnknownError ? "commit_unknown" : "write_failed";
}
export class EvaluationUsageAppendError extends Error {
  constructor(
    readonly batchId: string,
    readonly caseId: string,
    readonly generation: string,
    readonly failures: readonly UsageFailure[],
    readonly settlementFailure?: WriteFailure,
  ) {
    super("evaluation_review_usage_append_failed");
  }
}

type Settlement = Pick<EvaluationCaseResult, "score"> & {
  outcome: EvaluationCaseResult["outcome"] | "cancelled";
  reason?: string;
  assertionResults: readonly EvaluationAssertionResult[];
};
const simulationFailures = {
  review_truncated: "扮演用户的模型输出被截断",
  review_http_error: "扮演用户的模型请求失败",
  review_format_invalid: "扮演用户的模型未按要求返回下一句或停止理由",
  review_deadline: "扮演用户的模型调用超时",
  review_evidence_too_large: "目标和对话超过扮演用户的输入上限",
  review_unavailable: "扮演用户的模型不可用",
};

// 把评审链路的任意异常折叠为固定原因码；未知异常统一为不可用，超时优先标为 deadline。
function reviewFailureCodeOf(
  error: unknown,
  deadlineAborted: boolean,
): keyof typeof simulationFailures {
  if (deadlineAborted) return "review_deadline";
  const message = error instanceof Error ? error.message : "";
  if (message === "reviewer_deadline_exceeded" || message === "evaluation_deadline_exceeded")
    return "review_deadline";
  if (message === "reviewer_evidence_too_large") return "review_evidence_too_large";
  return Object.hasOwn(simulationFailures, message)
    ? (message as keyof typeof simulationFailures)
    : "review_unavailable";
}

async function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return await new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error("evaluation_deadline_exceeded"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function bind(client: EvaluationSql, batch: string, actor: string, tenant?: string) {
  await client.query(
    "SELECT set_config('app.evaluation_batch',$1,true),set_config('app.user_id',$2,true),set_config('app.tenant_id',$3,true)",
    [batch, actor, tenant ?? ""],
  );
}
export class PgEvaluationDriver {
  constructor(
    private readonly pool: Pool,
    private readonly command: (input: EvaluationCommand) => Promise<EvaluationCommandResult>,
    private readonly readEvidence: (
      user: string,
      tenant: string,
      run: string,
      deadline: number,
    ) => Promise<EvaluationEvidence>,
    private readonly options: {
      globalLimit: number;
      leaseMs: number;
      pollMs: number;
      onArgumentRetentionIssue?: (issue: ArgumentRetentionIssue) => void;
    },
    private readonly prepareReview?: (input: {
      readonly userId: string;
      readonly model: EvaluationReviewerModel;
      readonly rubric?: string;
      readonly statement?: string;
      readonly instructions?: string;
      readonly toolResults?: ToolResults;
      readonly simulation?: Simulation;
      readonly caseInput: string;
      readonly priorTurns?: readonly EvaluationPriorTurn[];
      readonly evidence: EvaluationEvidence;
      readonly signal: AbortSignal;
      readonly deadline: number;
      readonly assertionIndex: number;
    }) => Promise<
      () => Promise<{
        readonly inputTokens?: number;
        readonly outputTokens?: number;
        readonly pricing?: ReviewUsage["pricing"];
        readonly action?: "reply" | "completed" | "blocked";
        readonly score?: number;
        readonly verdict?: EvaluationCheckVerdict;
        readonly reason?: string;
        readonly reasonCode?: string;
      }>
    >,
    private readonly onTickMaintenance?: () => Promise<unknown>,
  ) {
    for (const value of [options.globalLimit, options.leaseMs, options.pollMs])
      if (!Number.isSafeInteger(value) || value < 1) throw new TypeError("评测调度参数无效");
  }
  async claim(): Promise<Lease | undefined> {
    return withTransaction(this.pool, async (client) => {
      // 数据库计数和占位同锁提交；过期的 starting/running 仍占并发槽，只允许接管。
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended(current_schema()||':evaluation-admission',0))",
      );
      const candidates = await client.query<{
        batch_id: string;
        case_id: string;
        created_by: string;
      }>(
        `WITH slots AS (
           SELECT q.*, count(*) FILTER (WHERE status <> 'queued') OVER () AS active,
                  count(*) FILTER (WHERE status <> 'queued') OVER (PARTITION BY batch_id) AS batch_active
             FROM admin_evaluation_queue q
         ) SELECT batch_id,case_id,created_by FROM slots
            WHERE (lease_until IS NULL OR lease_until <= statement_timestamp())
              AND (next_poll_at <= statement_timestamp() OR cancel_requested_at IS NOT NULL)
              AND (status <> 'queued' OR (active < $1 AND batch_active < max_concurrency AND cancel_requested_at IS NULL))
            ORDER BY updated_at,batch_id,case_id LIMIT 32`,
        [this.options.globalLimit],
      );
      for (const { batch_id: batchId, case_id: caseId, created_by: userId } of candidates.rows) {
        await bind(client, batchId, userId);
        const batch = await client.query(
          `SELECT 1 FROM agent_evaluation_runs WHERE id=$1 AND status IN ('queued','running') FOR UPDATE SKIP LOCKED`,
          [batchId],
        );
        if (!batch.rowCount) continue;
        const token = randomUUID();
        const job = (
          await client.query<{
            planned_run_id: string;
            current_run_id: string | null;
            generation: string;
            tenant_id: string;
          }>(
            `WITH picked AS (
             SELECT case_id FROM agent_evaluation_case_jobs
              WHERE evaluation_run_id=$1 AND case_id=$2 AND status IN ('queued','starting','running')
                AND (lease_until IS NULL OR lease_until<=clock_timestamp()) FOR UPDATE SKIP LOCKED
           ) UPDATE agent_evaluation_case_jobs j
                SET status=CASE WHEN status='queued' THEN 'starting' ELSE status END,
                    claim_token=$3,generation=generation+1,updated_at=clock_timestamp(),
                    lease_until=clock_timestamp()+$4*interval '1 millisecond'
               FROM picked WHERE evaluation_run_id=$1 AND j.case_id=picked.case_id
          RETURNING j.planned_run_id,j.generation::text,j.tenant_id,COALESCE((SELECT current_run_id FROM admin_evaluation_turn_summary d
            WHERE (d.evaluation_run_id,d.case_id)=(j.evaluation_run_id,j.case_id)),NULLIF(j.run_id,j.planned_run_id)) AS current_run_id`,
            [batchId, caseId, token, this.options.leaseMs],
          )
        ).rows[0];
        if (!job) continue;
        await client.query("UPDATE agent_evaluation_runs SET status='running' WHERE id=$1", [
          batchId,
        ]);
        return {
          batchId,
          caseId,
          token,
          userId,
          tenantId: job.tenant_id,
          generation: job.generation,
          plannedRunId: job.planned_run_id,
          ...(job.current_run_id ? { currentRunId: job.current_run_id } : {}),
        };
      }
      return undefined;
    });
  }
  private async loadSnapshot(lease: Lease, deadline: number): Promise<ReviewSnapshot> {
    return withEvaluationDeadline(this.pool, deadline, async (client) => {
      await bind(client, lease.batchId, lease.userId, lease.tenantId);
      await client.query("SELECT set_config('app.evaluation_token',$1,true)", [lease.token]);
      const result = await client.query<ReviewSnapshot>(
        `SELECT projection.assertions,projection.input_text,${evaluationReplayColumn("projection", "prior_turns")} AS prior_turns,projection.reviewer_model,NULLIF(projection.reviewer_rubric,'') AS reviewer_rubric,r.content AS revision_content,
             EXISTS (SELECT 1 FROM admin_evaluation_reviewer_tool_opt_in opt_in
               WHERE (opt_in.evaluation_run_id,opt_in.case_id)=(projection.evaluation_run_id,projection.case_id)) AS include_tool_results
           FROM admin_evaluation_review_job projection
           JOIN agent_evaluation_case_jobs job USING(evaluation_run_id,case_id)
           JOIN agent_evaluation_runs b ON b.id=job.evaluation_run_id
           JOIN agent_revisions r ON r.id=b.revision_id AND r.definition_id=b.definition_id
          WHERE job.evaluation_run_id=$1 AND job.case_id=$2 AND job.generation=$3 AND job.planned_run_id=$4`,
        [lease.batchId, lease.caseId, lease.generation, lease.plannedRunId],
      );
      if (!result.rows[0]) throw new Error("evaluation_snapshot_unavailable");
      const turns = await client.query<DialogueTurn>(
        `SELECT t.*,r.created_at FROM admin_evaluation_turns t
        JOIN admin_run_directory r ON r.tenant_id=t.tenant_id AND r.run_id=t.run_id AND r.origin='evaluation'
        WHERE t.evaluation_run_id=$1 AND t.case_id=$2 ORDER BY t.turn_number`,
        [lease.batchId, lease.caseId],
      );
      return { ...result.rows[0], turns: turns.rows };
    });
  }
  private async readReviewerToolResults(
    lease: Lease,
    runs: readonly { runId: string; attemptId: string | undefined }[],
    deadline: number,
  ): Promise<ToolResults> {
    return withEvaluationDeadline(this.pool, deadline, async (client) => {
      await bind(client, lease.batchId, lease.userId, lease.tenantId);
      await client.query("SELECT set_config('app.evaluation_token',$1,true)", [lease.token]);
      const calls = [];
      let bytes = 0;
      for (const { runId, attemptId } of runs) {
        if (!attemptId) return "未提供";
        const auditId = randomUUID();
        await client.query(
          `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary)
           VALUES($1,$2,$3,$4,$5,jsonb_build_object('reason','评测结算','evidenceCategory','reviewer_tools',
             'evaluationRunId',$6::text,'caseId',$7::text))`,
          [auditId, lease.userId, lease.tenantId, runId, attemptId, lease.batchId, lease.caseId],
        );
        await client.query("SELECT set_config('app.run_content_audit_id',$1,true)", [auditId]);
        const { rows } = await client.query<{ evidence_json: string | null }>(
          `SELECT CASE WHEN sum(octet_length(evidence_json)) OVER (ORDER BY occurred_at,call_id)<=$2
              THEN evidence_json END AS evidence_json
           FROM (SELECT * FROM admin_evaluation_reviewer_tool_results WHERE evidence_json IS DISTINCT FROM 'null'
             ORDER BY occurred_at,call_id LIMIT $1) bounded
           ORDER BY occurred_at,call_id`,
          [129 - calls.length, 128 * 1024 - bytes],
        );
        if (rows.length + calls.length > 128) return "未提供";
        for (const { evidence_json: json } of rows) {
          if (json === null) return "未提供";
          bytes += Buffer.byteLength(json);
          const { tool, request, response } = JSON.parse(json) as {
            tool: string;
            request: unknown;
            response: unknown;
          };
          calls.push({ tool, request: request ?? "未提供", response: response ?? "未提供" });
        }
      }
      return calls.length ? calls : "未提供";
    });
  }
  private async readArguments(lease: Lease, attemptId: string | undefined, expires: number) {
    return withEvaluationDeadline(this.pool, expires, async (client) => {
      await bind(client, lease.batchId, lease.userId, lease.tenantId);
      await client.query("SELECT set_config('app.evaluation_token',$1,true)", [lease.token]);
      const { rows } = await client.query<{
        started_name: string;
        capture_status: EvaluationArgumentEvidence["status"] | null;
        arguments: EvaluationArgumentEvidence["args"] | null;
      }>(
        `SELECT started_name,capture_status,arguments FROM admin_evaluation_argument_review
         WHERE evaluation_run_id=$1 AND case_id=$2 AND ($3::text IS NULL OR attempt_id=$3) ORDER BY event_sequence LIMIT 129`,
        [lease.batchId, lease.caseId, attemptId ?? null],
      );
      return rows.slice(0, 128).map((row) => ({
        toolName: row.started_name,
        status: row.capture_status ?? ("not_recorded" as const),
        ...(row.arguments ? { args: row.arguments } : {}),
      }));
    });
  }
  async process(lease: Lease): Promise<void> {
    const { token, userId, tenantId, generation, plannedRunId } = lease;
    const status = await this.command({
      batchId: lease.batchId,
      token,
      userId,
      tenantId,
      generation,
      plannedRunId,
    });
    if (status === "stale") return;
    const hasRun = status !== "not_started" && status !== "unavailable";
    const runId = lease.currentRunId ?? plannedRunId;
    let turn: DialogueTurn | undefined;
    let decision: Decision | undefined;
    let currentAttempt: string | undefined;
    const reserved = new Set<number>();
    const usageFailures: UsageFailure[] = [];
    let assertions: readonly EvaluationRedesignAssertion[] = [];
    let result: Settlement | undefined;
    // 评分实际取证的 Attempt；未取得证据（含未进入评分）时写入哨兵，详情不得回退到其他 Attempt。
    let judgedAttemptId: string = UNJUDGED_EVIDENCE_ATTEMPT;
    if (status === "succeeded") {
      try {
        const evidenceExpires = performance.now() + EVIDENCE_TIMEOUT_MS;
        const evidenceSignal = AbortSignal.timeout(remainingEvaluationMs(evidenceExpires));
        const snapshot = await this.loadSnapshot(lease, evidenceExpires);
        assertions = snapshot.assertions;
        const turns = snapshot.turns;
        turn = turns.at(-1);
        if (turn && turn.run_id !== runId) throw new Error("evaluation_turn_mismatch");
        const history = [...(snapshot.prior_turns ?? [])];
        const readSample = (id: string): Promise<EvaluationEvidence> =>
          abortable(this.readEvidence(userId, tenantId, id, evidenceExpires), evidenceSignal).catch(
            () => ({ finalText: "", toolCalls: [], artifacts: [], unavailable: true }),
          );
        const samples: EvaluationEvidence[] = [];
        for (const item of turns.slice(0, -1)) {
          const sample = await readSample(item.run_id);
          if (sample.attemptId !== item.attempt_id)
            throw new Error("evaluation_turn_attempt_changed");
          history.push({
            runId: item.run_id,
            createdAt: item.created_at.toISOString(),
            userText: item.input,
            assistantText: sample.finalText,
            attachmentNames: [],
          });
          samples.push(sample);
        }
        const last = await readSample(runId);
        samples.push(last);
        const evidence: EvaluationEvidence = {
          ...last,
          toolCalls: samples.flatMap((sample) => sample.toolCalls),
          ...(samples.some((sample) => sample.unavailable) ? { unavailable: true } : {}),
        };
        if (!evidence.unavailable) currentAttempt = evidence.attemptId;
        const caseInput = turn?.input ?? snapshot.input_text;
        const revision = snapshot.revision_content;
        const tools = revision?.tools;
        const enabledTools =
          tools?.mode === "configured" &&
          tools.toolCallingMode === "native" &&
          !tools.externalTools.length &&
          !revision.includeTenantSkills &&
          !revision.skillVersions.length
            ? new Set<string>([
                ...tools.builtinTools,
                ...tools.clientTools.map((tool) => tool.name),
              ])
            : undefined;
        const testCase = {
          id: lease.caseId,
          name: lease.caseId,
          inputText: caseInput,
          attachments: [],
          assertions,
        };
        const prepare = this.prepareReview;
        let reviewWindow: { expires: number; signal: AbortSignal } | undefined;
        let toolResults: Promise<ToolResults> | undefined;
        const invoke = async (
          request: EvaluationReviewRequest & ({ rubric: string } | { statement: string }),
          simulation?: Simulation,
        ) => {
          const { model, assertionIndex } = request;
          if (!prepare) throw new Error("review_unavailable");
          if (!reviewWindow) {
            const expires = performance.now() + REVIEW_TIMEOUT_MS;
            if (!(await this.extendReviewLease(lease, expires)))
              throw new Error("review_unavailable");
            reviewWindow = {
              expires,
              signal: AbortSignal.timeout(remainingEvaluationMs(expires)),
            };
          }
          const { expires, signal } = reviewWindow;
          const deadline = Math.min(expires, performance.now() + EVIDENCE_TIMEOUT_MS);
          if (snapshot.include_tool_results && !simulation && toolResults === undefined) {
            toolResults = this.readReviewerToolResults(
              lease,
              samples.map((sample, index) => ({
                runId: turns[index]?.run_id ?? runId,
                attemptId: sample.attemptId,
              })),
              deadline,
            ).catch(() => "未提供");
          }
          const captured = simulation ? undefined : await toolResults;
          // 只把原因码交给评估引擎；底层错误文本可能含 URL、凭据或正文，不能外泄。
          const send = await abortable(
            prepare({
              ...request,
              userId: lease.userId,
              caseInput,
              ...(simulation ? { simulation } : history.length ? { priorTurns: history } : {}),
              evidence: simulation
                ? { finalText: last.finalText, toolCalls: [], artifacts: [] }
                : evidence,
              signal,
              deadline: Math.min(expires, performance.now() + EVIDENCE_TIMEOUT_MS),
              ...(captured === undefined ? {} : { toolResults: captured }),
            }),
            signal,
          ).catch((error: unknown) => {
            throw new Error(reviewFailureCodeOf(error, signal.aborted));
          });
          // 预留提交是出站授权的线性化点。此后第一步就是交付已组装的请求；后续撤销按在途处理。
          const authorized = await this.reserveReview(lease, assertionIndex, model, expires).catch(
            (error: unknown) => {
              throw new Error(reviewFailureCodeOf(error, signal.aborted));
            },
          );
          if (!authorized) throw new Error("review_unavailable");
          const pending = send();
          if (!simulation) reserved.add(assertionIndex);
          let reviewed = await abortable(pending, signal).catch((error: unknown) => {
            throw new Error(reviewFailureCodeOf(error, signal.aborted));
          });
          const responses = [reviewed];
          const firstReasonCode = reviewed.reasonCode;
          if (
            (firstReasonCode === "review_format_invalid" ||
              firstReasonCode === "review_truncated") &&
            !signal.aborted
          ) {
            // 重试沿用原请求和用例时限，出站前重新通过原预留策略。
            try {
              const retryAuthorized = await this.reserveReview(
                lease,
                assertionIndex,
                model,
                expires,
                true,
              );
              if (retryAuthorized && !signal.aborted) {
                reviewed = await abortable(send(), signal);
                responses.push(reviewed);
              }
            } catch (error) {
              const code = reviewFailureCodeOf(error, signal.aborted);
              reviewed = {
                reasonCode: code === "review_unavailable" ? firstReasonCode : code,
              };
            }
          }
          const usages = responses.flatMap(({ inputTokens, outputTokens, pricing }) =>
            inputTokens === undefined || outputTokens === undefined
              ? []
              : [
                  {
                    inputTokens,
                    outputTokens,
                    ...(pricing === undefined ? {} : { pricing }),
                  },
                ],
          );
          if (usages.length) {
            try {
              await this.recordReviewUsage(lease, assertionIndex, usages);
            } catch (error) {
              usageFailures.push({
                assertionIndex,
                outcome:
                  error instanceof Error && error.message === "evaluation_review_append_denied"
                    ? "attempt_denied"
                    : writeFailure(error),
              });
            }
          }
          return reviewed;
        };
        const reviewer: EvaluationReviewerPort | undefined = prepare
          ? {
              check: async (request) => {
                const reviewed = await invoke(request);
                if (reviewed.verdict === undefined || !reviewed.reason)
                  throw new Error(reviewed.reasonCode ?? "review_format_invalid");
                return { verdict: reviewed.verdict, reason: reviewed.reason };
              },
              score: async (request) => {
                const reviewed = await invoke(request);
                if (reviewed.score === undefined || !reviewed.reason)
                  throw new Error(reviewed.reasonCode ?? "review_format_invalid");
                return { score: reviewed.score, reason: reviewed.reason };
              },
            }
          : undefined;
        if (turn && turn.turn_number < turn.max_turns) {
          try {
            if (!snapshot.reviewer_model || !currentAttempt) throw new Error("review_unavailable");
            const response = await invoke(
              { rubric: "", model: snapshot.reviewer_model, assertionIndex: 63 + turn.turn_number },
              {
                goal: turn.goal,
                turns: [
                  ...history.map((t) => ({
                    user: t.userText,
                    ...(t.assistantText ? { assistant: t.assistantText } : {}),
                  })),
                  { user: caseInput, assistant: last.finalText },
                ],
              },
            );
            if (!response.action || !response.reason)
              throw new Error(response.reasonCode ?? "review_format_invalid");
            decision = { action: response.action, text: response.reason };
          } catch (error) {
            const code = reviewFailureCodeOf(error, false);
            decision = { action: "simulation_error", text: simulationFailures[code] };
            result = { outcome: "unknown", assertionResults: [], reason: decision.text };
          }
          reviewWindow = undefined;
        }
        if (!result && decision?.action !== "reply") {
          if (currentAttempt) judgedAttemptId = currentAttempt;
          const argumentEvidence = assertions.some((a) => a.kind === "tool_called_args")
            ? await Promise.all(
                samples.map((sample) =>
                  this.readArguments(
                    lease,
                    sample.attemptId,
                    performance.now() + EVIDENCE_TIMEOUT_MS,
                  ),
                ),
              )
                .then((rows) => rows.flat())
                .catch(() => undefined)
            : undefined;
          result = await evaluateCase({
            testCase,
            evidence: {
              ...evidence,
              ...(enabledTools ? { enabledTools } : {}),
              ...(argumentEvidence ? { argumentEvidence } : {}),
            },
            ...(reviewer === undefined ? {} : { reviewer }),
            ...(snapshot.reviewer_model === null ? {} : { reviewerModel: snapshot.reviewer_model }),
            ...(snapshot.reviewer_rubric === null
              ? {}
              : { reviewerRubric: snapshot.reviewer_rubric }),
          });
        }
      } catch {
        result = { outcome: "unknown", assertionResults: [], reason: "正文取证或断言计算失败" };
      }
    } else if (status !== "active") {
      result = {
        outcome:
          status === "failed" ? "failed" : status === "unavailable" ? "unknown" : "cancelled",
        assertionResults: [],
        ...(status === "failed" ? { score: 0 } : {}),
      };
    }
    let settlementFailure: WriteFailure | undefined;
    try {
      await withTransaction(this.pool, async (client) => {
        await bind(client, lease.batchId, userId, tenantId);
        await client.query("SELECT set_config('app.evaluation_token',$1,true)", [lease.token]);
        if (result) {
          for (const index of reserved) {
            const assertion = assertions[index],
              score = result.assertionResults[index];
            if ((assertion?.kind !== "model_score" && assertion?.kind !== "model_check") || !score)
              continue;
            await appendReviewFact(
              client,
              lease,
              index,
              `INSERT INTO agent_evaluation_model_review_results
          (evaluation_run_id,suite_id,case_id,assertion_index,generation,tenant_id,run_id,minimum_score,score,passed,reason)
          SELECT evaluation_run_id,suite_id,case_id,assertion_index,generation,tenant_id,run_id,$5,$6,$7,$8 FROM attempt`,
              [
                assertion.kind === "model_score" ? assertion.minimumScore : null,
                score.score ?? null,
                score.passed,
                score.reason,
              ],
            );
          }
        }
        // 先锁批次再 CAS 用例；并行结算不会用旧计数覆盖最后一个用例的汇总。
        const batch = await client.query<{ cancel_requested_at: Date | null }>(
          "SELECT id,cancel_requested_at FROM agent_evaluation_runs WHERE id=$1 FOR UPDATE",
          [lease.batchId],
        );
        if (batch.rows[0]?.cancel_requested_at && lease.currentRunId && status !== "active") {
          result = { outcome: "cancelled", assertionResults: [] };
          judgedAttemptId = UNJUDGED_EVIDENCE_ATTEMPT;
        } else if (turn && decision) {
          const reply = decision.action === "reply";
          const stored = await client.query(
            `INSERT INTO agent_evaluation_turns(evaluation_run_id,case_id,tenant_id,thread_id,turn_number,run_id,attempt_id,next_run_id,next_input,stop_reason,explanation)
            SELECT evaluation_run_id,case_id,tenant_id,planned_run_id,$5,$6,$7,$8,$9,$10,$11 FROM agent_evaluation_case_jobs
            WHERE evaluation_run_id=$1 AND case_id=$2 AND claim_token=$3 AND generation=$4 AND lease_until>clock_timestamp() FOR UPDATE`,
            [
              lease.batchId,
              lease.caseId,
              token,
              generation,
              turn.turn_number,
              runId,
              currentAttempt ?? null,
              reply ? randomUUID() : null,
              reply ? decision.text : null,
              reply ? null : decision.action,
              reply ? null : decision.text,
            ],
          );
          if (!stored.rowCount) return;
        }
        const updated = await client.query(
          `UPDATE agent_evaluation_case_jobs
            SET status=$5,run_id=COALESCE($6,run_id),claim_token=NULL,lease_until=NULL,
                next_poll_at=clock_timestamp()+$7*interval '1 millisecond',updated_at=clock_timestamp()
          WHERE evaluation_run_id=$1 AND case_id=$2 AND claim_token=$3 AND generation=$4
            AND lease_until>clock_timestamp() RETURNING run_id`,
          [
            lease.batchId,
            lease.caseId,
            token,
            generation,
            result?.outcome === "passed" || result?.outcome === "scored"
              ? "completed"
              : (result?.outcome ?? "running"),
            hasRun ? runId : null,
            this.options.pollMs,
          ],
        );
        if (!updated.rowCount) {
          if (decision) throw new Error("evaluation_lease_lost");
          return;
        }
        if (result && updated.rows[0]?.run_id) {
          // 旧镜像直接返回这两列；这里只写非正文摘要，真实理由由同代的受限事实补全。
          const legacy = result.assertionResults.map((entry, index) => {
            const kind = assertions[index]?.kind;
            if (entry.reasonCode || (kind !== "model_score" && kind !== "model_check"))
              return entry;
            return {
              ...entry,
              reason: kind === "model_score" ? "模型评分已记录" : "裁判判断已记录",
            };
          });
          await client.query(
            `INSERT INTO agent_evaluation_results(evaluation_run_id,suite_id,case_id,tenant_id,run_id,outcome,assertion_results,score,reason,evidence_attempt_id) SELECT evaluation_run_id,suite_id,case_id,tenant_id,run_id,$3,$4::jsonb,$5,$6,$7 FROM agent_evaluation_case_jobs WHERE evaluation_run_id=$1 AND case_id=$2`,
            [
              lease.batchId,
              lease.caseId,
              result.outcome,
              JSON.stringify(legacy),
              result.score ?? null,
              legacy.length
                ? legacy.map((item) => item.reason).join("；")
                : (result.reason ?? null),
              judgedAttemptId,
            ],
          );
        }
        if (result) await refreshEvaluationBatch(client, lease.batchId);
      });
    } catch (error) {
      if (!usageFailures.length) throw error;
      settlementFailure = writeFailure(error);
    }
    // 用例结算后仍须报告写账失败，不能把失败当作无用量，也不能阻止其他断言写账。
    if (usageFailures.length)
      throw new EvaluationUsageAppendError(
        lease.batchId,
        lease.caseId,
        lease.generation,
        usageFailures,
        settlementFailure,
      );
  }
  private async recordReviewUsage(
    lease: Lease,
    assertionIndex: number,
    usages: readonly ReviewUsage[],
  ): Promise<void> {
    await withEvaluationDeadline(
      this.pool,
      performance.now() + USAGE_APPEND_TIMEOUT_MS,
      async (client) => {
        await bind(client, lease.batchId, lease.userId);
        const pricing = usages[0]?.pricing;
        const inputTokens = usages.reduce((sum, usage) => sum + BigInt(usage.inputTokens), 0n);
        const outputTokens = usages.reduce((sum, usage) => sum + BigInt(usage.outputTokens), 0n);
        const cost =
          pricing?.inputPerMillion !== undefined && pricing.outputPerMillion !== undefined
            ? (Number(inputTokens) * pricing.inputPerMillion +
                Number(outputTokens) * pricing.outputPerMillion) /
              1_000_000
            : null;
        await client.query("SELECT set_config('app.evaluation_token',$1,true)", [lease.token]);
        await appendReviewFact(
          client,
          lease,
          assertionIndex,
          `INSERT INTO agent_evaluation_model_usage(
           evaluation_run_id,suite_id,case_id,assertion_index,tenant_id,run_id,run_origin,generation,
           provider_key,provider_revision,model_id,input_tokens,output_tokens,currency,input_per_million,output_per_million,cost)
         SELECT evaluation_run_id,suite_id,case_id,assertion_index,tenant_id,run_id,run_origin,generation,provider_key,provider_revision,model_id,$5,$6,$7,$8,$9,$10 FROM attempt`,
          [
            inputTokens.toString(),
            outputTokens.toString(),
            pricing?.currency ?? null,
            pricing?.inputPerMillion ?? null,
            pricing?.outputPerMillion ?? null,
            cost,
          ],
        );
      },
    );
  }
  private async extendReviewLease(lease: Lease, deadline: number): Promise<boolean> {
    return withEvaluationDeadline(
      this.pool,
      Math.min(deadline, performance.now() + EVIDENCE_TIMEOUT_MS),
      async (client) => {
        await bind(client, lease.batchId, lease.userId, lease.tenantId);
        const result = await client.query(
          `UPDATE agent_evaluation_case_jobs
         SET lease_until=GREATEST(lease_until,clock_timestamp()+$5*interval '1 millisecond')
         WHERE evaluation_run_id=$1 AND case_id=$2 AND claim_token=$3 AND generation=$4
           AND status IN ('starting','running') AND lease_until>clock_timestamp()`,
          [
            lease.batchId,
            lease.caseId,
            lease.token,
            lease.generation,
            remainingEvaluationMs(deadline) + REVIEW_SETTLEMENT_MARGIN_MS,
          ],
        );
        return result.rowCount === 1;
      },
    );
  }
  private async reserveReview(
    lease: Lease,
    assertionIndex: number,
    model: EvaluationReviewerModel,
    deadline: number,
    retry = false,
  ): Promise<boolean> {
    return withEvaluationDeadline(this.pool, deadline, async (client) => {
      await bind(client, lease.batchId, lease.userId, lease.tenantId);
      await client.query("SELECT set_config('app.evaluation_token',$1,true)", [lease.token]);
      const claim = `evaluation_run_id=$1 AND case_id=$2
            AND claim_token=$3 AND generation=$4 AND tenant_id=$5`;
      const insert = `INSERT INTO agent_evaluation_model_review_attempts(
           evaluation_run_id,suite_id,case_id,assertion_index,generation,tenant_id,run_id,claim_token,
           provider_key,provider_revision,provider_digest,model_id)
         SELECT evaluation_run_id,suite_id,case_id,$6,generation,tenant_id,planned_run_id,claim_token,$7,$8,$9,$10
           FROM agent_evaluation_case_jobs WHERE ${claim} ON CONFLICT DO NOTHING`;
      const parameters = [
        lease.batchId,
        lease.caseId,
        lease.token,
        lease.generation,
        lease.tenantId,
        assertionIndex,
        model.providerKey,
        model.providerRevision,
        model.providerDigest,
        model.modelId,
      ];
      if (!retry) return (await client.query(insert, parameters)).rowCount === 1;

      // PostgreSQL 在处理 ON CONFLICT 前检查 INSERT RLS；重试必须命中同租约的既有预留。
      const result = await client.query<{ authorized: boolean }>(
        `WITH reservation AS (${insert} RETURNING 1)
         SELECT NOT EXISTS (SELECT 1 FROM reservation)
            AND EXISTS (SELECT 1 FROM agent_evaluation_case_jobs WHERE ${claim})
            AND EXISTS (SELECT 1 FROM agent_evaluation_model_review_attempts
              WHERE ${claim} AND assertion_index=$6 AND provider_key=$7
                AND provider_revision=$8 AND provider_digest=$9 AND model_id=$10) AS authorized`,
        parameters,
      );
      return result.rows[0]?.authorized === true;
    });
  }
  private async pruneExpiredArguments(): Promise<void> {
    let issue: ArgumentRetentionIssue | undefined;
    try {
      const backlog = await withEvaluationDeadline(
        this.pool,
        performance.now() + ARGUMENT_RETENTION_TIMEOUT_MS,
        async (sql) => {
          for (const view of [
            "expired_evaluation_argument_evidence",
            "expired_evaluation_local_grader_evidence",
          ]) {
            await sql.query(`WITH expired AS (
              SELECT tenant_id,attempt_id,call_id FROM ${view}
              ORDER BY expires_at LIMIT 1000
            ) DELETE FROM ${view} e USING expired x
              WHERE (e.tenant_id,e.attempt_id,e.call_id)=(x.tenant_id,x.attempt_id,x.call_id)`);
          }
          const remaining = await sql.query<{ backlog: boolean }>(
            `SELECT EXISTS (SELECT 1 FROM expired_evaluation_argument_evidence)
              OR EXISTS (SELECT 1 FROM expired_evaluation_local_grader_evidence) AS backlog`,
          );
          return remaining.rows[0]?.backlog === true;
        },
      );
      if (backlog) issue = "backlog";
    } catch (error) {
      issue = error instanceof TransactionCommitUnknownError ? "commit_unknown" : "delete_failed";
    }
    if (issue) this.options.onArgumentRetentionIssue?.(issue);
  }

  async tick() {
    await this.pruneExpiredArguments();
    const lease = await this.claim();
    if (lease) await this.process(lease);
    await this.onTickMaintenance?.().catch(() => undefined);
    return !!lease;
  }
}

async function appendReviewFact(
  client: EvaluationSql,
  lease: Lease,
  index: number,
  insert: string,
  values: unknown[],
) {
  const written = await client.query<{ outcome: "inserted" | "exists" | "denied" }>(
    `WITH attempt AS MATERIALIZED (
    SELECT * FROM agent_evaluation_model_review_attempts WHERE evaluation_run_id=$1 AND case_id=$2 AND assertion_index=$3 AND generation=$4
  ), appended AS (${insert} ON CONFLICT DO NOTHING RETURNING 1)
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM attempt) THEN 'denied' WHEN EXISTS(SELECT 1 FROM appended) THEN 'inserted' ELSE 'exists' END AS outcome`,
    [lease.batchId, lease.caseId, index, lease.generation, ...values],
  );
  const outcome = written.rows[0]?.outcome;
  if (outcome !== "inserted" && outcome !== "exists")
    throw new Error("evaluation_review_append_denied");
  return outcome;
}
