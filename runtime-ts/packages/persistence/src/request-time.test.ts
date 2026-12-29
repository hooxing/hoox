import {
  digestCanonical,
  runId,
  sha256Digest,
  tenantId,
  threadId,
  userId,
  workspaceId,
} from "@hoox/domain";
import { rolloutProjectionDigest } from "@hoox/run-contracts/mutation-protocol";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import type { BlobStore } from "./blob-store.js";
import { PgExecutionPersistence } from "./pg-run-worker-state.js";
import { PgThreadForkRepository } from "./pg-team-collaboration.js";
import {
  PgThreadContextHistoryRepository,
  PgThreadContextReadRepository,
} from "./thread-context.js";

const unusedBlobs = {} as unknown as BlobStore;

describe("用户轮次请求时间持久化与边界隔离", () => {
  it("listMessages 默认不暴露 requestTime，仅内部显式请求（分支复制）时带出原值", async () => {
    const userBody = {
      role: "user",
      text: "今天几号？",
      requestTime: { date: "2026-12-26", weekday: "Saturday", timeZone: "Asia/Shanghai" },
    };
    const pool = {
      connect: async () => ({
        query: async (sql: string) => {
          if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") {
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes("set_config")) return { rows: [], rowCount: 1 };
          if (sql.includes("SELECT thread.has_client_tool_history")) {
            return { rows: [{ has_client_tool_history: false }], rowCount: 1 };
          }
          if (sql.includes("FROM thread_context_entries")) {
            return {
              rows: [
                {
                  sequence: "1",
                  run_id: "run_1",
                  kind: "user_message",
                  tool_call_id: null,
                  tool_name: null,
                  body_inline: userBody,
                  body_reference_id: null,
                  body_sha256: digestCanonical(userBody),
                  body_size: String(Buffer.byteLength(JSON.stringify(userBody), "utf8")),
                  body_incarnation_id: null,
                  body_physical_object_key: null,
                  occurred_at: "2026-12-26T02:00:00.000Z",
                },
              ],
              rowCount: 1,
            };
          }
          throw new Error(`未预期的 SQL: ${sql}`);
        },
        release: () => undefined,
      }),
    } as unknown as Pool;

    const repo = new PgThreadContextReadRepository(pool, unusedBlobs);
    const scope = { tenantId: tenantId("tenant_1"), userId: userId("user_1") };
    const publicRead = await repo.listMessages({
      scope,
      threadId: threadId("thread_1"),
      after: 0,
      limit: 50,
    });
    expect(publicRead.outcome).toBe("found");
    if (publicRead.outcome !== "found") return;
    expect(publicRead.items).toEqual([
      {
        sequence: 1,
        runId: "run_1",
        role: "user",
        text: "今天几号？",
        createdAt: "2026-12-26T02:00:00.000Z",
      },
    ]);
    const firstPublic = publicRead.items[0];
    expect(firstPublic).toBeDefined();
    expect(firstPublic && "requestTime" in firstPublic).toBe(false);

    const forkRead = await repo.listMessages({
      scope,
      threadId: threadId("thread_1"),
      after: 0,
      limit: 50,
      includeRequestTime: true,
    });
    expect(forkRead.outcome).toBe("found");
    if (forkRead.outcome !== "found") return;
    expect(forkRead.items[0]).toMatchObject({
      role: "user",
      text: "今天几号？",
      requestTime: { date: "2026-12-26", weekday: "Saturday", timeZone: "Asia/Shanghai" },
    });
  });

  it("readActiveHistory 原样还原带与不带 requestTime 的历史用户消息", async () => {
    const legacyBody = { role: "user", text: "升级前消息" };
    const datedBody = {
      role: "user",
      text: "升级后消息",
      requestTime: { date: "2026-12-26", weekday: "Saturday", timeZone: "UTC" },
    };
    const pool = {
      connect: async () => ({
        query: async (sql: string) => {
          if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") {
            return { rows: [], rowCount: 0 };
          }
          if (
            sql.includes("set_config") ||
            sql.includes("INSERT INTO thread_context_history_audits")
          ) {
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes("FROM execution_attempts")) {
            return { rows: [{}], rowCount: 1 };
          }
          if (sql.includes("FROM thread_context_compaction_checkpoints")) {
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes("WITH current_agent AS MATERIALIZED")) {
            return {
              rows: [
                {
                  sequence: "1",
                  kind: "user_message",
                  tool_call_id: null,
                  tool_name: null,
                  body_inline: legacyBody,
                  body_reference_id: null,
                  body_sha256: digestCanonical(legacyBody),
                  body_size: String(Buffer.byteLength(JSON.stringify(legacyBody), "utf8")),
                  body_incarnation_id: null,
                  body_physical_object_key: null,
                  occurred_at: "2026-12-25T02:00:00.000Z",
                  derived_input: null,
                  handoff: false,
                },
                {
                  sequence: "2",
                  kind: "user_message",
                  tool_call_id: null,
                  tool_name: null,
                  body_inline: datedBody,
                  body_reference_id: null,
                  body_sha256: digestCanonical(datedBody),
                  body_size: String(Buffer.byteLength(JSON.stringify(datedBody), "utf8")),
                  body_incarnation_id: null,
                  body_physical_object_key: null,
                  occurred_at: "2026-12-26T02:00:00.000Z",
                  derived_input: null,
                  handoff: false,
                },
              ],
              rowCount: 2,
            };
          }
          throw new Error(`未预期的 SQL: ${sql}`);
        },
        release: () => undefined,
      }),
    } as unknown as Pool;

    const repo = new PgThreadContextHistoryRepository(pool, unusedBlobs);
    const result = await repo.readActiveHistory({
      scope: {
        tenantId: tenantId("tenant_1"),
        threadId: threadId("thread_1"),
        runId: runId("run_2"),
        rootRunId: runId("run_2"),
        workspaceId: workspaceId("ws_1"),
      },
      attemptId: "attempt_2",
      throughSequence: 2,
      compatibilityDigest: sha256Digest("0".repeat(64)),
    });
    expect(result.outcome).toBe("ready");
    if (result.outcome !== "ready") return;
    expect(result.history.messages[0]).toEqual({
      sequence: 1,
      role: "user",
      text: "升级前消息",
      timestamp: Date.parse("2026-12-25T02:00:00.000Z"),
    });
    const firstMessage = result.history.messages[0];
    expect(firstMessage && "requestTime" in firstMessage).toBe(false);
    expect(result.history.messages[1]).toEqual({
      sequence: 2,
      role: "user",
      text: "升级后消息",
      requestTime: { date: "2026-12-26", weekday: "Saturday", timeZone: "UTC" },
      timestamp: Date.parse("2026-12-26T02:00:00.000Z"),
    });
  });

  it("分支对话快照保留源用户轮次的原始 requestTime，不刷新为分支时间", async () => {
    const insertedBodies: Array<Record<string, unknown>> = [];
    const pool = {
      connect: async () => ({
        query: async (sql: string, params?: unknown[]) => {
          if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") {
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes("set_config")) return { rows: [], rowCount: 1 };
          if (sql.includes("SELECT 1 FROM threads thread")) return { rows: [{}], rowCount: 1 };
          if (sql.includes("INSERT INTO thread_forks")) return { rows: [{}], rowCount: 1 };
          if (sql.includes("INSERT INTO thread_context_streams")) return { rows: [], rowCount: 1 };
          if (sql.includes("INSERT INTO thread_context_entries")) {
            insertedBodies.push(JSON.parse(String(params?.[5])));
            return { rows: [], rowCount: 1 };
          }
          throw new Error(`未预期的 SQL: ${sql}`);
        },
        release: () => undefined,
      }),
    } as unknown as Pool;

    const repo = new PgThreadForkRepository(pool);
    const originalTime = {
      date: "2026-12-20",
      weekday: "Sunday" as const,
      timeZone: "America/New_York",
    };
    const outcome = await repo.seed({
      scope: { tenantId: tenantId("tenant_1"), userId: userId("user_1") },
      childThreadId: threadId("thread_child"),
      sourceTenantId: tenantId("tenant_1"),
      sourceThreadId: threadId("thread_source"),
      kind: "branch",
      hasClientToolHistory: false,
      messages: [
        {
          role: "user",
          text: "原问题",
          requestTime: originalTime,
          createdAt: "2026-12-20T15:00:00.000Z",
        },
        {
          role: "assistant",
          text: "原回答",
          createdAt: "2026-12-20T15:01:00.000Z",
        },
      ],
    });
    expect(outcome).toBe("seeded");
    expect(insertedBodies).toEqual([
      { text: "原问题", source: "thread_fork_snapshot", requestTime: originalTime },
      { text: "原回答", source: "thread_fork_snapshot" },
    ]);
  });

  it.each([
    {
      name: "定时任务触发优先使用该任务修订时区",
      runOrigin: "normal" as const,
      occurrenceTimeZone: "America/New_York",
      userTaskTimeZone: "Europe/London",
      deploymentTimeZone: "Asia/Shanghai",
      runCreatedAt: "2026-12-27T01:30:00.000Z",
      expected: { date: "2026-12-26", weekday: "Saturday", timeZone: "America/New_York" },
    },
    {
      name: "普通对话优先使用发起人定时任务时区",
      runOrigin: "normal" as const,
      occurrenceTimeZone: undefined,
      userTaskTimeZone: "America/Los_Angeles",
      deploymentTimeZone: "Asia/Shanghai",
      runCreatedAt: "2026-12-27T01:30:00.000Z",
      expected: { date: "2026-12-26", weekday: "Saturday", timeZone: "America/Los_Angeles" },
    },
    {
      name: "无用户时区时回退部署默认时区",
      runOrigin: "normal" as const,
      occurrenceTimeZone: undefined,
      userTaskTimeZone: undefined,
      deploymentTimeZone: "Asia/Tokyo",
      runCreatedAt: "2026-12-26T16:30:00.000Z",
      expected: { date: "2026-12-27", weekday: "Sunday", timeZone: "Asia/Tokyo" },
    },
    {
      name: "评测运行固定使用部署默认时区，不受管理员个人定时任务影响",
      runOrigin: "evaluation" as const,
      occurrenceTimeZone: undefined,
      userTaskTimeZone: "America/Los_Angeles",
      deploymentTimeZone: "Asia/Shanghai",
      runCreatedAt: "2026-12-26T16:30:00.000Z",
      expected: { date: "2026-12-27", weekday: "Sunday", timeZone: "Asia/Shanghai" },
    },
  ])("claim 时区解析：$name", async (scenario) => {
    const { pool, insertedUserBodies } = createClaimMockPool({
      runOrigin: scenario.runOrigin,
      runCreatedAt: scenario.runCreatedAt,
      databaseNow: "2026-12-27T02:00:00.000Z",
      ...(scenario.occurrenceTimeZone === undefined
        ? {}
        : { occurrenceTimeZone: scenario.occurrenceTimeZone }),
      ...(scenario.userTaskTimeZone === undefined
        ? {}
        : { userTaskTimeZone: scenario.userTaskTimeZone }),
    });
    const persistence = new PgExecutionPersistence(pool, {
      historyDirectoryTimeZone: scenario.deploymentTimeZone,
    });
    const claimed = await persistence.claim({
      scope: {
        tenantId: tenantId("tenant_1"),
        threadId: threadId("thread_1"),
        runId: runId("run_1"),
        rootRunId: runId("run_1"),
        workspaceId: workspaceId("ws_1"),
      },
      workerId: "worker-tz-test",
      leaseDurationMs: 30_000,
    });
    expect(claimed.outcome).toBe("claimed");
    if (claimed.outcome !== "claimed") return;
    expect(claimed.snapshot.requestTime).toEqual(scenario.expected);
    expect(insertedUserBodies).toEqual([
      { role: "user", text: "今天几号？", requestTime: scenario.expected },
    ]);
  });

  it("claim 恢复重试直接读回已持久化的 requestTime，跨日不刷新也不重复写 user_message", async () => {
    const persisted = {
      date: "2026-12-20",
      weekday: "Sunday" as const,
      timeZone: "America/Los_Angeles",
    };
    const { pool, insertedUserBodies } = createClaimMockPool({
      runOrigin: "normal",
      runCreatedAt: "2026-12-20T20:00:00.000Z",
      databaseNow: "2026-12-27T18:00:00.000Z",
      resumedFromFeaturePause: true,
      persistedRequestTime: persisted,
    });
    const persistence = new PgExecutionPersistence(pool, {
      historyDirectoryTimeZone: "Asia/Shanghai",
    });
    const claimed = await persistence.claim({
      scope: {
        tenantId: tenantId("tenant_1"),
        threadId: threadId("thread_1"),
        runId: runId("run_1"),
        rootRunId: runId("run_1"),
        workspaceId: workspaceId("ws_1"),
      },
      workerId: "worker-resume-test",
      leaseDurationMs: 30_000,
    });
    expect(claimed.outcome).toBe("claimed");
    if (claimed.outcome !== "claimed") return;
    expect(claimed.snapshot.requestTime).toEqual(persisted);
    expect(insertedUserBodies).toEqual([]);
  });
});

