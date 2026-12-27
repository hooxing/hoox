import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  type ResourceId,
  type ResourceVersionId,
  resourceId,
  resourceVersionId,
  tenantId,
  userId,
} from "@hoox/domain";
import { normalizeSearchQuery, type TrustedResourceContext } from "@hoox/resource";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp } from "../../runtime-ts/packages/persistence/src/migrations.js";
import { PgResourceFilesystemCatalog } from "../../runtime-ts/packages/persistence/src/pg-resource-filesystem.js";
import { PgResourceCatalog } from "../../runtime-ts/packages/persistence/src/pg-resource-library.js";
import {
  createPostgresPool,
  type Pool,
  withTenantTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import { loadPostgreSqlMigrationContract } from "./postgres-migration-contract.js";

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`Resource PostgreSQL 集成测试缺少 ${name}；不会输出配置值`);
  }
  return value;
}

const runtimeDatabaseUrl = requiredEnvironment("DATABASE_URL");
const bootstrapDatabaseUrl = requiredEnvironment("DATABASE_BOOTSTRAP_URL");
const migrationDatabaseUrl = requiredEnvironment("MIGRATION_DATABASE_URL");
const runtimeRole = requiredEnvironment("DATABASE_RUNTIME_ROLE");
const configuredMigratorRole = requiredEnvironment("DATABASE_MIGRATOR_ROLE");
const databaseName = new URL(bootstrapDatabaseUrl).pathname.slice(1);
const unique = `${process.pid}_${Date.now().toString(36)}`;
const schema = `it_resource_${unique}`;
const migratorRole = `it_rs_mg_${unique}`;
const migratorPassword = randomBytes(24).toString("hex");
const skillPublisherRole = `it_rs_pub_${unique}`;
const skillPublisherPassword = randomBytes(24).toString("hex");
const workerCoordinatorRole = `it_rs_coord_${unique}`;
const teamCoordinatorRole = workerCoordinatorRole.replace("_coord_", "_team_");
const adminControlRole = workerCoordinatorRole.replace("_coord_", "_control_");
const workerCoordinatorPassword = randomBytes(24).toString("hex");
const teamCoordinatorPassword = randomBytes(24).toString("hex");
const adminControlPassword = randomBytes(24).toString("hex");
const testMigrationUrl = new URL(migrationDatabaseUrl);
if (testMigrationUrl.username !== configuredMigratorRole) {
  throw new Error("MIGRATION_DATABASE_URL 与 DATABASE_MIGRATOR_ROLE 不一致");
}
testMigrationUrl.username = migratorRole;
testMigrationUrl.password = migratorPassword;
const migrationSecurity = {
  runtimeRole,
  migratorRole,
  skillPublisherRole,
  workerCoordinatorRole,
  teamCoordinatorRole,
  adminControlRole,
  schema,
} as const;

const scopeA: TrustedResourceContext = {
  tenantId: tenantId(`resource_tenant_a_${unique}`),
  userId: userId(`resource_user_a_${unique}`),
};
const scopeB: TrustedResourceContext = {
  tenantId: tenantId(`resource_tenant_b_${unique}`),
  userId: userId(`resource_user_b_${unique}`),
};

interface TenantFixture {
  readonly scope: TrustedResourceContext;
  readonly agentThreadId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly revisionId: string;
}

/** 直接写入可搜索 Resource 的种子结果；只服务目录与文件视图断言，不经过任何提升仓储。 */
interface SeededResource {
  readonly resourceId: ResourceId;
  readonly resourceVersionId: ResourceVersionId;
  readonly physicalObjectKey: string;
}

let admin!: Pool;
let migrator!: Pool;
let runtime!: Pool;
let catalog!: PgResourceCatalog;
let filesystem!: PgResourceFilesystemCatalog;
let tenantA!: TenantFixture;
let tenantB!: TenantFixture;
let schemaCreated = false;
let migratorCreated = false;

