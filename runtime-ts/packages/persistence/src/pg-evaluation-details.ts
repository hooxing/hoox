import { randomUUID } from "node:crypto";
import { EvaluationRedesignError } from "@hoox/admin-control";
import {
  type EvaluationRedesignRequest,
  evaluationRedactedImportedCaseName as redactedName,
} from "@hoox/protocol";
import {
  type CliCaseAccess,
  cliCaseSourcePredicate,
  setCliRunAccess,
} from "./cli-user-app-run-scope.js";
import {
  completeEvaluationEventRange,
  evaluationFinalReply,
  evidenceAttemptFor,
  evidenceBasisOf,
} from "./evaluation-final-reply.js";
import {
  evaluationAuditSources,
  recordEvaluationContentAudit,
  resolveActiveEvaluationContentAccess,
} from "./pg-evaluation-import.js";
import {
  type EvaluationData,
  evaluationPage,
  requireEvaluationRole,
} from "./pg-evaluation-suites.js";
import { type Pool, type PoolClient, withTransaction } from "./postgres.js";

type Path = EvaluationRedesignRequest<"getBatchCase">["params"];
type Detail = EvaluationData<"getBatchCase">;
type Trajectory = EvaluationData<"getCaseTrajectory">;
type GraderEvidence = EvaluationData<"getLocalGraderEvidence">;
type Content = Extract<Detail, { contentAccess: true }>["content"];
type Assertion = Detail["assertions"][number];
type Case = {
  is_imported: boolean;
  case_name: string;
  tenant_id: string;
  planned_run_id: string;
  run_id: string | null;
  source: Pick<
    NonNullable<Content["source"]>,
    "tenantId" | "threadId" | "runId" | "importAuditId"
  > | null;
  actor_content_access: boolean;
  status: Detail["outcome"] | "starting" | "completed";
  assertion_kinds: string[];
};
type DialogueTurn = {
  input: string;
  run_id: string;
  turn_number: number;
  attempt_id: string | null;
  goal: string;
  max_turns: number;
  explanation: string | null;
  stop_reason: Detail["stopReason"] | null;
};
type Attempt = {
  attempt_id: string;
  has_events: boolean;
  missing_args: boolean;
  missing_events?: string;
  next_event_sequence: string;
};
type Event = {
  sequence: string;
  occurred_at: Date;
  event_type: string;
  call_id: string | null;
  payload: Record<string, unknown> | null;
  arguments: Record<string, unknown> | null;
  argument_status?: "available" | "partial" | "limit" | "not_recorded" | "not_retained" | null;
};
type Result = {
  outcome: Detail["outcome"];
  score: string | null;
  evidence_attempt_id: string | null;
  assertion_results: {
    passed?: boolean;
    score?: number;
    weight?: number;
    required?: boolean;
    reason?: string;
    outcome?: Assertion["outcome"];
    reasonCode?: Assertion["reasonCode"];
  }[];
};

async function cliMayReadCell(client: PoolClient, row: Case, cli: CliCaseAccess | undefined) {
  if (cli === undefined || !row.is_imported) return true;
  if (row.source === null) return false;
  await setCliRunAccess(client, { kind: "user-app", tokenId: cli.tokenId });
  const { rows } = await client.query<{ allowed: boolean }>(
    `SELECT ${cliCaseSourcePredicate("$1", "$2", "$3")} AS allowed`,
    [cli.workspaceId, row.source.tenantId, row.source.runId],
  );
  return rows[0]?.allowed === true;
}

async function bindCell(
  client: PoolClient,
  actor: string,
  p: Path,
  cli: CliCaseAccess | undefined,
) {
  await requireEvaluationRole(client, actor);
  await client.query(
    `SELECT set_config('app.evaluation_cell_suite',$1,true),
    set_config('app.evaluation_cell_batch',$2,true),set_config('app.evaluation_cell_case',$3,true),
    set_config('app.evaluation_turn_run','',true),set_config('app.evaluation_cell_audit','',true),set_config('app.evaluation_cell_attempt','',true)`,
    [p.suiteId, p.batchId, p.caseId],
  );
  const row = (await client.query<Case>("SELECT * FROM admin_evaluation_cell")).rows[0];
  if (!row) throw new EvaluationRedesignError("NOT_FOUND");
  // 凭据不能读来源运行时按没有正文权限处理：不写审计、不解封正文视图，返回既有的脱敏结构。
  return {
    ...row,
    actor_content_access: row.actor_content_access && (await cliMayReadCell(client, row, cli)),
  };
}

