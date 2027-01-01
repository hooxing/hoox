import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Pool, PoolClient } from "pg";
import { mapPersistenceError, PersistenceError } from "./errors.js";
import { migrateCanonicalCommandDigests, migrateCanonicalJson } from "./migrate-canonical-json.js";
import { withTransaction } from "./postgres.js";
import {
  assertMigrationContextSafe,
  bootstrapRuntimeAccessOnClient,
  type MigrationSecurityContext,
  teardownRuntimeSchemaAccessOnClient,
  verifyRuntimeAccessOnClient,
} from "./role-bootstrap.js";

interface Migration {
  readonly version: number;
  readonly name: string;
  readonly upSql: string;
  readonly downSql: string;
  readonly checksum: string;
}

export interface MigrationRecord {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
}

export interface MigrationSourceOptions {
  readonly directory?: string;
}

export interface MigrationUpOptions extends MigrationSourceOptions, MigrationSecurityContext {}

export interface MigrationDownOptions extends MigrationSourceOptions, MigrationSecurityContext {
  readonly targetVersion?: number;
  readonly allowDestructive: true;
  readonly environment: "development" | "test";
  readonly runtimeRole: string;
}

// version -> name：删表迁移。应用时必须收敛 ACL（撤销或失效旧授权），仅在无待执行迁移的重复部署中
// 走 verify-only（见 runtimeAccessPath）。
const aclConvergingMigrations = new Map<number, string>([
  [79, "drop_thread_continuity_legacy_schema"],
  [83, "drop_orphan_resource_and_delivery_tables"],
]);