async function seedTenant(scope: TrustedResourceContext, label: string): Promise<TenantFixture> {
  const threadId = `resource_thread_${label}_${unique}`;
  const runId = `resource_run_${label}_${unique}`;
  const workspaceId = `resource_workspace_${label}_${unique}`;
  const revisionId = `resource_revision_${label}_${unique}`;
  const agentThreadId = `resource_agent_${label}_${unique}`;
  await withTenantTransaction(runtime, scope, async (client) => {
    await client.query("INSERT INTO app_users(id, created_at) VALUES ($1, clock_timestamp())", [
      scope.userId,
    ]);
    await client.query(
      "INSERT INTO tenants(id, kind, owner_user_id, created_at) VALUES ($1, 'personal', $2, clock_timestamp())",
      [scope.tenantId, scope.userId],
    );
    await client.query(
      `INSERT INTO memberships(tenant_id, id, user_id, role, status, created_at)
       VALUES ($1, $2, $3, 'owner', 'active', clock_timestamp())`,
      [scope.tenantId, `resource_membership_${label}_${unique}`, scope.userId],
    );
    await client.query(
      `INSERT INTO threads(tenant_id, id, created_by_user_id, title, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'active', clock_timestamp(), clock_timestamp())`,
      [scope.tenantId, threadId, scope.userId, `Resource 集成 ${label}`],
    );
    await client.query(
      `INSERT INTO runs(tenant_id, id, thread_id, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'running', clock_timestamp(), clock_timestamp())`,
      [scope.tenantId, runId, threadId],
    );
    await client.query(
      `INSERT INTO workspaces(
         tenant_id, id, thread_id, current_revision_number, lease_epoch, created_at, updated_at
       ) VALUES ($1, $2, $3, 0, 1, clock_timestamp(), clock_timestamp())`,
      [scope.tenantId, workspaceId, threadId],
    );
    await client.query(
      `INSERT INTO workspace_revisions(
         tenant_id, workspace_id, id, thread_id, revision_number, created_by_run_id,
         lease_epoch, object_key, digest, created_at
       ) VALUES ($1,$2,$3,$4,1,$5,1,$6,$7,clock_timestamp())`,
      [
        scope.tenantId,
        workspaceId,
        revisionId,
        threadId,
        runId,
        `integration/workspace/${label}`,
        "f".repeat(64),
      ],
    );
    await client.query(
      `UPDATE workspaces
          SET current_revision_number = 1, current_revision_id = $3, updated_at = clock_timestamp()
        WHERE tenant_id = $1 AND id = $2`,
      [scope.tenantId, workspaceId, revisionId],
    );
    await client.query(
      `INSERT INTO workspace_write_leases(
         tenant_id, workspace_id, thread_id, root_run_id, epoch, expires_at
       ) VALUES ($1,$2,$3,$4,1,clock_timestamp() + interval '1 hour')`,
      [scope.tenantId, workspaceId, threadId, runId],
    );
  });
  return { scope, agentThreadId, threadId, runId, workspaceId, revisionId };
}

/**
 * 按提升提交的同一组行形状写入一个 searchable Resource：先写 stable Blob 事实，再插入 pending 目录行、
 * 首个版本，并在同一事务内把目录头推进为 searchable。RLS 与延迟外键仍由数据库执行。
 */
