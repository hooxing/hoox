import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { PgWebhookRepository } from "../../runtime-ts/packages/persistence/src/pg-webhooks.js";
import {
  type PoolClient,
  withTenantTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import { WebhookSecretCipher } from "../../runtime-ts/packages/persistence/src/webhook-crypto.js";
import type { createIsolationDatabase, seedIsolationTenants } from "./tenant-isolation-fixture.js";

type Database = Awaited<ReturnType<typeof createIsolationDatabase>>;
type Tenants = Awaited<ReturnType<typeof seedIsolationTenants>>;

const readers = {
  runtimeRole: [
    "admin_cli_playground_principal",
    "identity_registration_default",
    "installation_status",
    "parked_scheduled_run_input",
    "playground_acceptance_scope",
    "public_branding",
    "public_user_app_features",
    "public_user_app_settings",
    "runtime_evaluation_local_grader_runs",
    "runtime_evaluation_tool_evidence_runs",
    "runtime_evaluation_tool_responses",
    "runtime_external_tool_permit_gate",
    "runtime_title_model_reference",
    "user_app_cloud_drive_gate",
    "user_app_personalization_gate",
    "user_app_run_effect_gate",
    "user_app_sandbox_resource_gate",
    "user_app_scheduled_tasks_gate",
    "user_app_skill_center_write_gate",
    "user_app_teams_runtime_gate",
  ],
  adminControlRole: [
    "admin_access_token_lifetimes",
    "admin_agent_metrics_hourly",
    "admin_cli_user_app_runs",
    "admin_evaluation_argument_review",
    "admin_evaluation_artifact_evidence",
    "admin_evaluation_case_projection",
    "admin_evaluation_case_dialogue",
    "admin_evaluation_turns",
    "admin_evaluation_turn_summary",
    "admin_evaluation_case_tool_responses",
    "admin_evaluation_cell",
    "admin_evaluation_cell_artifacts",
    "admin_evaluation_cell_attempts",
    "admin_evaluation_cell_events",
    "admin_evaluation_cell_snapshot",
    "admin_evaluation_cell_tool_responses",
    "admin_evaluation_execution_case",
    "admin_evaluation_executor_scope",
    "admin_evaluation_job_projection",
    "admin_evaluation_local_grader_evidence",
    "admin_evaluation_matrix_cells",
    "admin_evaluation_queue",
    "admin_evaluation_review_executor",
    "admin_evaluation_review_job",
    "admin_evaluation_review_reservation_actor",
    "admin_evaluation_review_usage",
    "admin_evaluation_reviewer_differences",
    "admin_evaluation_reviewer_tool_opt_in",
    "admin_evaluation_reviewer_tool_results",
    "admin_evaluation_run_usage",
    "admin_evaluation_sample_group_cases",
    "admin_evaluation_selected_run_usage",
    "admin_evaluation_settlement_attempt",
    "admin_integration_team_admission",
    "admin_integration_tenant_directory",
    "admin_model_usage_observations",
    "admin_run_archived_threads",
    "admin_run_artifacts",
    "admin_run_directory",
    "admin_run_event_content",
    "admin_run_event_outline",
    "admin_run_feedback_content",
    "admin_run_import_attachments",
    "admin_run_import_event_content",
    "admin_run_import_input_content",
    "admin_run_model_call_failures",
    "admin_run_screening_auto",
    "admin_run_screening_context",
    "admin_run_screening_group_agents",
    "admin_run_screening_groups",
    "admin_run_screening_inputs",
    "admin_run_screening_list",
    "admin_run_screening_negative_feedback",
    "admin_run_screening_pending",
    "admin_run_screening_terminal_runs",
    "admin_run_trajectory_content",
    "admin_run_trajectory_directory",
    "admin_runtime_statistics",
    "admin_user_app_run_origins",
    "admin_user_directory",
    "evaluation_released_attachment_candidates",
    "expired_evaluation_argument_evidence",
    "expired_evaluation_local_grader_evidence",
    "external_tool_selectable_versions",
    "feature_team_creator_accounts",
    "feature_team_invitation_mail_configuration",
    "identity_registration_default",
  ],
  teamCoordinatorRole: [
    "team_active_member_profiles",
    "team_actor_creations",
    "team_actor_personal_tenant",
    "team_actor_policy",
    "team_invitation_actor_mailbox",
    "team_invitation_email_pending_count",
    "team_invitation_mail_delivery_queue",
    "team_invitation_mail_delivery_scope",
    "team_invitation_mail_owned_lease",
    "team_invitation_verified_mailbox",
    "team_link_invitation_join_proof",
    "team_link_inviter_display",
    "team_link_member_totals",
    "team_link_scope_proof",
    "user_app_personalization_gate",
  ],
  evaluationRole: [
    "evaluation_approved_attachment_copies",
    "evaluation_attachment_command_view",
    "evaluation_run_command",
    "evaluation_turn_command",
    "evaluation_staging_cleanup_candidates_view",
    "user_app_skill_center_write_gate",
  ],
  workerCoordinatorRole: ["worker_run_external_tool_snapshots"],
  trajectoryDirectoryRole: ["run_trajectory_cleanup_tenants", "scheduler_retention_tenants"],
  webhookDispatcherRole: ["webhook_paused_team_tenants"],
} as const;

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export async function readAuditView<Row extends object>(
  database: Database,
  role: keyof Database["roles"],
  scope: { tenantId: string; userId?: string },
  sql: string,
  settings: Record<string, string> = {},
) {
  return withViewRole(
    database,
    role,
    scope,
    async (client) => {
      const result = await client.query<Row>(sql);
      return result.rows;
    },
    settings,
  );
}

export async function withViewRole<Result>(
  database: Database,
  role: keyof Database["roles"],
  scope: { tenantId: string; userId?: string },
  operation: (client: PoolClient) => Promise<Result>,
  settings: Record<string, string> = {},
) {
  return withTenantTransaction(database.admin, scope, async (client) => {
    await client.query(`SET LOCAL ROLE ${quote(database.roles[role])}`);
    for (const [key, value] of Object.entries(settings)) {
      await client.query("SELECT set_config($1,$2,true)", [key, value]);
    }
    return operation(client);
  });
}

export async function verifyViewReaders(database: Database) {
  const { rows: views } = await database.admin.query<{ name: string }>(
    `SELECT relname AS name FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind IN ('v','m') ORDER BY relname`,
    [database.schema],
  );
  expect(views.length).toBeGreaterThanOrEqual(95);
  const expected: Partial<Record<keyof Database["roles"], readonly string[]>> = readers;
  const all = views.map(({ name }) => name);
  for (const role of Object.keys(database.roles) as (keyof Database["roles"])[]) {
    await withTenantTransaction(database.admin, { tenantId: "missing_tenant" }, async (client) => {
      await client.query(`SET LOCAL ROLE ${quote(database.roles[role])}`);
      const { rows } = await client.query<{ name: string; column: string }>(
        `SELECT DISTINCT ON (view.relname) view.relname AS name, col.attname AS "column"
           FROM pg_class view JOIN pg_attribute col ON col.attrelid=view.oid AND col.attnum>0 AND NOT col.attisdropped
          WHERE view.relnamespace=$1::regnamespace AND view.relkind IN ('v','m')
            AND has_column_privilege(view.oid,col.attnum,'SELECT')
          ORDER BY view.relname,col.attnum`,
        [database.schema],
      );
      expect(
        rows.map(({ name }) => name),
        role,
      ).toEqual(role === "migratorRole" ? all : [...(expected[role] ?? [])].sort());
      for (const { name, column } of rows) {
        await expect(
          client.query(`SELECT ${quote(column)} FROM ${quote(name)} LIMIT 1`),
          `${role} ${name}`,
        ).resolves.toBeDefined();
      }
    });
  }
}

export async function verifyInvitationMailViews(database: Database, tenants: Tenants) {
  const role = "teamCoordinatorRole";
  const sides = [tenants.a, tenants.b];
  const deliveries = await Promise.all(
    sides.map(async (side) => {
      const email = `${side.owner.user.id}@example.invalid`;
      const identityId = `mail_${side.owner.user.id}`;
      await database.admin.query(
        "INSERT INTO better_auth_users(id,name,email,email_verified,created_at,updated_at) VALUES ($1,$1,$2,true,now(),now())",
        [identityId, email],
      );
      await database.admin.query(
        "UPDATE user_accounts SET better_auth_user_id=$2 WHERE user_id=$1",
        [side.owner.user.id, identityId],
      );
      const mailbox = "SELECT normalized_email FROM team_invitation_actor_mailbox";
      const verified = "SELECT normalized_email FROM team_invitation_verified_mailbox";
      expect(await readAuditView(database, role, side.teamScope, mailbox)).toEqual([
        { normalized_email: email },
      ]);
      expect(await readAuditView(database, role, side.teamScope, verified)).toEqual([]);
      await database.admin.query(
        "INSERT INTO better_auth_mailbox_proofs(better_auth_user_id,verified_email) VALUES ($1,$2)",
        [identityId, email],
      );
      const otherTeam = sides.find((other) => other !== side)?.teamId;
      if (!otherTeam) throw new Error("缺少另一团队的邮件夹具");
      expect(
        await readAuditView(database, role, { ...side.teamScope, tenantId: otherTeam }, verified),
      ).toEqual([{ normalized_email: email }]);

      const invite = await tenants.invitations.createEmail({
        scope: side.teamScope,
        role: "member",
        email: `${side.teamId}@example.invalid`,
        commandId: randomUUID(),
      });
      if (invite.outcome !== "succeeded") throw new Error(`邮件邀请未创建：${invite.outcome}`);
      return { side, otherTeam, invitationId: invite.value.id, lease: randomUUID() };
    }),
  );

  const queue = "SELECT * FROM team_invitation_mail_delivery_queue ORDER BY tenant_id";
  const pending = "SELECT active_count FROM team_invitation_email_pending_count";
  for (const { side, otherTeam } of deliveries) {
    expect(await readAuditView(database, role, side.teamScope, pending)).toEqual([
      { active_count: 1 },
    ]);
    expect(
      await readAuditView(database, role, { ...side.teamScope, tenantId: otherTeam }, pending),
    ).toEqual([]);
    expect(await readAuditView(database, role, side.teamScope, queue)).toEqual([]);
    expect(
      await readAuditView(database, role, side.teamScope, queue, {
        "app.team_link_mode": "mail_scan",
      }),
    ).toEqual(
      deliveries.map(({ side, invitationId }) => ({
        tenant_id: side.teamId,
        invitation_id: invitationId,
        created_at: expect.any(Date),
      })),
    );
  }

  for (const { side, otherTeam, invitationId, lease } of deliveries) {
    await database.admin.query(
      `UPDATE team_invitation_mail_outbox SET status='sending',lease_id=$3,
         lease_until=clock_timestamp()+interval '5 minutes' WHERE tenant_id=$1 AND invitation_id=$2`,
      [side.teamId, invitationId, lease],
    );
    const settings = {
      "app.team_link_mode": "mail_send",
      "app.team_mail_delivery_id": invitationId,
      "app.team_mail_lease_id": lease,
    };
    const withLease = "SELECT * FROM team_invitation_mail_owned_lease";
    const projection = "SELECT * FROM team_invitation_mail_delivery_scope";
    expect(await readAuditView(database, role, side.teamScope, withLease, settings)).toEqual([
      { tenant_id: side.teamId, invitation_id: invitationId },
    ]);
    expect(await readAuditView(database, role, side.teamScope, projection, settings)).toEqual([
      { proof_digest: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    for (const view of [withLease, projection]) {
      expect(await readAuditView(database, role, { tenantId: otherTeam }, view, settings)).toEqual(
        [],
      );
      expect(
        await readAuditView(database, role, side.teamScope, view, {
          ...settings,
          "app.team_mail_lease_id": randomUUID(),
        }),
      ).toEqual([]);
    }
  }
}

export async function verifyTenantDirectoryViews(
  database: Database,
  { a, b }: Tenants,
  runs: ReadonlyMap<string, { runId: string; attemptId: string }>,
) {
  const scopes = [a.owner.scope, b.owner.scope] as const;
  const personalRows = scopes.map(({ tenantId }) => ({ tenant_id: tenantId }));
  const teamRows = [a, b].map(({ teamId }) => ({ tenant_id: teamId }));
  const webhook = new PgWebhookRepository(database.runtime);
  const cipher = new WebhookSecretCipher("5c".repeat(32));
  for (const [index, side] of [a, b].entries()) {
    const { tenantId } = side.owner.scope;
    const run = runs.get(tenantId);
    if (!run) throw new Error(`缺少轨迹运行夹具 ${tenantId}`);
    const result = await database.admin.query(
      `INSERT INTO run_trajectory_entries (tenant_id,thread_id,run_id,attempt_id,agent_thread_id,
         agent_turn_id,sequence,source,event_type,occurred_at,monotonic_offset_ms,sha256,size,
         persistence_status,blob_operation_id,expires_at)
       SELECT tenant_id,thread_id,run_id,attempt_id,'','',1,'runtime','audit_fixture',now(),0,$3,0,
              'pending','trace-'||$3,now() FROM execution_attempts WHERE tenant_id=$1 AND attempt_id=$2`,
      [tenantId, run.attemptId, `${index + 1}`.repeat(64)],
    );
    expect(result.rowCount).toBe(1);
    const id = `fixture_paused_${side.teamId}`;
    await webhook.create({
      scope: side.teamScope,
      id,
      name: "测试团队订阅",
      endpointUrl: "https://webhook.example.invalid/complete",
      eventTypes: ["run.succeeded"],
      secret: cipher.encrypt(side.teamId, id, "fixture-only"),
    });
  }
  for (const scope of scopes) {
    for (const [view, expected] of [
      ["run_trajectory_cleanup_tenants", personalRows],
      ["scheduler_retention_tenants", [...personalRows, ...teamRows]],
    ] as const) {
      const rows = await readAuditView(
        database,
        "trajectoryDirectoryRole",
        scope,
        `SELECT * FROM ${view}`,
      );
      expect(rows).toEqual(expect.arrayContaining([...expected]));
      for (const row of rows) expect(Object.keys(row)).toEqual(["tenant_id"]);
    }
  }
  const paused = "SELECT * FROM webhook_paused_team_tenants ORDER BY tenant_id";
  expect(await readAuditView(database, "webhookDispatcherRole", scopes[0], paused)).toEqual([]);
  await database.admin.query("UPDATE user_app_feature_settings SET teams=false WHERE singleton");
  try {
    for (const scope of scopes) {
      expect(await readAuditView(database, "webhookDispatcherRole", scope, paused)).toEqual(
        teamRows,
      );
    }
  } finally {
    await database.admin.query("UPDATE user_app_feature_settings SET teams=true WHERE singleton");
  }
}

export async function verifyEvaluationCommandViews(database: Database, { a, b }: Tenants) {
  const role = "evaluationRole";
  const cases = await Promise.all(
    [a, b].map(async (side, index) => {
      const scope = side.owner.scope;
      const suiteId = `view_suite_${scope.tenantId}`;
      const batchId = `view_batch_${scope.tenantId}`;
      const caseId = `view_case_${scope.tenantId}`;
      const runId = `view_plan_${scope.tenantId}`;
      const attemptId = `view_attempt_${scope.tenantId}`;
      const nextEventSequence = index + 1;
      const copyId = `view_copy_${scope.tenantId}`;
      const suiteLease = randomUUID();
      const commandId = `view_cleanup_${scope.tenantId}`;
      const cleanupToken = randomUUID();
      const digest = `${index + 7}`.repeat(64);
      const operationId = `deliver-eval-${digest}`;
      const snapshot = {
        inputText: `合成评测输入 ${scope.tenantId}`,
        attachments: [{ kind: "protected_copy", copyId }],
      };
      await database.admin.query(
        `INSERT INTO platform_control_operators(user_id,role,status) VALUES ($1,'admin','active')
         ON CONFLICT (user_id) DO NOTHING`,
        [scope.userId],
      );
      await database.admin.query(
        `INSERT INTO agent_evaluation_suites (id,definition_id,name,created_by)
         VALUES ($1,'agent_default',$1,$2)`,
        [suiteId, scope.userId],
      );
      await database.admin.query(
        "INSERT INTO agent_evaluation_cases(id,suite_id,name,input_text) VALUES ($1,$2,$1,$3)",
        [caseId, suiteId, snapshot.inputText],
      );
      await database.admin.query(
        `INSERT INTO agent_evaluation_runs(id,definition_id,suite_id,suite_version,revision_id,
           status,max_concurrency,total_cases,created_by,tenant_id)
         VALUES ($1,'agent_default',$2,1,'agent_default_revision_1','running',1,1,$3,$4)`,
        [batchId, suiteId, scope.userId, scope.tenantId],
      );
      await database.admin.query(
        `INSERT INTO agent_evaluation_case_jobs(evaluation_run_id,suite_id,case_id,status,tenant_id,
           planned_run_id,case_snapshot,case_name,assertions_snapshot,claim_token,generation,lease_until)
         VALUES ($1,$2,$3,'starting',$4,$5,$6,$3,'[]',$7,1,now()+interval '5 minutes')`,
        [batchId, suiteId, caseId, scope.tenantId, runId, snapshot, suiteLease],
      );
      const runSeed = await database.admin.query(
        `WITH evaluation_run AS (
           INSERT INTO runs(tenant_id,id,thread_id,origin,status,created_at,updated_at)
           SELECT tenant_id,$3,thread_id,'evaluation','succeeded',now(),now()
             FROM run_execution_inputs WHERE tenant_id=$1 AND run_id=$2
           RETURNING tenant_id,id,thread_id
         ), input AS (
           INSERT INTO run_execution_inputs(tenant_id,run_id,thread_id,workspace_id,root_run_id,
                                            input_text,initial_projection,initial_projection_digest)
           SELECT run.tenant_id,run.id,run.thread_id,source.workspace_id,run.id,$4,
                  source.initial_projection,source.initial_projection_digest
             FROM evaluation_run run JOIN run_execution_inputs source ON source.tenant_id=run.tenant_id
            WHERE source.run_id=$2 RETURNING tenant_id,run_id,thread_id,workspace_id,root_run_id
         )
         INSERT INTO execution_attempts(tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id,
                                        status,stage,finished_at,next_event_sequence)
         SELECT tenant_id,$5,run_id,thread_id,workspace_id,root_run_id,'succeeded','finished',now(),$6 FROM input`,
        [
          scope.tenantId,
          `run_lifecycle_${scope.tenantId}`,
          runId,
          snapshot.inputText,
          attemptId,
          nextEventSequence,
        ],
      );
      expect(runSeed.rowCount).toBe(1);
      await database.admin.query(
        `INSERT INTO agent_evaluation_batch_attachments(evaluation_run_id,case_id,copy_id,name,
           media_type,size_bytes,sha256,incarnation_id,physical_object_key)
         SELECT $1,$2,copy.id,copy.id,'text/plain',1,$5,gen_random_uuid(),'fixture/'||copy.id
           FROM (VALUES ($3::text),($4::text)) copy(id)`,
        [batchId, caseId, copyId, `${copyId}_unapproved`, digest],
      );
      await database.admin.query(
        `INSERT INTO agent_evaluation_materialization_staging(tenant_id,evaluation_run_id,planned_run_id,
           case_id,copy_id,generation,claim_token,blob_operation_id,state,lease_until)
         VALUES ($1,$2,$3,$4,$5,1,$6,$7,'release_pending',now())`,
        [scope.tenantId, batchId, runId, caseId, copyId, suiteLease, operationId],
      );
      await database.admin.query(
        `INSERT INTO agent_evaluation_attachment_commands(command_id,command_token,action,status,expires_at)
         VALUES ($1,$2,'cleanup_staging','issued',now()+interval '5 minutes')`,
        [commandId, cleanupToken],
      );
      return {
        scope,
        batchId,
        caseId,
        runId,
        attemptId,
        nextEventSequence,
        copyId,
        snapshot,
        suiteLease,
        commandId,
        cleanupToken,
        operationId,
      };
    }),
  );
  for (const {
    scope,
    batchId,
    caseId,
    runId,
    attemptId,
    nextEventSequence,
    copyId,
    snapshot,
    suiteLease,
    commandId,
    cleanupToken,
  } of cases) {
    const other = scope.tenantId === a.owner.scope.tenantId ? b.owner.scope : a.owner.scope;
    const settings = {
      "app.evaluation_batch": batchId,
      "app.evaluation_token": suiteLease,
      "app.evaluation_generation": "1",
    };
    const review = "SELECT evaluation_run_id,case_id,input_text FROM admin_evaluation_review_job";
    expect(await readAuditView(database, "adminControlRole", scope, review, settings)).toEqual([
      { evaluation_run_id: batchId, case_id: caseId, input_text: snapshot.inputText },
    ]);
    for (const wrongScope of [
      { ...scope, tenantId: other.tenantId },
      { ...scope, userId: other.userId },
    ]) {
      expect(
        await readAuditView(database, "adminControlRole", wrongScope, review, settings),
      ).toEqual([]);
    }
    expect(
      await readAuditView(database, "adminControlRole", scope, review, {
        ...settings,
        "app.evaluation_token": randomUUID(),
      }),
    ).toEqual([]);
    const settlement = "SELECT next_event_sequence::int FROM admin_evaluation_settlement_attempt";
    for (const viewScope of [scope, { ...scope, tenantId: other.tenantId }]) {
      const auditId = `settlement_${randomUUID()}`;
      const result = await withViewRole(database, "adminControlRole", viewScope, async (client) => {
        await client.query(
          `INSERT INTO admin_run_content_access_audits(audit_id,actor_user_id,tenant_id,run_id,attempt_id,query_summary)
           VALUES ($1,$2,$3,$4,$5,'{"reason":"评测结算"}')`,
          [auditId, scope.userId, scope.tenantId, runId, attemptId],
        );
        await client.query("SELECT set_config('app.run_content_audit_id',$1,true)", [auditId]);
        return client.query(settlement);
      });
      expect(result.rows).toEqual(
        viewScope === scope ? [{ next_event_sequence: nextEventSequence }] : [],
      );
      expect(
        await readAuditView(database, "adminControlRole", scope, settlement, {
          "app.run_content_audit_id": auditId,
        }),
      ).toEqual([]);
    }
    for (const [query, expected] of [
      [
        "SELECT planned_run_id,case_snapshot FROM evaluation_run_command",
        { planned_run_id: runId, case_snapshot: snapshot },
      ],
      [
        "SELECT planned_run_id,copy_id FROM evaluation_approved_attachment_copies",
        { planned_run_id: runId, copy_id: copyId },
      ],
    ] as const) {
      expect(await readAuditView(database, role, scope, query, settings)).toEqual([expected]);
      expect(
        await readAuditView(
          database,
          role,
          { ...scope, tenantId: other.tenantId },
          query,
          settings,
        ),
      ).toEqual([]);
      expect(
        await readAuditView(database, role, { ...scope, userId: other.userId }, query, settings),
      ).toEqual([]);
      expect(
        await readAuditView(database, role, scope, query, {
          ...settings,
          "app.evaluation_generation": "2",
        }),
      ).toEqual([]);
    }
    const attachment = "SELECT command_id,action FROM evaluation_attachment_command_view";
    const staging = "SELECT * FROM evaluation_staging_cleanup_candidates_view ORDER BY tenant_id";
    const attachmentSettings = { "app.evaluation_attachment_token": cleanupToken };
    expect(await readAuditView(database, role, scope, attachment, attachmentSettings)).toEqual([
      { command_id: commandId, action: "cleanup_staging" },
    ]);
    expect(await readAuditView(database, role, scope, attachment)).toEqual([]);
    expect(await readAuditView(database, role, scope, staging, attachmentSettings)).toEqual(
      cases.map(({ scope, operationId }) => ({
        tenant_id: scope.tenantId,
        blob_operation_id: operationId,
        updated_at: expect.any(Date),
      })),
    );
    expect(await readAuditView(database, role, scope, staging)).toEqual([]);
  }
}