// version -> name：允许走 verify-only 路径的迁移（见 runtimeAccessPath）。
// 依据：这些迁移的授权与 RLS 变更全部写在各自的 SQL 中，不依赖事后的全量 ACL 收敛：
// 0044 为新增对象授权，并对既有表的策略与列授权做 REVOKE/GRANT 与 CREATE POLICY；0045、0046
// 只改新增列或既有列约束；0047 使用事务内临时策略完成创建者名称回填；0048 为该功能补齐
// Admin Control 的单列读取授权；0053 只更新受限统计视图，0054 在自己的 SQL 中绑定 Migrator 读取策略，0055 自带用户端视图授权与角色策略。
// verify-only 只校验、不修复漂移；每项迁移必须自行完成授权，ACL 白名单验证会在同一事务内紧接迁移执行。
// 新增条目前必须确认其 SQL 自包含完成授权，且不在事务内依赖全量收敛。
const verifyOnlyMigrations = new Map<number, string>([
  [44, "evaluation_result_projections"],
  [45, "evaluation_evidence_attempt"],
  [46, "skill_license_optional"],
  [47, "agent_revision_creator_names"],
  [48, "agent_creator_display_name_acl"],
  [49, "p2_evaluation_result_artifacts"],
  [50, "p2_remove_evaluation_publication_gate"],
  [51, "p2_audited_evaluation_details"],
  [52, "retire_evaluation_gate_bindings"],
  [53, "admin_published_skill_count"],
  [54, "admin_statistics_skill_rls"],
  [55, "user_app_settings"],
  [56, "user_app_feature_settings"],
  [57, "personalization_feature_gate"],
  [58, "team_policy_and_members"],
  [59, "team_link_invitations"],
  [60, "team_link_read_scope"],
  [61, "skill_center_feature_gate"],
  [62, "scheduled_task_feature_gate"],
  [63, "team_runtime_feature_gate"],
  [64, "team_mailbox_proof"],
  [65, "team_email_invitations"],
  [66, "team_invitation_mail_delivery"],
  [67, "cloud_drive_feature_gate"],
  [68, "thread_attachment_uploads"],
  [69, "thread_sandbox_resource_access"],
  [70, "run_effect_feature_fence"],
  [71, "run_feature_policy_pause"],
  [72, "team_invitation_mail_configuration_projection"],
  [73, "unify_canonical_json"],
  [74, "canonical_command_digests"],
  [75, "canonical_remaining_receipts"],
  [76, "retire_thread_legacy_anchor_access"],
  // CREATE OR REPLACE VIEW 只改投影，保留视图所有者及 ACL。
  [77, "public_branding_without_feature_echo"],
  [78, "retire_thread_legacy_anchor_role_grants"],
  [80, "agent_definition_restore"],
  [81, "scheduler_retention_directory"],
  [82, "scheduler_retention_heartbeats"],
  // 仅放宽 CHECK 约束与迁移既有协议字段，不新增/删除对象或变更 ACL。
  [84, "model_provider_protocols"],
  [85, "web_tools_configuration"],
  // 仅为既有表新增列与 CHECK 约束（沿用表级控制面授权），不新增对象或变更 ACL。
  [86, "sandbox_browser_capability"],
  // 仅放宽 thread_sandbox_sessions.resource_policy_key 的 CHECK 约束，不新增对象或变更 ACL。
  [87, "thread_sandbox_browser_policy_key"],
  // 放宽指标名 CHECK，并新增只读观测视图；视图的 Admin Control 授权写在迁移 SQL 内，不依赖全量收敛。
  [88, "model_cache_write_tokens"],
  // 仅放宽 runtime_settings.workerMaxConcurrentRuns 的 CHECK 约束，不新增对象或变更 ACL。
  [89, "worker_max_concurrent_runs_200"],
  [90, "run_screening"],
  [91, "admin_run_screening_list"],
  // 0093 为 0092 的配额表补齐 ACL。内置迁移在同一事务中执行两者，再验证权限。
  [92, "run_screening_quota"],
  [93, "run_screening_quota_acl"],
  // 完整上下文的视图和按 Key 限流表由迁移直接授权。
  [94, "run_screening_full_context"],
  [95, "run_screening_decision_snapshots"],
  [96, "admin_cli_login"],
  [97, "admin_cli_workflow"],
  [98, "admin_cli_permissions"],
  [99, "admin_cli_pending_model"],
  [100, "admin_cli_user_app_confirmation"],
  [101, "cli_live_agent_maintenance"],
  [102, "cli_user_app_runs"],
  [103, "evaluation_attempt_evidence"],
  [104, "evaluation_repeat_groups"],
  [105, "agent_publication_decisions"],
  [106, "admin_cli_idle_expiration"],
  [107, "admin_run_artifacts"],
  // 取证投影只替换既有视图定义，沿用原授权。
  [108, "evaluation_permit_free_tools"],
  [109, "evaluation_trace_gaps"],
  // 归属视图沿用既有授权，新策略在迁移内直接绑定 Migrator。
  [110, "admin_run_initiator"],
  // 新表、视图与策略的授权全部写在迁移 SQL 内。
  [111, "run_screening_shared_settings"],
  // 干预发送者沿用回执表的 SELECT 和 INSERT 授权。
  [112, "thread_search_steer_authors"],
  // 展示偏好新表的 RLS 与授权全部写在迁移 SQL 内。
  [113, "user_display_preferences"],
  // 已归档对话视图的授权写在迁移 SQL 内。
  [114, "admin_run_archived_threads"],
  // 新列只经既有受限视图读取；评测角色写入前文的授权与限制策略写在迁移 SQL 内。
  [115, "evaluation_replay_context"],
  // 失败原因表与视图的策略和授权全部写在迁移 SQL 内。
  [116, "run_model_call_failures"],
  // 默认值列与只读视图的授权写在迁移 SQL 内。
  [117, "registration_default"],
  [118, "run_trajectory_inline"],
  // 新增列授权写在迁移 SQL 内，快照视图沿用既有授权。
  [119, "http_tool_registration"],
  // 仅放宽 8 张沙箱相关表的 provider_key CHECK 约束，不新增对象或变更 ACL。
  [120, "aliyun_sandbox_provider"],
  [121, "thread_create_reconciliation"],
  [122, "http_tool_no_auth"],
  [123, "evaluation_local_grader_evidence"],
  [124, "evaluation_script_verdicts"],
  [125, "evaluation_tool_responses"],
  [126, "evaluation_configured_tool_arguments"],
  // 轮次表及新视图的授权在迁移内完成，替换的取证视图沿用原授权。
  [127, "evaluation_turns"],
  [128, "evaluation_turn_evidence"],
  // 筛查组筛选视图在迁移内授权。
  [129, "agent_history_queries"],
  [130, "evaluation_framework"],
]);