async function seedSearchableResource(
  fixture: TenantFixture,
  label: string,
  input: { readonly resource: string; readonly version: string; readonly name: string },
): Promise<SeededResource> {
  const digest = randomBytes(32).toString("hex");
  const operationId = `resource-op-${label}-${randomUUID()}`;
  const blobReferenceId = randomUUID();
  const lifecycleId = randomUUID();
  const incarnationId = randomUUID();
  const size = 12;
  const physicalObjectKey = `integration/stable/${fixture.scope.tenantId}/resource/sha256/${digest}/incarnations/${incarnationId}`;
  await withTenantTransaction(runtime, fixture.scope, async (client) => {
    await client.query(
      `INSERT INTO blob_commits(tenant_id, operation_id, status, version, snapshot)
       VALUES ($1, $2, 'completed', 0, '{}'::jsonb)`,
      [fixture.scope.tenantId, operationId],
    );
    await client.query(
      `INSERT INTO blob_lifecycles(
         tenant_id, lifecycle_id, purpose, sha256, size, state,
         current_incarnation_id, generation
       ) VALUES ($1,$2,'resource',$3,$4,'active',$5,1)`,
      [fixture.scope.tenantId, lifecycleId, digest, size, incarnationId],
    );
    await client.query(
      `INSERT INTO blob_incarnations(
         tenant_id, lifecycle_id, purpose, sha256, size,
         incarnation_id, physical_object_key, state
       ) VALUES ($1,$2,'resource',$3,$4,$5,$6,'active')`,
      [fixture.scope.tenantId, lifecycleId, digest, size, incarnationId, physicalObjectKey],
    );
    await client.query(
      `INSERT INTO blob_references(
         tenant_id, reference_id, operation_id, state, purpose, sha256, size,
         media_type, staging_upload_id, lifecycle_id, incarnation_id, physical_object_key
       ) VALUES ($1,$2,$3,'stable','resource',$4,$5,'text/plain',$6,$7,$8,$9)`,
      [
        fixture.scope.tenantId,
        blobReferenceId,
        operationId,
        digest,
        size,
        `staging-${label}`,
        lifecycleId,
        incarnationId,
        physicalObjectKey,
      ],
    );
    await client.query(
      `INSERT INTO resources(
         tenant_id, id, name, normalized_name, origin, visibility,
         latest_version_number, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, 'promoted_workspace', 'pending_explicit_commit', 0,
                 clock_timestamp(), clock_timestamp())`,
      [fixture.scope.tenantId, input.resource, input.name, normalizeSearchQuery(input.name)],
    );
    await client.query(
      `INSERT INTO resource_versions(
         tenant_id, resource_id, id, version_number, parent_version_id,
         blob_reference_id, blob_purpose, blob_lifecycle_id, blob_incarnation_id,
         physical_object_key, digest, media_type, size, created_at
       ) VALUES ($1,$2,$3,1,NULL,$4,'resource',$5,$6,$7,$8,'text/plain',$9,clock_timestamp())`,
      [
        fixture.scope.tenantId,
        input.resource,
        input.version,
        blobReferenceId,
        lifecycleId,
        incarnationId,
        physicalObjectKey,
        digest,
        size,
      ],
    );
    const advanced = await client.query(
      `UPDATE resources
          SET latest_version_number = 1, latest_version_id = $3,
              visibility = 'searchable', updated_at = clock_timestamp()
        WHERE tenant_id = $1 AND id = $2 AND latest_version_number = 0`,
      [fixture.scope.tenantId, input.resource, input.version],
    );
    if (advanced.rowCount !== 1) throw new Error("Resource 种子数据未能推进到可搜索版本");
  });
  return {
    resourceId: resourceId(input.resource),
    resourceVersionId: resourceVersionId(input.version),
    physicalObjectKey,
  };
}

beforeAll(async () => {
  admin = createPostgresPool({ connectionString: bootstrapDatabaseUrl, maxConnections: 2 });
  await admin.query(
    `CREATE ROLE "${migratorRole}" LOGIN PASSWORD '${migratorPassword}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${skillPublisherRole}" LOGIN PASSWORD '${skillPublisherPassword}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${workerCoordinatorRole}" LOGIN PASSWORD '${workerCoordinatorPassword}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${teamCoordinatorRole}" LOGIN PASSWORD '${teamCoordinatorPassword}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     CREATE ROLE "${adminControlRole}" LOGIN PASSWORD '${adminControlPassword}'
       NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
     GRANT CONNECT ON DATABASE "${databaseName}" TO "${migratorRole}", "${skillPublisherRole}", "${workerCoordinatorRole}", "${teamCoordinatorRole}", "${adminControlRole}";
     CREATE SCHEMA "${schema}" AUTHORIZATION "${migratorRole}"`,
  );
  migratorCreated = true;
  schemaCreated = true;
  migrator = createPostgresPool({
    connectionString: testMigrationUrl.toString(),
    schema,
    maxConnections: 4,
  });
  runtime = createPostgresPool({
    connectionString: runtimeDatabaseUrl,
    schema,
    maxConnections: 12,
  });
  const migrationContract = await loadPostgreSqlMigrationContract();
  expect((await migrateUp(migrator, migrationSecurity)).map((record) => record.version)).toEqual(
    migrationContract.versions,
  );
  catalog = new PgResourceCatalog(runtime);
  filesystem = new PgResourceFilesystemCatalog(runtime);
  tenantA = await seedTenant(scopeA, "a");
  tenantB = await seedTenant(scopeB, "b");
});