async function auditSources(
  client: PoolClient,
  actor: string,
  p: Path,
  cases: Parameters<typeof recordEvaluationContentAudit>[1]["cases"],
) {
  const { rows } = await client.query<{ definition_id: string }>(
    "SELECT definition_id FROM agent_evaluation_runs WHERE id=$1 AND suite_id=$2",
    [p.batchId, p.suiteId],
  );
  if (!rows[0]) throw new EvaluationRedesignError("NOT_FOUND");
  await recordEvaluationContentAudit(client, {
    actorUserId: actor,
    reason: "评测正文读取",
    cases,
    definitionId: rows[0].definition_id,
    suiteId: p.suiteId,
    evaluationRunId: p.batchId,
    caseId: p.caseId,
  });
}

async function auditCell(
  client: PoolClient,
  actor: string,
  p: Path,
  row: Case,
  attemptId?: string,
  evidenceCategory?: "local_grader",
) {
  if (!row.actor_content_access || !(await resolveActiveEvaluationContentAccess(client, actor)))
    return;
  const audit = `eval_audit_${randomUUID()}`;
  if (row.source) await auditSources(client, actor, p, [{ source: row.source }]);
  await client.query(
    `INSERT INTO admin_run_content_access_audits
    (audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary,returned_run_count)
    VALUES($1,$2,$3,$4,$5,jsonb_build_object('reason','评测结果详情','suiteId',$6::text,
      'evaluationRunId',$7::text,'caseId',$8::text) ||
      CASE WHEN $9::text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('evidenceCategory',$9::text) END,1)`,
    [
      audit,
      actor,
      row.tenant_id,
      row.run_id ?? row.planned_run_id,
      attemptId ?? null,
      p.suiteId,
      p.batchId,
      p.caseId,
      evidenceCategory ?? null,
    ],
  );
  await client.query(
    "SELECT set_config('app.evaluation_cell_audit',$1,true),set_config('app.tenant_id',$2,true)",
    [audit, row.tenant_id],
  );
}

function evidenceStatus(
  attempt: Attempt | undefined,
  allowed: boolean,
  runId: string | null,
): Detail["evidenceStatus"] {
  if (!runId) return "not_started";
  if (!attempt) return "not_recorded";
  if (!attempt.has_events)
    return Number(attempt.next_event_sequence) > 0 ? "expired" : "not_recorded";
  if (!allowed) return "redacted";
  return evidenceGaps(attempt) ? "partial" : "available";
}

function evidenceGaps(attempt: Attempt | undefined) {
  if (!attempt?.has_events) return undefined;
  const missingEvents = Number(attempt.missing_events ?? 0);
  return missingEvents || attempt.missing_args
    ? { missingEvents, incompleteArguments: attempt.missing_args }
    : undefined;
}

function eventShape(event: Event) {
  const kind = event.event_type;
  const lane = kind.startsWith("tool.")
    ? "tool"
    : /^(message|thinking|model)\./.test(kind)
      ? "model"
      : "run";
  return {
    sequence: Number(event.sequence),
    occurredAt: event.occurred_at.toISOString(),
    lane: lane as "tool" | "model" | "run",
    kind,
    ...(event.call_id ? { callId: event.call_id } : {}),
  };
}

export function eventContent({
  event_type,
  payload,
  arguments: args,
  argument_status: argumentStatus,
}: Pick<Event, "event_type" | "payload" | "arguments" | "argument_status">) {
  if (!payload && !args && !argumentStatus) return {};
  const { delta, name, type: _type, callId: _callId, ...fields } = payload ?? {};
  return {
    content: {
      ...(typeof delta === "string" &&
      (event_type === "message.delta" || event_type === "thinking.delta")
        ? { [event_type === "thinking.delta" ? "reasoning" : "text"]: delta }
        : {}),
      ...(typeof name === "string" && event_type.startsWith("tool.") ? { toolName: name } : {}),
      ...(args ? { arguments: args } : {}),
      ...(argumentStatus ? { argumentStatus } : {}),
      ...(Object.keys(fields).length ? { fields } : {}),
    },
  };
}