export type RuntimeAccessPath = "verify" | "bootstrap";

/**
 * 决定迁移事务末尾的运行时 ACL 处理方式。
 * - verify：只校验（避免全量 ALTER POLICY 在迁移事务内对运行表取排他锁，阻塞普通 Run）；
 * - bootstrap：全量收敛 ACL。
 * 仅当使用内置目录、且最新迁移在 verify 集合内、且所有待执行迁移都在该集合内时才选择 verify；
 * 其余组合（外部目录、含集合外迁移、最新迁移不在集合内）一律 bootstrap。
 */
export function runtimeAccessPath(input: {
  readonly customDirectory: boolean;
  readonly migrations: readonly MigrationRef[];
  readonly pending: readonly MigrationRef[];
}): RuntimeAccessPath {
  const head = input.migrations.at(-1);
  if (input.customDirectory || head === undefined) return "bootstrap";
  // 删表类迁移（0079 撤销回填明细的旧 Runtime 授权、0083 删除孤表）必须在应用时收敛 ACL；
  // 后续重复部署不再改变授权，只校验白名单，避免默默修复漂移。
  if (input.pending.length === 0 && aclConvergingMigrations.get(head.version) === head.name)
    return "verify";
  if (verifyOnlyMigrations.get(head.version) !== head.name) return "bootstrap";
  return input.pending.every(
    (migration) => verifyOnlyMigrations.get(migration.version) === migration.name,
  )
    ? "verify"
    : "bootstrap";
}

interface MigrationRef {
  readonly version: number;
  readonly name: string;
}

const defaultMigrationDirectory = fileURLToPath(new URL("../migrations/", import.meta.url));
const migrationPattern = /^(\d{4})_([a-z0-9_]+)\.(up|down)\.sql$/;

function migrationUrl(directory: string, fileName: string): URL {
  const base = pathToFileURL(
    directory.endsWith("/") || directory.endsWith("\\") ? directory : `${directory}/`,
  );
  return new URL(fileName, base);
}