afterAll(async () => {
  if (runtime !== undefined) await runtime.end();
  if (migrator !== undefined) {
    await migrateDown(migrator, {
      ...migrationSecurity,
      allowDestructive: true,
      environment: "test",
      targetVersion: 0,
    });
    const residual = await migrator.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_class
        WHERE relnamespace = current_schema()::regnamespace
          AND relkind IN ('r', 'p') AND relname <> 'runtime_schema_migrations'`,
    );
    expect(residual.rows[0]?.count).toBe("0");
    await migrator.end();
  }
  if (schemaCreated) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
  if (migratorCreated) {
    await admin.query(
      `REVOKE CONNECT ON DATABASE "${databaseName}" FROM "${migratorRole}", "${skillPublisherRole}", "${workerCoordinatorRole}", "${teamCoordinatorRole}", "${adminControlRole}";
       DROP ROLE "${adminControlRole}";
       DROP ROLE "${teamCoordinatorRole}";
       DROP ROLE "${workerCoordinatorRole}";
       DROP ROLE "${skillPublisherRole}";
       DROP ROLE "${migratorRole}"`,
    );
  }
  if (admin !== undefined) await admin.end();
});

describe("Resource Library PostgreSQL 与 RLS", () => {
  it("双租户目录、resolve 与直接 Runtime SQL 都 fail closed", async () => {
    const input = await seedSearchableResource(tenantB, "tenant-b", {
      resource: `resource_b_${unique}`,
      version: `resource_version_b_${unique}`,
      name: "租户 B 文档.txt",
    });
    const own = await catalog.search({ context: tenantB.scope, normalizedQuery: "", limit: 50 });
    expect(own.items.map((item) => item.resourceId)).toContain(input.resourceId);
    expect(own.items.some((item) => String(item.resourceId).includes("resource_first"))).toBe(
      false,
    );
    const guessed = await catalog.resolveVersion({
      context: tenantB.scope,
      resourceId: resourceId(`resource_first_${unique}`),
      versionId: resourceVersionId(`resource_version_first_${unique}`),
    });
    expect(guessed).toEqual({ status: "not_found" });

    const direct = await withTenantTransaction(runtime, tenantB.scope, (client) =>
      client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM resources WHERE tenant_id = $1",
        [tenantA.scope.tenantId],
      ),
    );
    expect(direct.rows[0]?.count).toBe("0");
    await expect(
      withTenantTransaction(runtime, tenantB.scope, (client) =>
        client.query(
          `INSERT INTO resources(
             tenant_id,id,name,normalized_name,origin,visibility,latest_version_number
           ) VALUES ($1,$2,'越权','越权','upload','pending_explicit_commit',0)`,
          [tenantA.scope.tenantId, `resource_cross_${unique}`],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("稳定 updatedAt+id 分页不重复且不自动读取内容", async () => {
    for (const label of ["page-a", "page-b", "page-c"]) {
      await seedSearchableResource(tenantA, label, {
        resource: `resource_${label.replace("-", "_")}_${unique}`,
        version: `resource_version_${label.replace("-", "_")}_${unique}`,
        name: `分页 ${label}.txt`,
      });
    }
    const first = await catalog.search({
      context: tenantA.scope,
      normalizedQuery: normalizeSearchQuery("分页"),
      limit: 2,
    });
    expect(first.items).toHaveLength(2);
    expect(first.nextPosition).toBeDefined();
    const after = first.nextPosition;
    if (after === undefined) throw new Error("Resource 分页缺少下一位置");
    const second = await catalog.search({
      context: tenantA.scope,
      normalizedQuery: normalizeSearchQuery("分页"),
      limit: 2,
      after,
    });
    expect(second.items).toHaveLength(1);
    expect(new Set([...first.items, ...second.items].map((item) => item.resourceId)).size).toBe(3);
  });

  it("FORCE RLS 与 Runtime 最小 ACL 保护不可变版本", async () => {
    const rls = await migrator.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
        WHERE relnamespace=current_schema()::regnamespace
          AND relname = ANY($1::text[]) ORDER BY relname`,
      [["resources", "resource_versions"]],
    );
    expect(rls.rows).toHaveLength(2);
    expect(rls.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true);
    const acl = await migrator.query<{
      resource_update: boolean;
      head_update: boolean;
      name_update: boolean;
      version_update: boolean;
      version_delete: boolean;
    }>(
      `SELECT
         has_table_privilege($1, 'resources', 'UPDATE') AS resource_update,
         has_column_privilege($1, 'resources', 'latest_version_id', 'UPDATE') AS head_update,
         has_column_privilege($1, 'resources', 'name', 'UPDATE') AS name_update,
         has_table_privilege($1, 'resource_versions', 'UPDATE') AS version_update,
         has_table_privilege($1, 'resource_versions', 'DELETE') AS version_delete`,
      [runtimeRole],
    );
    expect(acl.rows[0]).toEqual({
      resource_update: false,
      head_update: true,
      name_update: false,
      version_update: false,
      version_delete: false,
    });
    await expect(
      withTenantTransaction(runtime, tenantA.scope, (client) =>
        client.query("UPDATE resource_versions SET media_type='x/y' WHERE tenant_id=$1", [
          tenantA.scope.tenantId,
        ]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });
  it("个人历史目录按路径查询最近六个月关系并复用稳定 Resource Blob", async () => {
    const input = await seedSearchableResource(tenantA, "history-filesystem", {
      resource: `resource_history_filesystem_${unique}`,
      version: `resource_version_history_filesystem_${unique}`,
      name: "采购合同.docx",
    });

    const receiptId = `receipt-history-filesystem-${unique}`;
    const requestId = `request-history-filesystem-${unique}`;
    const inputText = "把采购合同用于历史目录测试";
    const digest = createHash("sha256").update(inputText).digest("hex");
    const directoryName = `2026-08-07_14-32-08_采购合同风险审查_${unique}`;
    const entryName = `2026-08-07_14-33-10_采购合同_${unique}.docx`;
    await withTenantTransaction(runtime, tenantA.scope, async (client) => {
      await client.query(
        `INSERT INTO thread_input_receipts(
           tenant_id,thread_id,receipt_id,client_request_id,request_digest,requested_mode,
           state,disposition,queued_run_id,queue_sequence,input_sequence,input_text,
           input_attachments,body_digest,body_size_bytes
         ) VALUES (
           $1,$2,$3,$4,$5,'follow_up','pending','queued',$6,1,1,$7,
           jsonb_build_object($8::text,jsonb_build_object($9::text,0)),$5,$10
         )`,
        [
          tenantA.scope.tenantId,
          tenantA.threadId,
          receiptId,
          requestId,
          digest,
          tenantA.runId,
          inputText,
          input.resourceId,
          input.resourceVersionId,
          Buffer.byteLength(inputText, "utf8"),
        ],
      );
    });

    const attachment = {
      context: tenantA.scope,
      threadId: tenantA.threadId,
      resourceId: input.resourceId,
      versionId: input.resourceVersionId,
    };
    await expect(filesystem.resolveThreadAttachment(attachment)).resolves.toMatchObject({
      resourceId: input.resourceId,
      object: { physicalObjectKey: input.physicalObjectKey },
    });
    await expect(
      filesystem.resolveThreadAttachment({ ...attachment, threadId: tenantB.threadId }),
    ).resolves.toBeUndefined();
    await expect(
      filesystem.resolveThreadAttachment({ ...attachment, context: tenantB.scope }),
    ).resolves.toBeUndefined();
    await expect(
      filesystem.resolveThreadAttachment({
        ...attachment,
        context: { ...tenantA.scope, userId: tenantB.scope.userId },
      }),
    ).resolves.toBeUndefined();
    await expect(
      filesystem.resolveThreadAttachment({
        ...attachment,
        versionId: resourceVersionId("version_unknown"),
      }),
    ).resolves.toBeUndefined();

    const lastAttachedAt = await withTenantTransaction(runtime, tenantA.scope, async (client) => {
      await client.query(
        `INSERT INTO thread_history_directories(
           tenant_id,thread_id,directory_name,directory_timestamp,directory_time_zone,naming_state,
           first_file_at,last_file_at,file_count
         )
         SELECT $1,$2,$3,thread.created_at,'Asia/Shanghai','fallback',
                clock_timestamp(),clock_timestamp(),1
           FROM threads thread WHERE thread.tenant_id=$1 AND thread.id=$2`,
        [tenantA.scope.tenantId, tenantA.threadId, directoryName],
      );
      const attached = await client.query<{ epoch: number }>(
        `INSERT INTO thread_history_file_entries(
           tenant_id,thread_id,resource_id,resource_version_id,relation_type,directory_entry_name,
           first_receipt_id,first_attached_at,last_attached_at,attachment_count
         ) VALUES (
           $1,$2,$3,$4,'user_attachment',$5,$6,clock_timestamp()-interval '1 day',clock_timestamp(),1
         )
         RETURNING EXTRACT(EPOCH FROM last_attached_at)::double precision AS epoch`,
        [
          tenantA.scope.tenantId,
          tenantA.threadId,
          input.resourceId,
          input.resourceVersionId,
          entryName,
          receiptId,
        ],
      );
      return attached.rows[0]?.epoch;
    });

    const directories = await filesystem.listRecentDirectories({
      tenantId: tenantA.scope.tenantId,
    });
    expect(directories).toEqual([
      expect.objectContaining({
        threadId: tenantA.threadId,
        name: directoryName,
        fileCount: 1,
      }),
    ]);
    // 用户改名后云盘展示与搜索跟随新标题，Agent 可见的目录名保持不变。
    const renamedTitle = `窗口学习材料_${unique}`;
    await admin.query(
      `UPDATE "${schema}".threads
          SET title=$3,title_source='user',title_generated_at=clock_timestamp(),
              title_generation_version=title_generation_version+1
        WHERE tenant_id=$1 AND id=$2`,
      [tenantA.scope.tenantId, tenantA.threadId, renamedTitle],
    );
    const page = await filesystem.listTaskPage({
      tenantId: tenantA.scope.tenantId,
      query: renamedTitle,
      limit: 10,
    });
    expect(page?.items).toEqual([
      expect.objectContaining({
        name: renamedTitle,
        files: [expect.objectContaining({ taskName: renamedTitle, entryName })],
      }),
    ]);
    await expect(
      filesystem.listRecentDirectories({ tenantId: tenantA.scope.tenantId }),
    ).resolves.toEqual([expect.objectContaining({ name: directoryName })]);

    const files = await filesystem.listThreadFiles({
      tenantId: tenantA.scope.tenantId,
      threadId: tenantA.threadId,
    });
    expect(lastAttachedAt).toEqual(expect.any(Number));
    expect(files).toEqual([
      expect.objectContaining({
        resourceId: input.resourceId,
        versionId: input.resourceVersionId,
        directoryName,
        entryName,
        lastAttachedAtEpochSeconds: lastAttachedAt,
      }),
    ]);
    await expect(filesystem.listRecentFiles({ tenantId: tenantA.scope.tenantId })).resolves.toEqual(
      files,
    );
    await expect(filesystem.listRecentFiles({ tenantId: tenantB.scope.tenantId })).resolves.toEqual(
      [],
    );
    await expect(
      filesystem.listRecentFiles({
        tenantId: tenantA.scope.tenantId,
        threadIds: [tenantA.threadId],
      }),
    ).resolves.toEqual(files);
    await expect(
      filesystem.listRecentFiles({
        tenantId: tenantA.scope.tenantId,
        threadIds: [tenantB.threadId],
      }),
    ).resolves.toEqual([]);
    await expect(
      filesystem.listRecentFiles({
        tenantId: tenantB.scope.tenantId,
        threadIds: [tenantA.threadId],
      }),
    ).resolves.toEqual([]);
    const cloud = await filesystem.list({ tenantId: tenantA.scope.tenantId });
    const listed = cloud.find((file) => file.versionId === input.resourceVersionId);
    expect(listed?.versionCreatedAtEpochSeconds).toEqual(expect.any(Number));
    expect(listed?.versionCreatedAtEpochSeconds).toBeLessThan(lastAttachedAt ?? 0);
    await expect(
      filesystem.resolveHistoryFile({
        tenantId: tenantA.scope.tenantId,
        directoryName,
        entryName,
      }),
    ).resolves.toMatchObject({
      resourceId: input.resourceId,
      versionId: input.resourceVersionId,
      object: { physicalObjectKey: input.physicalObjectKey },
    });
    await expect(
      filesystem.listRecentDirectories({ tenantId: tenantB.scope.tenantId }),
    ).resolves.toEqual([]);
    const download = {
      tenantId: tenantA.scope.tenantId,
      resourceId: input.resourceId,
      versionId: input.resourceVersionId,
    };
    await expect(filesystem.resolveCloudDownload(download)).resolves.toMatchObject({
      resourceId: input.resourceId,
    });
    await admin.query(`UPDATE "${schema}".user_app_feature_settings SET cloud_drive=false`);
    try {
      await expect(filesystem.resolveCloudDownload(download)).rejects.toMatchObject({
        feature: "cloudDrive",
      });
      await expect(filesystem.resolveLibraryFile(download)).rejects.toMatchObject({
        feature: "cloudDrive",
      });
      await expect(filesystem.resolveThreadAttachment(attachment)).resolves.toMatchObject({
        resourceId: input.resourceId,
      });
      await expect(
        withTenantTransaction(runtime, tenantA.scope, (client) =>
          client.query("SELECT enabled FROM user_app_cloud_drive_gate"),
        ),
      ).resolves.toMatchObject({ rows: [{ enabled: false }] });
      await expect(
        withTenantTransaction(runtime, tenantA.scope, (client) =>
          client.query("UPDATE user_app_feature_settings SET cloud_drive=true"),
        ),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await admin.query(`UPDATE "${schema}".user_app_feature_settings SET cloud_drive=true`);
    }
    await expect(filesystem.resolveCloudDownload(download)).resolves.toMatchObject({
      resourceId: input.resourceId,
    });
    await admin.query(
      `UPDATE "${schema}".runs SET origin='evaluation' WHERE tenant_id=$1 AND id=$2`,
      [tenantA.scope.tenantId, tenantA.runId],
    );
    await admin.query(
      `UPDATE "${schema}".threads SET is_evaluation=true WHERE tenant_id=$1 AND id=$2`,
      [tenantA.scope.tenantId, tenantA.threadId],
    );
    await expect(filesystem.resolveThreadAttachment(attachment)).resolves.toBeUndefined();
    await expect(
      filesystem.listThreadFiles({ tenantId: tenantA.scope.tenantId, threadId: tenantA.threadId }),
    ).resolves.toBeUndefined();
    await expect(
      filesystem.resolveHistoryFile({ tenantId: tenantA.scope.tenantId, directoryName, entryName }),
    ).resolves.toBeUndefined();
    await expect(
      filesystem.resolveThreadFile({
        tenantId: tenantA.scope.tenantId,
        threadId: tenantA.threadId,
        entryName,
      }),
    ).resolves.toBeUndefined();
    await expect(
      filesystem.listRecentDirectories({ tenantId: tenantA.scope.tenantId }),
    ).resolves.toEqual([]);
    await expect(filesystem.listRecentFiles({ tenantId: tenantA.scope.tenantId })).resolves.toEqual(
      [],
    );
    await admin.query(
      `UPDATE "${schema}".threads SET is_evaluation=false WHERE tenant_id=$1 AND id=$2`,
      [tenantA.scope.tenantId, tenantA.threadId],
    );
    await admin.query(`UPDATE "${schema}".runs SET origin='normal' WHERE tenant_id=$1 AND id=$2`, [
      tenantA.scope.tenantId,
      tenantA.runId,
    ]);
  });
});