async function finalAccess(client: PoolClient, actor: string) {
  await requireEvaluationRole(client, actor);
  return (
    (await client.query<{ body_access: boolean }>("SELECT body_access FROM admin_evaluation_cell"))
      .rows[0]?.body_access === true
  );
}

async function readAuditedAttempt<T>(
  client: PoolClient,
  actor: string,
  p: Path,
  cell: Case,
  attempt: Attempt | undefined,
  read: () => Promise<T>,
  evidenceCategory?: "local_grader",
) {
  await auditCell(client, actor, p, cell, attempt?.attempt_id, evidenceCategory);
  await client.query("SELECT set_config('app.evaluation_cell_attempt',$1,true)", [
    attempt?.attempt_id ?? "",
  ]);
  const data = await read();
  // 所有异步正文读取完成后重查；其后只组装响应，事务局部绑定随事务结束清理。
  return { data, allowed: await finalAccess(client, actor) };
}

async function attemptEvents(client: PoolClient, attempt: Attempt) {
  const { rows } = await client.query<{
    count: number;
    first: string;
    last: string;
    type: string | null;
    payload: Record<string, unknown> | null;
    arguments: Record<string, unknown> | null;
    occurred_at: Date | null;
  }>(
    `WITH budget AS (
       SELECT count(*)::int AS count, min(sequence)::text AS first, max(sequence)::text AS last FROM (
         SELECT sequence,payload,body_access FROM admin_evaluation_cell_events LIMIT 10001
       ) bounded
       HAVING bool_and(body_access) AND count(*)<=10000
         AND sum(octet_length(payload::text))<=131072
     )
     SELECT budget.count,budget.first,budget.last,e.event_type AS type,e.payload,e.arguments,e.occurred_at
     FROM budget LEFT JOIN admin_evaluation_cell_events e
       ON e.kind='agent_event' AND e.event_type IN ('tool.started','tool.completed','message.delta','message.completed')
     ORDER BY e.sequence`,
  );
  if (!rows[0]) return {};
  if (
    !completeEvaluationEventRange(
      rows[0].count,
      Number(rows[0].first),
      Number(rows[0].last),
      Number(attempt.next_event_sequence),
    )
  )
    return {};
  const { finalText: reply, toolCalls: outcomes } = evaluationFinalReply(
    rows.flatMap(({ type, payload }) => (type === null ? [] : [{ type, payload }])),
  );
  const calls = rows.filter((event) => event.type === "tool.started");
  const configuredIds = new Set(
    rows.flatMap(({ type, payload }) =>
      type === "tool.completed" &&
      payload?.configured === true &&
      typeof payload.callId === "string"
        ? [payload.callId]
        : [],
    ),
  );
  const configuredCalls = calls.filter(
    ({ payload }) => typeof payload?.callId === "string" && configuredIds.has(payload.callId),
  );
  const toolCalls =
    calls.length <= 128
      ? calls.map(({ payload, arguments: args }, index) => {
          const toolName = payload?.name;
          if (
            typeof toolName !== "string" ||
            toolName.length === 0 ||
            Array.from(toolName).length > 128
          )
            return undefined;
          const status = outcomes[index]?.status;
          return {
            toolName,
            ...(status === undefined ? {} : { status }),
            ...(args === null ? {} : { arguments: args }),
          };
        })
      : undefined;
  return {
    finalReply: reply,
    configuredCalls,
    actualToolCalls: toolCalls?.every((call) => call !== undefined) ? toolCalls : undefined,
  };
}

function missingReason(kind: string) {
  if (kind === "local_grader") return "local_grader_pending";
  return kind === "model_score" || kind === "model_check"
    ? "review_unavailable"
    : "evidence_unavailable";
}

/**
 * 断言没有落库结果时的原因。取消或尚未结束的用例从未进入评分，不能说成评审或取证故障；
 * 只在读取时推断，旧批次同样适用。
 */
export function unsettledReason(
  status: Detail["outcome"] | "starting" | "completed",
  kind: string,
) {
  if (status === "cancelled") return "case_cancelled";
  if (status === "failed") return "run_not_succeeded";
  if (status === "queued" || status === "starting" || status === "running") return undefined;
  return missingReason(kind);
}