function createClaimMockPool(options: {
  readonly runOrigin: "normal" | "playground" | "evaluation" | "api";
  readonly runCreatedAt: string;
  readonly databaseNow: string;
  readonly occurrenceTimeZone?: string;
  readonly userTaskTimeZone?: string;
  readonly resumedFromFeaturePause?: boolean;
  readonly persistedRequestTime?: unknown;
}) {
  const initialProjection = {
    schemaVersion: 2 as const,
    checkpointId: "cp_1",
    items: [],
  };
  const insertedUserBodies: Array<Record<string, unknown>> = [];
  const pool = {
    connect: async () => ({
      query: async (sql: string, params?: unknown[]) => {
        if (sql.startsWith("BEGIN") || sql === "COMMIT" || sql === "ROLLBACK") {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("set_config")) return { rows: [], rowCount: 1 };
        if (sql.includes("SELECT run.origin,tenant.kind")) {
          return {
            rows: [
              {
                origin: options.runOrigin,
                kind: "personal",
                scheduled: options.occurrenceTimeZone !== undefined,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM user_app_run_effect_gate")) {
          return {
            rows: [
              {
                teams: true,
                personalization: true,
                scheduled_tasks: true,
                skill_center: true,
                generation: "1",
              },
            ],
            rowCount: 1,
          };
        }
        if (
          sql.includes("FROM user_app_feature_settings") ||
          sql.includes("FROM public_user_app_features")
        ) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("FROM thread_execution_heads")) {
          return {
            rows: [
              {
                tenant_id: "tenant_1",
                thread_id: "thread_1",
                active_run_id: "run_1",
                active_turn_id: "turn_1",
                writer_owner: null,
                writer_token: null,
                writer_epoch: "0",
                writer_expires_at: null,
                context_through_sequence: null,
                next_input_sequence: "2",
                next_queue_sequence: "2",
                next_turn_ordinal: "2",
                version: "1",
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("SELECT receipt.input_attachments")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("FROM thread_follow_up_queue")) {
          return {
            rows: [
              {
                state: "active",
                claim_owner: null,
                claim_token: null,
                claim_epoch: "0",
                claim_expires_at: null,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM runs r") && sql.includes("FOR NO KEY UPDATE OF r, w, input")) {
          return {
            rows: [
              {
                tenant_id: "tenant_1",
                tenant_kind: "personal",
                owner_user_id: "user_1",
                display_name: null,
                created_by_user_id: null,
                tenant_created_at: options.runCreatedAt,
                tenant_actor_id: "user_1",
                tenant_actor_kind: "human",
                tenant_actor_created_at: options.runCreatedAt,
                thread_id: "thread_1",
                thread_created_by_user_id: "user_1",
                thread_title: "测试",
                thread_status: "active",
                thread_created_at: options.runCreatedAt,
                thread_updated_at: options.runCreatedAt,
                thread_creator_id: "user_1",
                thread_creator_kind: "human",
                thread_creator_created_at: options.runCreatedAt,
                thread_creator_membership_id: "mem_1",
                thread_creator_membership_role: "owner",
                thread_creator_membership_status: "active",
                thread_creator_membership_created_at: options.runCreatedAt,
                run_id: "run_1",
                run_status: "queued",
                run_origin: options.runOrigin,
                run_created_at: options.runCreatedAt,
                run_updated_at: options.runCreatedAt,
                workspace_id: "ws_1",
                current_revision_number: 0,
                current_revision_id: null,
                lease_epoch: 0,
                workspace_created_at: options.runCreatedAt,
                workspace_updated_at: options.runCreatedAt,
                lease_root_run_id: null,
                lease_row_epoch: null,
                lease_expires_at: null,
                root_run_id: "run_1",
                base_revision_id: null,
                input_text: "今天几号？",
                answer_text: null,
                initial_projection: initialProjection,
                initial_projection_digest: rolloutProjectionDigest(initialProjection),
                context_through_sequence: null,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("SELECT clock_timestamp() AS database_now")) {
          return {
            rows: [
              {
                database_now: options.databaseNow,
                expires_at: new Date(Date.parse(options.databaseNow) + 30_000).toISOString(),
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM workspace_write_leases")) return { rows: [], rowCount: 0 };
        if (sql.includes("FROM rollout_projections projection")) {
          return options.resumedFromFeaturePause
            ? {
                rows: [
                  {
                    version: "0",
                    projection: initialProjection,
                    digest: rolloutProjectionDigest(initialProjection),
                    feature_pause_reason: "context_policy_changed",
                    attempt_id: "attempt_prev",
                    external_calls: [],
                    interruption_retry: false,
                  },
                ],
                rowCount: 1,
              }
            : { rows: [], rowCount: 0 };
        }
        if (sql.includes("WITH claimed_run AS")) {
          return { rows: [{ attempt: true, writer: true, queued: true }], rowCount: 1 };
        }
        if (sql.includes("FROM runs run") && sql.includes("legacy_run_without_context")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("FROM runs run") && sql.includes("run.id<>$3")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("body_inline->>'source'=$3")) {
          return { rows: [{ cursor: null }], rowCount: 1 };
        }
        if (sql.includes("SELECT user_id FROM run_skill_snapshots")) {
          return { rows: [{ user_id: "user_1" }], rowCount: 1 };
        }
        if (sql.includes("FROM runtime_evaluation_tool_responses")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("SELECT body_inline->'requestTime' AS request_time")) {
          return {
            rows:
              options.persistedRequestTime === undefined
                ? []
                : [{ request_time: options.persistedRequestTime }],
            rowCount: options.persistedRequestTime === undefined ? 0 : 1,
          };
        }
        if (sql.includes("FROM scheduled_task_occurrences occurrence")) {
          return {
            rows:
              options.occurrenceTimeZone === undefined
                ? []
                : [{ timezone: options.occurrenceTimeZone }],
            rowCount: options.occurrenceTimeZone === undefined ? 0 : 1,
          };
        }
        if (sql.includes("FROM scheduled_tasks")) {
          return {
            rows:
              options.userTaskTimeZone === undefined
                ? []
                : [{ timezone: options.userTaskTimeZone }],
            rowCount: options.userTaskTimeZone === undefined ? 0 : 1,
          };
        }
        if (sql.includes("FROM thread_context_append_commands")) {
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes("INSERT INTO thread_context_streams")) {
          return { rows: [{ next_sequence: "1" }], rowCount: 1 };
        }
        if (sql.includes("FROM thread_context_streams")) {
          return { rows: [{ next_sequence: "1" }], rowCount: 1 };
        }
        if (sql.includes("INSERT INTO thread_context_entries")) {
          if (params?.[6] === "user_message") {
            insertedUserBodies.push(JSON.parse(String(params[10])));
          }
          return { rows: [], rowCount: 1 };
        }
        if (
          sql.includes("UPDATE thread_context_streams") ||
          sql.includes("UPDATE thread_execution_heads") ||
          sql.includes("INSERT INTO thread_context_append_commands") ||
          sql.includes("INSERT INTO rollout_projections")
        ) {
          return { rows: [], rowCount: 1 };
        }
        if (
          sql.includes("JOIN execution_attempts attempt") &&
          sql.includes("attempt.attempt_id=$3")
        ) {
          return {
            rows: [
              {
                tenant_id: "tenant_1",
                tenant_kind: "personal",
                owner_user_id: "user_1",
                display_name: null,
                created_by_user_id: null,
                tenant_created_at: options.runCreatedAt,
                tenant_actor_id: "user_1",
                tenant_actor_kind: "human",
                tenant_actor_created_at: options.runCreatedAt,
                thread_id: "thread_1",
                thread_created_by_user_id: "user_1",
                thread_title: "测试",
                thread_status: "active",
                thread_created_at: options.runCreatedAt,
                thread_updated_at: options.runCreatedAt,
                thread_creator_id: "user_1",
                thread_creator_kind: "human",
                thread_creator_created_at: options.runCreatedAt,
                thread_creator_membership_id: "mem_1",
                thread_creator_membership_role: "owner",
                thread_creator_membership_status: "active",
                thread_creator_membership_created_at: options.runCreatedAt,
                run_id: "run_1",
                run_status: "running",
                run_origin: options.runOrigin,
                run_created_at: options.runCreatedAt,
                run_updated_at: options.databaseNow,
                workspace_id: "ws_1",
                current_revision_number: 0,
                current_revision_id: null,
                lease_epoch: 1,
                workspace_created_at: options.runCreatedAt,
                workspace_updated_at: options.databaseNow,
                lease_root_run_id: "run_1",
                lease_row_epoch: 1,
                lease_expires_at: new Date(Date.parse(options.databaseNow) + 30_000).toISOString(),
                root_run_id: "run_1",
                base_revision_id: null,
                attempt_id: String(params?.[2] ?? "attempt_1"),
                attempt_status: "claimed",
                attempt_stage: "claimed",
                attempt_version: 0,
                next_event_sequence: 0,
                model_execution_started: false,
                projection_version: 0,
                attempt_current_revision_id: null,
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM thread_input_receipts")) return { rows: [], rowCount: 0 };
        if (sql.includes("FROM run_agent_snapshots")) return { rows: [], rowCount: 0 };
        if (sql.includes("FROM run_skill_snapshots")) return { rows: [], rowCount: 0 };
        if (sql.includes("FROM agent_revisions") || sql.includes("FROM agent_definitions")) {
          return { rows: [], rowCount: 0 };
        }
        throw new Error(`未预期的 SQL: ${sql}`);
      },
      release: () => undefined,
    }),
  } as unknown as Pool;
  return { pool, insertedUserBodies };
}