/** 严格装载成对迁移；测试可传隔离目录验证篡改与畸形文件。 */
export async function loadMigrations(
  options: MigrationSourceOptions = {},
): Promise<readonly Migration[]> {
  const directory = options.directory ?? defaultMigrationDirectory;
  const files = (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort();
  const pairs = new Map<number, { name: string; up?: string; down?: string }>();
  for (const fileName of files) {
    const match = migrationPattern.exec(fileName);
    if (match === null) {
      throw new PersistenceError("MIGRATION_MISMATCH", `无法识别迁移文件 ${fileName}`);
    }
    const [, versionText, name, direction] = match;
    if (versionText === undefined || name === undefined || direction === undefined) {
      throw new PersistenceError("MIGRATION_MISMATCH", "迁移文件名无效");
    }
    const version = Number.parseInt(versionText, 10);
    const pair = pairs.get(version);
    if (pair !== undefined && pair.name !== name) {
      throw new PersistenceError("MIGRATION_MISMATCH", `迁移版本 ${version} 重复`);
    }
    const current = pair ?? { name };
    if (current[direction as "up" | "down"] !== undefined) {
      throw new PersistenceError("MIGRATION_MISMATCH", `迁移版本 ${version} 方向重复`);
    }
    current[direction as "up" | "down"] = fileName;
    pairs.set(version, current);
  }

  return Promise.all(
    [...pairs.entries()]
      .sort(([left], [right]) => left - right)
      .map(async ([version, pair]) => {
        if (pair.up === undefined || pair.down === undefined) {
          throw new PersistenceError("MIGRATION_MISMATCH", `迁移版本 ${version} 未成对`);
        }
        const [upSql, downSql] = await Promise.all([
          readFile(migrationUrl(directory, pair.up), "utf8"),
          readFile(migrationUrl(directory, pair.down), "utf8"),
        ]);
        const checksum = createHash("sha256")
          .update(`${version}\0${pair.name}\0${upSql}\0${downSql}`)
          .digest("hex");
        return { version, name: pair.name, upSql, downSql, checksum };
      }),
  );
}

async function ensureMigrationTable(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS runtime_schema_migrations (
      version integer PRIMARY KEY,
      name text NOT NULL,
      checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
      applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )
  `);
}

async function appliedMigrations(client: PoolClient): Promise<readonly MigrationRecord[]> {
  const result = await client.query<MigrationRecord>(
    "SELECT version, name, checksum FROM runtime_schema_migrations ORDER BY version",
  );
  return result.rows;
}

export async function migrateUp(
  pool: Pool,
  options: MigrationUpOptions,
): Promise<readonly MigrationRecord[]> {
  return (await migrateUpWithReport(pool, options)).records;
}

export async function migrateUpWithReport(
  pool: Pool,
  options: MigrationUpOptions,
): Promise<{ readonly records: readonly MigrationRecord[]; readonly appliedCount: number }> {
  const migrations = await loadMigrations(options);
  try {
    return await withTransaction(pool, async (client) => {
      // 该 legacy key 是跨版本迁移进程的共同锁身份；品牌改名不能让新旧进程取得两把不同的锁。
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('cube_runtime_schema_migrations_v1'))",
      );
      // 安全检查必须早于迁移表和任何业务 DDL，失败时数据库保持原状。
      await assertMigrationContextSafe(client, options);
      // 迁移脚本只读取事务级固定值，不能从会话或 SQL 文本动态选择发布角色。
      await client.query("SELECT set_config('app.skill_publisher_role', $1, true)", [
        options.skillPublisherRole,
      ]);
      await client.query("SELECT set_config('app.admin_control_role', $1, true)", [
        options.adminControlRole,
      ]);
      await client.query("SELECT set_config('app.runtime_role', $1, true)", [options.runtimeRole]);
      await client.query("SELECT set_config('app.webhook_dispatcher_role', $1, true)", [
        options.webhookDispatcherRole ?? "",
      ]);
      await client.query("SELECT set_config('app.team_coordinator_role', $1, true)", [
        options.teamCoordinatorRole,
      ]);
      await client.query("SELECT set_config('app.worker_coordinator_role', $1, true)", [
        options.workerCoordinatorRole,
      ]);
      await client.query("SELECT set_config('app.trajectory_directory_role', $1, true)", [
        options.trajectoryDirectoryRole ?? "",
      ]);
      await ensureMigrationTable(client);
      const applied = await appliedMigrations(client);
      // 2026-11 基线压缩后，压缩前的迁移记录（任意 0001 以外版本或旧 0001 名称）都会在此失败关闭；
      // 这类数据库必须清空 Schema 后重新执行 db:setup，不能改写迁移记录。
      for (const record of applied) {
        const source = migrations.find((migration) => migration.version === record.version);
        if (
          source === undefined ||
          source.name !== record.name ||
          source.checksum !== record.checksum
        ) {
          throw new PersistenceError(
            "MIGRATION_MISMATCH",
            `已应用迁移 ${record.version} 与当前源码不一致`,
          );
        }
      }
      const pending = migrations.filter(
        (migration) => !applied.some((record) => record.version === migration.version),
      );
      for (const migration of pending) {
        // 迁移内不依赖延迟约束，避免 UPDATE 后的待处理触发器事件阻塞 ALTER TABLE。
        // 已合并迁移不可修改；在执行器层逐项设置，不改变迁移 SQL 与 checksum。
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
        await client.query(migration.upSql);
        if (migration.name === "unify_canonical_json") await migrateCanonicalJson(client);
        if (
          migration.name === "canonical_command_digests" ||
          migration.name === "model_provider_protocols"
        )
          await migrateCanonicalCommandDigests(client);
        await client.query(
          "INSERT INTO runtime_schema_migrations(version, name, checksum) VALUES ($1, $2, $3)",
          [migration.version, migration.name, migration.checksum],
        );
      }
      // 首版 manifest 禁止 routine；迁移 SQL 若创建函数/过程/聚合，必须在提交前整体回滚。
      await assertMigrationContextSafe(client, options);
      // 选择规则与前提见 runtimeAccessPath：首次建库、外部目录与其他组合仍完整收敛 ACL。
      if (
        runtimeAccessPath({
          customDirectory: options.directory !== undefined,
          migrations,
          pending,
        }) === "verify"
      ) {
        await verifyRuntimeAccessOnClient(client, options);
      } else {
        await bootstrapRuntimeAccessOnClient(client, options);
      }
      return { records: await appliedMigrations(client), appliedCount: pending.length };
    });
  } catch (error) {
    // mapPersistenceError 已保留脱敏 SQLSTATE；重复定义 cause 会在其不可配置时遮蔽原始迁移错误。
    throw mapPersistenceError(error, "执行向前迁移");
  }
}

export async function migrateDown(
  pool: Pool,
  options: MigrationDownOptions,
): Promise<readonly MigrationRecord[]> {
  if (options.allowDestructive !== true || !["development", "test"].includes(options.environment)) {
    throw new PersistenceError("CONSTRAINT_VIOLATION", "当前环境禁止破坏性数据库回退");
  }
  const targetVersion = options.targetVersion ?? 0;
  if (!Number.isSafeInteger(targetVersion) || targetVersion < 0) {
    throw new TypeError("目标迁移版本必须是非负整数");
  }
  const migrations = await loadMigrations(options);
  try {
    const records = await withTransaction(pool, async (client) => {
      // down 必须与旧版和新版 up 共用同一 legacy 锁身份，不能随项目品牌改名。
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('cube_runtime_schema_migrations_v1'))",
      );
      // 与 up 使用同一套 Runtime/Migrator/Schema preflight，且必须早于迁移表 DDL。
      await assertMigrationContextSafe(client, options);
      await client.query("SELECT set_config('app.skill_publisher_role', $1, true)", [
        options.skillPublisherRole,
      ]);
      await client.query("SELECT set_config('app.admin_control_role', $1, true)", [
        options.adminControlRole,
      ]);
      await client.query("SELECT set_config('app.runtime_role', $1, true)", [options.runtimeRole]);
      await client.query("SELECT set_config('app.webhook_dispatcher_role', $1, true)", [
        options.webhookDispatcherRole ?? "",
      ]);
      await client.query("SELECT set_config('app.team_coordinator_role', $1, true)", [
        options.teamCoordinatorRole,
      ]);
      await client.query("SELECT set_config('app.worker_coordinator_role', $1, true)", [
        options.workerCoordinatorRole,
      ]);
      await ensureMigrationTable(client);
      const applied = await appliedMigrations(client);
      for (const record of [...applied].reverse()) {
        if (record.version <= targetVersion) continue;
        const source = migrations.find((migration) => migration.version === record.version);
        if (source === undefined || source.checksum !== record.checksum) {
          throw new PersistenceError("MIGRATION_MISMATCH", `无法安全回退迁移 ${record.version}`);
        }
        // 与 up 保持相同的不变量：每项回退前即时检查，不能继承上一脚本的延迟状态。
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
        await client.query(source.downSql);
        if (source.name === "model_provider_protocols")
          await migrateCanonicalCommandDigests(client);
        await client.query("DELETE FROM runtime_schema_migrations WHERE version = $1", [
          record.version,
        ]);
      }
      await assertMigrationContextSafe(client, options);
      const records = await appliedMigrations(client);
      if (targetVersion === 0) {
        // down SQL 与 ACL 回收共用当前 client/事务，任一步失败都会整体回滚。
        await teardownRuntimeSchemaAccessOnClient(client, options);
      } else {
        await bootstrapRuntimeAccessOnClient(client, options);
      }
      return records;
    });
    return records;
  } catch (error) {
    throw mapPersistenceError(error, "执行回退迁移");
  }
}