async function actualArtifacts(client: PoolClient) {
  const { rows } = await client.query<{
    name: string | null;
    media_type: string | null;
    valid: boolean;
  }>(
    `SELECT name,media_type,COALESCE(length(name)<=256 AND length(media_type)<=128,false) AS valid
     FROM admin_evaluation_cell_artifacts LIMIT 129`,
  );
  if (rows.length === 0 || rows.length > 128) return undefined;
  if (rows.length === 1 && rows[0]?.name === null && rows[0].media_type === null) return [];
  const artifacts: NonNullable<Content["actualArtifacts"]> = [];
  for (const { name, media_type, valid } of rows) {
    if (!valid || name === null || media_type === null) return undefined;
    artifacts.push({ name, mediaType: media_type });
  }
  return artifacts;
}

async function dialogueTurns(client: PoolClient, cell: Case, p: Path) {
  const { rows } = await client.query<DialogueTurn>(
    `SELECT * FROM admin_evaluation_turns
    WHERE evaluation_run_id=$1 AND case_id=$2 AND tenant_id=$3 ORDER BY turn_number`,
    [p.batchId, p.caseId, cell.tenant_id],
  );
  return rows.slice(0, rows.findIndex((row) => row.run_id === cell.run_id) + 1);
}

// 每轮按实际 Run 和评分 Attempt 重新绑定审计；读完后恢复末轮绑定，供最终权限复核。
async function readEarlierTurns<T>(
  client: PoolClient,
  actor: string,
  p: Path,
  cell: Case,
  turns: DialogueTurn[],
  read: (attempt: Attempt | undefined, turn: DialogueTurn) => Promise<T>,
  category?: "local_grader",
) {
  const results: T[] = [];
  if (turns.length < 2) return results;
  const [saved] = (
    await client.query(
      `SELECT current_setting('app.evaluation_cell_audit') AS audit,current_setting('app.evaluation_cell_attempt') AS attempt`,
    )
  ).rows as [{ audit: string; attempt: string }];
  for (const turn of turns.slice(0, -1)) {
    await client.query("SELECT set_config('app.evaluation_turn_run',$1,true)", [turn.run_id]);
    const {
      rows: [attempt],
    } = await client.query<Attempt>(
      "SELECT * FROM admin_evaluation_cell_attempts WHERE attempt_id=$1",
      [turn.attempt_id],
    );
    const result = await readAuditedAttempt(
      client,
      actor,
      p,
      { ...cell, run_id: turn.run_id },
      attempt,
      async () => {
        const {
          rows: [audited],
        } = await client.query<DialogueTurn>(
          "SELECT * FROM admin_evaluation_turns WHERE run_id=$1 AND input IS NOT NULL",
          [turn.run_id],
        );
        if (!audited) throw new EvaluationRedesignError("FORBIDDEN");
        return read(attempt, audited);
      },
      category,
    );
    if (!result.allowed) throw new EvaluationRedesignError("FORBIDDEN");
    results.push(result.data);
  }
  await client.query(
    "SELECT set_config('app.evaluation_turn_run','',true),set_config('app.evaluation_cell_audit',$1,true),set_config('app.evaluation_cell_attempt',$2,true)",
    [saved.audit, saved.attempt],
  );
  return results;
}

function presentedTurn(turn: DialogueTurn, events: Awaited<ReturnType<typeof attemptEvents>>) {
  return {
    input: turn.input,
    simulated: turn.turn_number > 1,
    ...(events.finalReply === undefined ? {} : { finalReply: events.finalReply }),
    actualToolCalls: events.actualToolCalls ?? [],
  };
}

export class PgEvaluationDetails {
  constructor(private readonly pool: Pool) {}

