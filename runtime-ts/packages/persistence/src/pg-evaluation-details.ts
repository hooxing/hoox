import { randomUUID } from "node:crypto";
import { EvaluationRedesignError } from "@hoox/admin-control";
import {
  type EvaluationRedesignRequest,
  evaluationRedactedImportedCaseName as redactedName,
} from "@hoox/protocol";
import {
  recordEvaluationContentAudit,
  resolveActiveEvaluationContentAccess,
} from "./pg-evaluation-import.js";
import {
  type EvaluationData,
  evaluationPage,
  requireEvaluationRole,
} from "./pg-evaluation-suites.js";
import {
  evaluationFinalReply,
  evidenceAttemptFor,
  evidenceBasisOf,
} from "./evaluation-final-reply.js";
import { type Pool, type PoolClient, withTransaction } from "./postgres.js";

type Path = EvaluationRedesignRequest<"getBatchCase">["params"];
type Detail = EvaluationData<"getBatchCase">;
type Trajectory = EvaluationData<"getCaseTrajectory">;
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
type Attempt = {
  attempt_id: string;
  has_events: boolean;
  missing_args: boolean;
  next_event_sequence: string;
};
type Event = {
  sequence: string;
  occurred_at: Date;
  event_type: string;
  call_id: string | null;
  payload: Record<string, unknown> | null;
  arguments: Record<string, unknown> | null;
};
type Result = {
  outcome: Detail["outcome"];
  score: string | null;
  evidence_attempt_id: string | null;
  assertion_results: {
    passed?: boolean;
    score?: number;
    outcome?: Assertion["outcome"];
    reasonCode?: Assertion["reasonCode"];
  }[];
};

async function bindCell(client: PoolClient, actor: string, p: Path) {
  await requireEvaluationRole(client, actor);
  await client.query(
    `SELECT set_config('app.evaluation_cell_suite',$1,true),
    set_config('app.evaluation_cell_batch',$2,true),set_config('app.evaluation_cell_case',$3,true)`,
    [p.suiteId, p.batchId, p.caseId],
  );
  const row = (await client.query<Case>("SELECT * FROM admin_evaluation_cell")).rows[0];
  if (!row) throw new EvaluationRedesignError("NOT_FOUND");
  return row;
}