  detail(
    actor: string,
    p: Path,
    metrics: (client: PoolClient) => Promise<Detail["metrics"]>,
    cli?: CliCaseAccess,
  ): Promise<Detail> {
    return withTransaction(this.pool, async (client) => {
      const cell = await bindCell(client, actor, p, cli);
      const {
        rows: [dialogue],
      } = await client.query<{
        attempt_id: string | null;
        turn_count: number;
        stop_reason: Detail["stopReason"] | null;
      }>(
        "SELECT turn_count,stop_reason,attempt_id FROM admin_evaluation_turn_summary WHERE evaluation_run_id=$1 AND case_id=$2",
        [p.batchId, p.caseId],
      );
      const { rows: attempts } = await client.query<Attempt>(
        "SELECT * FROM admin_evaluation_cell_attempts ORDER BY created_at DESC,attempt_id DESC",
      );
      const result = (
        await client.query<Result>(`SELECT r.outcome,r.score,r.assertion_results,r.evidence_attempt_id FROM agent_evaluation_results r
        JOIN admin_evaluation_cell c ON (c.suite_id,c.evaluation_run_id,c.case_id,c.tenant_id,c.run_id)=
          (r.suite_id,r.evaluation_run_id,r.case_id,r.tenant_id,r.run_id)`)
      ).rows[0];
      // 取消和扮演失败不开放脚本评分。详情仍可读取已经完成的轮次。
      const completedAttempt =
        dialogue?.stop_reason === "simulation_error" || dialogue?.stop_reason === "cancelled"
          ? dialogue.attempt_id
          : undefined;
      const attempt = completedAttempt
        ? attempts.find((a) => a.attempt_id === completedAttempt)
        : evidenceAttemptFor(attempts, result);
      const basis = evidenceBasisOf(result);
      const { data, allowed: liveAccess } = await readAuditedAttempt(
        client,
        actor,
        p,
        cell,
        attempt,
        async () => {
          const {
            rows: [snapshot],
          } = await client.query<{
            case_name: string;
            input_text: string;
            assertions: Content["assertions"];
            attachments: Content["attachments"];
            source: Content["source"] | null;
            prior_turns: Content["priorTurns"] | null;
            tool_responses: Content["toolResponses"] | null;
          }>(`SELECT snapshot.*,responses.tool_responses FROM admin_evaluation_cell_snapshot snapshot
              LEFT JOIN admin_evaluation_cell_tool_responses responses ON true`);
          // 前文与正文同一事务读取；补写各轮审计失败时整个响应都不会返回。
          if (snapshot?.prior_turns?.length && cell.source)
            await auditSources(
              client,
              actor,
              p,
              evaluationAuditSources(cell.source, snapshot.prior_turns).slice(1),
            );
          const explanations = snapshot
            ? (
                await client.query<{ assertionIndex: number; reason: string }>(
                  `SELECT f.assertion_index AS "assertionIndex",left(f.reason,2000) AS reason
           FROM agent_evaluation_model_review_results f JOIN admin_evaluation_cell c
             ON (c.evaluation_run_id,c.suite_id,c.case_id,c.tenant_id,c.planned_run_id,c.generation)=
                (f.evaluation_run_id,f.suite_id,f.case_id,f.tenant_id,f.run_id,f.generation)
           WHERE c.body_access ORDER BY f.assertion_index`,
                )
              ).rows
            : [];
          if (snapshot && attempt && cell.assertion_kinds.includes("local_grader")) {
            const { rows: verdicts } = await client.query<{
              assertionIndex: number;
              reason: string;
            }>(
              `SELECT f.assertion_index AS "assertionIndex",f.reason
               FROM agent_evaluation_script_verdicts f
               JOIN admin_evaluation_cell c ON (c.evaluation_run_id,c.case_id)=(f.evaluation_run_id,f.case_id)
               WHERE c.body_access AND f.attempt_id=$1
               ORDER BY f.id DESC LIMIT 1`,
              [attempt.attempt_id],
            );
            explanations.push(...verdicts);
          }
          if (snapshot && result) {
            const explained = new Set(explanations.map((item) => item.assertionIndex));
            result.assertion_results.forEach((entry, assertionIndex) => {
              if (entry.weight !== undefined && entry.reason && !explained.has(assertionIndex))
                explanations.push({ assertionIndex, reason: entry.reason.slice(0, 2000) });
            });
            explanations.sort((a, b) => a.assertionIndex - b.assertionIndex);
          }
          const records = snapshot && dialogue ? await dialogueTurns(client, cell, p) : [];
          const last = records.at(-1);
          const evidence = snapshot && attempt ? await attemptEvents(client, attempt) : {};
          const turns = await readEarlierTurns(
            client,
            actor,
            p,
            cell,
            records,
            async (item, turn) =>
              presentedTurn(turn, item ? await attemptEvents(client, item) : {}),
          );
          if (last) turns.push(presentedTurn(last, evidence));
          const calls = turns.flatMap((t) => t.actualToolCalls);
          const conversation = last
            ? {
                goal: last.goal,
                maxTurns: last.max_turns,
                turns,
                ...(last.explanation ? { stopExplanation: last.explanation } : {}),
                ...(calls.length <= 128 ? { actualToolCalls: calls } : {}),
              }
            : {};
          const artifacts =
            snapshot && attempt && result ? await actualArtifacts(client) : undefined;
          const metric = await metrics(client);
          const modelGenerationMs = cell.run_id
            ? (
                await client.query<{ duration_ms: string | null }>(
                  "SELECT sum(model_generation_ms) AS duration_ms FROM admin_evaluation_selected_run_usage WHERE evaluation_run_id=$1 AND case_id=$2",
                  [p.batchId, p.caseId],
                )
              ).rows[0]?.duration_ms
            : null;
          return {
            snapshot,
            explanations,
            evidence,
            artifacts,
            metric,
            modelGenerationMs,
            conversation,
          };
        },
      );
      const {
        snapshot,
        explanations,
        evidence,
        artifacts,
        metric,
        modelGenerationMs,
        conversation,
      } = data;
      const allowed = liveAccess && !!snapshot;
      const assertions = cell.assertion_kinds.map((kind, assertionIndex): Assertion => {
        const entry = result?.assertion_results[assertionIndex];
        const definition = allowed ? snapshot?.assertions[assertionIndex] : undefined;
        const outcome =
          entry?.outcome ??
          (typeof entry?.passed === "boolean" &&
          (kind !== "model_score" || entry.score !== undefined)
            ? entry.passed
              ? "passed"
              : "failed"
            : "unknown");
        // 结算过的只给当时记下的权重和必须项，不拿题目定义补；没结算时才取定义。
        const grading =
          entry ??
          (definition && {
            weight: definition.weight ?? 1,
            required: definition.required ?? true,
          });
        const reasonCode =
          entry?.reasonCode ??
          (outcome === "unknown" && entry?.outcome !== "unknown"
            ? entry
              ? missingReason(kind)
              : unsettledReason(cell.status, kind)
            : undefined);
        return {
          assertionIndex,
          outcome,
          ...(entry?.score === undefined ? {} : { score: entry.score }),
          ...(grading?.weight === undefined ? {} : { weight: grading.weight }),
          ...(grading?.required === undefined ? {} : { required: grading.required }),
          ...(reasonCode ? { reasonCode } : {}),
        };
      });
      const summary = {
        ...(dialogue
          ? {
              turnCount: dialogue.turn_count,
              ...(dialogue.stop_reason ? { stopReason: dialogue.stop_reason } : {}),
            }
          : {}),
        caseId: p.caseId,
        batchId: p.batchId,
        suiteId: p.suiteId,
        outcome:
          result?.outcome ??
          (cell.status === "completed"
            ? "passed"
            : cell.status === "starting"
              ? "running"
              : cell.status),
        ...(result?.score == null ? {} : { score: Number(result.score) }),
        assertions,
        evidenceStatus: evidenceStatus(attempt, allowed, cell.run_id),
        metrics: metric,
        ...(cell.run_id
          ? {
              run: {
                tenantId: cell.tenant_id,
                runId: cell.run_id,
                modelGenerationMs:
                  modelGenerationMs == null ? null : Math.round(Number(modelGenerationMs)),
                attempts: attempts.map((a) => ({
                  attemptId: a.attempt_id,
                  evidenceStatus: evidenceStatus(a, allowed, cell.run_id),
                })),
              },
            }
          : {}),
      };
      if (allowed) {
        const gaps = evidenceGaps(attempt);
        return {
          ...summary,
          name: snapshot.case_name,
          imported: cell.is_imported,
          contentAccess: true,
          content: {
            inputText: snapshot.input_text,
            assertions: snapshot.assertions,
            attachments: snapshot.attachments,
            ...(gaps ? { evidenceGaps: gaps } : {}),
            ...(snapshot.source ? { source: snapshot.source } : {}),
            ...(snapshot.prior_turns ? { priorTurns: snapshot.prior_turns } : {}),
            ...(snapshot.tool_responses ? { toolResponses: snapshot.tool_responses } : {}),
            ...(evidence.finalReply === undefined ? {} : { finalReply: evidence.finalReply }),
            ...(result && !dialogue && evidence.actualToolCalls !== undefined
              ? { actualToolCalls: evidence.actualToolCalls }
              : {}),
            ...(artifacts === undefined ? {} : { actualArtifacts: artifacts }),
            ...(basis === undefined ? {} : { replyBasis: basis }),
            ...conversation,
            explanations,
          },
        };
      }
      const heading = cell.is_imported
        ? { imported: true as const, name: redactedName as "[已脱敏导入用例]" }
        : { imported: false as const, name: cell.case_name };
      return { ...summary, ...heading, contentAccess: false };
    });
  }

  async localGraderEvidence(actor: string, p: Path, cli: CliCaseAccess): Promise<GraderEvidence> {
    const evidence = await withTransaction(this.pool, async (client) => {
      const cell = await bindCell(client, actor, p, cli);
      if (cell.tenant_id !== cli.workspaceId) throw new EvaluationRedesignError("NOT_FOUND");
      if (!cell.actor_content_access) throw new EvaluationRedesignError("FORBIDDEN");
      if (!cell.assertion_kinds.includes("local_grader"))
        throw new EvaluationRedesignError("NOT_FOUND");
      const {
        rows: [attempt],
      } = await client.query<Attempt>(
        `SELECT a.* FROM admin_evaluation_cell_attempts a
         JOIN admin_evaluation_cell c ON true
         JOIN agent_evaluation_results r ON
           (r.suite_id,r.evaluation_run_id,r.case_id,r.tenant_id,r.run_id)=
           (c.suite_id,c.evaluation_run_id,c.case_id,c.tenant_id,c.run_id)
         WHERE a.attempt_id=r.evidence_attempt_id`,
      );
      if (!attempt?.has_events) return undefined;
      const { data, allowed } = await readAuditedAttempt(
        client,
        actor,
        p,
        cell,
        attempt,
        async () => {
          const {
            rows: [snapshot],
          } = await client.query<{
            case_name: string;
            input_text: string;
            tool_responses: Content["toolResponses"] | null;
          }>(
            `SELECT snapshot.case_name,snapshot.input_text,responses.tool_responses
             FROM admin_evaluation_cell_snapshot snapshot LEFT JOIN admin_evaluation_cell_tool_responses responses ON true`,
          );
          if (!snapshot) return undefined;
          let count = 0;
          const readMaterial = async (item: Attempt | undefined, input: string) => {
            if (!item?.has_events) return undefined;
            const { finalReply, configuredCalls = [] } = await attemptEvents(client, item);
            if (finalReply === undefined) return undefined;
            const { rows } = await client.query<{
              evidence_json: string | null;
              consumed_at: Date;
            }>(
              `SELECT evidence_json,consumed_at FROM admin_evaluation_local_grader_evidence
             ORDER BY consumed_at,permit_id LIMIT 129`,
            );
            count += rows.length + configuredCalls.length;
            if (count > 128 || rows.some((row) => row.evidence_json === null)) return undefined;
            const calls: Array<{ at: number; call: GraderEvidence["toolCalls"][number] }> = [];
            for (const row of rows) {
              if (row.evidence_json === null || row.evidence_json === "null") continue;
              calls.push({
                at: row.consumed_at.getTime(),
                call: JSON.parse(row.evidence_json) as GraderEvidence["toolCalls"][number],
              });
            }
            for (const row of configuredCalls) {
              const tool = row.payload?.name;
              const configured = snapshot.tool_responses?.find(
                (response) => response.toolName === tool,
              );
              if (!configured || typeof tool !== "string" || !row.occurred_at) return undefined;
              calls.push({
                at: row.occurred_at.getTime(),
                call: {
                  tool,
                  configured: true,
                  ...(row.arguments ? { request: { arguments: row.arguments } } : {}),
                  response: { status: configured.status, body: configured.body },
                },
              });
            }
            return {
              turn: { input, finalReply },
              toolCalls: calls.sort((left, right) => left.at - right.at).map(({ call }) => call),
            };
          };
          const records = await dialogueTurns(client, cell, p);
          const last = await readMaterial(attempt, records.at(-1)?.input ?? snapshot.input_text);
          if (!last) return undefined;
          const earlier = await readEarlierTurns(
            client,
            actor,
            p,
            cell,
            records,
            (item, turn) => readMaterial(item, turn.input),
            "local_grader",
          );
          if (earlier.some((item) => !item)) return undefined;
          const all = [...earlier.filter((item) => item !== undefined), last];
          const material = {
            name: snapshot.case_name,
            input: snapshot.input_text,
            finalReply: last.turn.finalReply,
            turns: all.map((item) => item.turn),
            toolCalls: all.flatMap((item) => item.toolCalls),
          };
          return Buffer.byteLength(JSON.stringify(material)) <= 131072 ? material : undefined;
        },
        "local_grader",
      );
      if (!allowed || !(await cliMayReadCell(client, cell, cli)))
        throw new EvaluationRedesignError("FORBIDDEN");
      return data;
    });
    if (evidence === undefined) throw new EvaluationRedesignError("CONFLICT");
    return evidence;
  }