async function auditCell(
  client: PoolClient,
  actor: string,
  p: Path,
  row: Case,
  attemptId?: string,
) {
  if (!row.actor_content_access || !(await resolveActiveEvaluationContentAccess(client, actor)))
    return;
  const audit = `eval_audit_${randomUUID()}`;
  if (row.source) {
    const { rows } = await client.query<{ definition_id: string }>(
      "SELECT definition_id FROM agent_evaluation_runs WHERE id=$1 AND suite_id=$2",
      [p.batchId, p.suiteId],
    );
    if (!rows[0]) throw new EvaluationRedesignError("NOT_FOUND");
    await recordEvaluationContentAudit(client, {
      actorUserId: actor,
      reason: "评测正文读取",
      cases: [{ source: row.source }],
      definitionId: rows[0].definition_id,
      suiteId: p.suiteId,
      evaluationRunId: p.batchId,
      caseId: p.caseId,
    });
  }
  await client.query(
    `INSERT INTO admin_run_content_access_audits
    (audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary,returned_run_count)
    VALUES($1,$2,$3,$4,$5,jsonb_build_object('reason','评测结果详情','suiteId',$6::text,
      'evaluationRunId',$7::text,'caseId',$8::text),1)`,
    [
      audit,
      actor,
      row.tenant_id,
      row.run_id ?? row.planned_run_id,
      attemptId ?? null,
      p.suiteId,
      p.batchId,
      p.caseId,
    ],
  );
  await client.query(
    "SELECT set_config('app.evaluation_cell_audit',$1,true),set_config('app.run_content_audit_id',$1,true),set_config('app.tenant_id',$2,true)",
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
  return attempt.missing_args ? "partial" : "available";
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
}: Pick<Event, "event_type" | "payload" | "arguments">) {
  if (!payload && !args) return {};
  const { delta, name, type: _type, callId: _callId, ...fields } = payload ?? {};
  return {
    content: {
      ...(typeof delta === "string" &&
      (event_type === "message.delta" || event_type === "thinking.delta")
        ? { [event_type === "thinking.delta" ? "reasoning" : "text"]: delta }
        : {}),
      ...(typeof name === "string" && event_type.startsWith("tool.") ? { toolName: name } : {}),
      ...(args ? { arguments: args } : {}),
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

async function actualToolCalls(client: PoolClient) {
  const budget = await client.query<{ bytes: string; too_many: boolean }>(
    `SELECT COALESCE(sum(octet_length(payload::text)),0)::text AS bytes,
            count(*)>10000 AS too_many FROM admin_evaluation_cell_events`,
  );
  if (
    budget.rows[0] === undefined ||
    budget.rows[0].too_many ||
    Number(budget.rows[0].bytes) > 128 * 1024
  )
    return [];
  const { rows } = await client.query<{
    payload: Record<string, unknown> | null;
    arguments: Record<string, unknown> | null;
  }>(
    `SELECT payload,arguments FROM admin_evaluation_cell_events
     WHERE event_type='tool.started' ORDER BY sequence LIMIT 129`,
  );
  if (rows.length > 128) return [];
  return rows.flatMap(({ payload, arguments: args }) =>
    typeof payload?.name === "string"
      ? [{ toolName: payload.name, ...(args ? { arguments: args } : {}) }]
      : [],
  );
}

async function actualArtifacts(client: PoolClient) {
  const { rows } = await client.query<{ name: string | null; media_type: string | null }>(
    "SELECT name,media_type FROM admin_evaluation_artifact_evidence LIMIT 129",
  );
  if (rows.length > 128) return [];
  return rows.flatMap(({ name, media_type }) =>
    name !== null && media_type !== null ? [{ name, mediaType: media_type }] : [],
  );
}

export class PgEvaluationDetails {
  constructor(private readonly pool: Pool) {}

  detail(
    actor: string,
    p: Path,
    metrics: (client: PoolClient) => Promise<Detail["metrics"]>,
  ): Promise<Detail> {
    return withTransaction(this.pool, async (client) => {
      const cell = await bindCell(client, actor, p);
      const { rows: attempts } = await client.query<Attempt>(
        "SELECT * FROM admin_evaluation_cell_attempts ORDER BY created_at DESC,attempt_id DESC",
      );
      const result = (
        await client.query<Result>(`SELECT r.outcome,r.score,r.assertion_results,r.evidence_attempt_id FROM agent_evaluation_results r
        JOIN admin_evaluation_cell c ON (c.suite_id,c.evaluation_run_id,c.case_id,c.tenant_id,c.run_id)=
          (r.suite_id,r.evaluation_run_id,r.case_id,r.tenant_id,r.run_id)`)
      ).rows[0];
      // 评分记录的 Attempt ID 是唯一事实来源，规则见 evidenceAttemptFor。
      const attempt = evidenceAttemptFor(attempts, result);
      const basis = evidenceBasisOf(result);
      await auditCell(client, actor, p, cell, attempt?.attempt_id);
      const {
        rows: [snapshot],
      } = await client.query<{
        case_name: string;
        input_text: string;
        assertions: Content["assertions"];
        attachments: Content["attachments"];
        source: Content["source"] | null;
      }>("SELECT * FROM admin_evaluation_cell_snapshot");
      const explanations = snapshot
        ? (
            await client.query<{ assertionIndex: number; reason: string }>(
              `SELECT f.assertion_index AS "assertionIndex",left(f.reason,2000) AS reason
         FROM agent_evaluation_model_review_results f JOIN admin_evaluation_cell c
           ON (c.evaluation_run_id,c.suite_id,c.case_id,c.tenant_id,c.run_id,c.generation)=
              (f.evaluation_run_id,f.suite_id,f.case_id,f.tenant_id,f.run_id,f.generation)
         WHERE c.body_access ORDER BY f.assertion_index`,
            )
          ).rows
        : [];
      let finalReply: string | undefined;
      if (snapshot && attempt) {
        await client.query("SELECT set_config('app.evaluation_cell_attempt',$1,true)", [
          attempt.attempt_id,
        ]);
        // 与取证相同的整 Attempt 预算（pg-admin-run-explorer 的 auditedEvents）：超过则不展示回复，
        // 保证详情不会展示评分者看不到的内容，也不把超大载荷拉进 Node 内存。
        const budget = await client.query<{ bytes: string; too_many: boolean }>(
          `SELECT COALESCE(sum(octet_length(payload::text)),0)::text AS bytes,
                  count(*)>10000 AS too_many
             FROM admin_evaluation_cell_events`,
        );
        const withinBudget =
          budget.rows[0] !== undefined &&
          !budget.rows[0].too_many &&
          Number(budget.rows[0].bytes) <= 128 * 1024;
        if (withinBudget) {
          const { rows } = await client.query<{ type: string; payload: Record<string, unknown> }>(
            `SELECT event_type AS type,payload FROM admin_evaluation_cell_events
             WHERE kind='agent_event' AND event_type IN ('message.delta','message.completed')
             ORDER BY sequence`,
          );
          const reply = evaluationFinalReply(rows).finalText;
          if (reply !== undefined && Buffer.byteLength(reply, "utf8") <= 32 * 1024)
            finalReply = reply;
        }
      }
      const metric = await metrics(client);
      const modelGenerationMs = cell.run_id
        ? (
            await client.query<{ duration_ms: string | null }>(
              "SELECT model_generation_ms AS duration_ms FROM admin_evaluation_selected_run_usage WHERE evaluation_run_id=$1 AND case_id=$2",
              [p.batchId, p.caseId],
            )
          ).rows[0]?.duration_ms
        : null;
      const allowed = (await finalAccess(client, actor)) && !!snapshot;
      const assertions = cell.assertion_kinds.map((kind, assertionIndex): Assertion => {
        const entry = result?.assertion_results[assertionIndex];
        const outcome =
          entry?.outcome ??
          (typeof entry?.passed === "boolean" &&
          (kind !== "model_score" || entry.score !== undefined)
            ? entry.passed
              ? "passed"
              : "failed"
            : "unknown");
        const reasonCode =
          entry?.reasonCode ??
          (outcome === "unknown"
            ? !entry && cell.status === "failed"
              ? "run_not_succeeded"
              : kind === "model_score"
                ? "review_unavailable"
                : "evidence_unavailable"
            : undefined);
        return {
          assertionIndex,
          outcome,
          ...(entry?.score === undefined ? {} : { score: entry.score }),
          ...(reasonCode ? { reasonCode } : {}),
        };
      });
      const summary = {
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
      if (allowed)
        return {
          ...summary,
          name: snapshot.case_name,
          imported: cell.is_imported,
          contentAccess: true,
          content: {
            inputText: snapshot.input_text,
            assertions: snapshot.assertions,
            attachments: snapshot.attachments,
            ...(snapshot.source ? { source: snapshot.source } : {}),
            ...(finalReply === undefined ? {} : { finalReply }),
            ...(attempt ? { actualToolCalls: await actualToolCalls(client) } : {}),
            ...(attempt ? { actualArtifacts: await actualArtifacts(client) } : {}),
            ...(basis === undefined ? {} : { replyBasis: basis }),
            explanations,
          },
        };
      const heading = cell.is_imported
        ? { imported: true as const, name: redactedName as "[已脱敏导入用例]" }
        : { imported: false as const, name: cell.case_name };
      return { ...summary, ...heading, contentAccess: false };
    });
  }

  trajectory(
    actor: string,
    p: Path,
    q: EvaluationRedesignRequest<"getCaseTrajectory">["query"],
  ): Promise<Trajectory> {
    return withTransaction(this.pool, async (client) => {
      const cell = await bindCell(client, actor, p);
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
      await auditCell(client, actor, p, cell, attempt?.attempt_id);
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
      await client.query("SELECT set_config('app.evaluation_cell_attempt',$1,true)", [
        attempt?.attempt_id ?? "",
      ]);
      const { rows } = await client.query<Event>(
        `SELECT sequence,occurred_at,event_type,call_id,payload,arguments
        FROM admin_evaluation_cell_events WHERE sequence>$1 ORDER BY sequence LIMIT $2`,
        [after, limit + 1],
      );
      const allowed = await finalAccess(client, actor);
      const pagination = {
        evidenceStatus: evidenceStatus(attempt, allowed, cell.run_id),
        ...(attempt ? { attemptId: attempt.attempt_id } : {}),
        ...(rows.length > limit
          ? { nextCursor: page.encode(`seq_${rows[limit - 1]?.sequence}`) }
          : {}),
      };
      const selected = rows.slice(0, limit);
      return allowed
        ? {
            ...pagination,
            contentAccess: true,
            events: selected.map((e) => ({ ...eventShape(e), ...eventContent(e) })),
          }
        : { ...pagination, contentAccess: false, events: selected.map(eventShape) };
    });
  }
}