  trajectory(
    actor: string,
    p: Path,
    q: EvaluationRedesignRequest<"getCaseTrajectory">["query"],
    cli?: CliCaseAccess,
  ): Promise<Trajectory> {
    return withTransaction(this.pool, async (client) => {
      const cell = await bindCell(client, actor, p, cli);
      // 未指定 attemptId 时与详情使用同一评分 Attempt，避免同一用例的回复与轨迹来自不同 Attempt。
      const { rows: attempts } = await client.query<Attempt>(
        "SELECT * FROM admin_evaluation_cell_attempts ORDER BY created_at DESC,attempt_id DESC",
      );
      const judged = (
        await client.query<{ evidence_attempt_id: string | null }>(
          `SELECT r.evidence_attempt_id FROM agent_evaluation_results r
           JOIN admin_evaluation_cell c ON (c.suite_id,c.evaluation_run_id,c.case_id,c.tenant_id,c.run_id)=
             (r.suite_id,r.evaluation_run_id,r.case_id,r.tenant_id,r.run_id)`,
        )
      ).rows[0];
      const attempt = q.attemptId
        ? attempts.find((item) => item.attempt_id === q.attemptId)
        : evidenceAttemptFor(attempts, judged);
      if (q.attemptId && !attempt) throw new EvaluationRedesignError("NOT_FOUND");
      const page = evaluationPage(q.cursor, [
        "trajectory",
        p.suiteId,
        p.batchId,
        p.caseId,
        attempt?.attempt_id ?? null,
      ]);
      const after = page.after == null ? -1 : Number(page.after.slice(4));
      if (
        (page.after !== null && !/^seq_(?:0|[1-9][0-9]*)$/u.test(page.after)) ||
        !Number.isSafeInteger(after) ||
        after < -1
      )
        throw new EvaluationRedesignError("INVALID_REQUEST");
      const limit = q.limit ?? 50;
      const { data: rows, allowed } = await readAuditedAttempt(
        client,
        actor,
        p,
        cell,
        attempt,
        async () =>
          (
            await client.query<Event>(
              `SELECT * FROM admin_evaluation_cell_events WHERE sequence>$1 ORDER BY sequence LIMIT $2`,
              [after, limit + 1],
            )
          ).rows,
      );
      const pagination = {
        evidenceStatus: evidenceStatus(attempt, allowed, cell.run_id),
        ...(attempt ? { attemptId: attempt.attempt_id } : {}),
        ...(rows.length > limit
          ? { nextCursor: page.encode(`seq_${rows[limit - 1]?.sequence}`) }
          : {}),
      };
      const selected = rows.slice(0, limit);
      const gaps = allowed ? evidenceGaps(attempt) : undefined;
      return allowed
        ? {
            ...pagination,
            contentAccess: true,
            ...(gaps ? { evidenceGaps: gaps } : {}),
            events: selected.map((e) => ({ ...eventShape(e), ...eventContent(e) })),
          }
        : { ...pagination, contentAccess: false, events: selected.map(eventShape) };
    });
  }
}
