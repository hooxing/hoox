import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  apiKeyScope,
  createPersonalTenant,
  createRun,
  createThread,
  createUser,
  createWorkspace,
  isoTimestamp,
  membershipId,
  runId,
  tenantId,
  threadId,
  userId,
  workspaceId,
} from "@hoox/domain";
import { expect } from "vitest";
import { createApiKeyToken, hashApiKey } from "../../runtime-ts/packages/identity/src/api-key.js";
import {
  bootstrapEvaluationRole,
  evaluationRoleName,
} from "../../runtime-ts/packages/persistence/src/evaluation-role.js";
import { migrateUp } from "../../runtime-ts/packages/persistence/src/migrations.js";
import { PgApiKeyRepository } from "../../runtime-ts/packages/persistence/src/pg-api-keys.js";
import { PgCoreRepositories } from "../../runtime-ts/packages/persistence/src/pg-core-repositories.js";
import { PgTeamCollaborationRepository } from "../../runtime-ts/packages/persistence/src/pg-team-collaboration.js";
import { PgTeamLinkInvitationRepository } from "../../runtime-ts/packages/persistence/src/pg-team-link-invitations.js";
import { PgUserAppFeatureSettingsRepository } from "../../runtime-ts/packages/persistence/src/pg-user-app-features.js";
import type { TenantScope } from "../../runtime-ts/packages/persistence/src/ports.js";
import {
  createPostgresPool,
  type Pool,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";

export const currentTime = () => isoTimestamp(new Date().toISOString());

export async function createIsolationDatabase() {
  const bootstrap = process.env.DATABASE_BOOTSTRAP_URL;
  if (!bootstrap) throw new Error("隔离测试需要一次性 PostgreSQL 的 DATABASE_BOOTSTRAP_URL");
  const base = new URL(bootstrap);
  const database = base.pathname.slice(1);
  if (!/^[a-z_][a-z0-9_]*$/u.test(database)) throw new Error("测试数据库名称无效");

  const prefix = `it_iso_${process.pid}_${randomBytes(4).toString("hex")}`;
  const schema = `${prefix}_schema`;
  const roles = {
    runtimeRole: `${prefix}_rt`,
    migratorRole: `${prefix}_mg`,
    skillPublisherRole: `${prefix}_sp`,
    workerCoordinatorRole: `${prefix}_wc`,
    teamCoordinatorRole: `${prefix}_tc`,
    adminControlRole: `${prefix}_ac`,
    webhookDispatcherRole: `${prefix}_wd`,
    trajectoryDirectoryRole: `${prefix}_td`,
  };
  const admin = createPostgresPool({ connectionString: bootstrap, schema, maxConnections: 2 });
  const createdRoles: string[] = [];
  const pools: Pool[] = [];
  let schemaCreated = false;

  async function close() {
    try {
      await Promise.all(pools.map((pool) => pool.end()));
      if (schemaCreated) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      if (createdRoles.includes(roles.runtimeRole)) {
        await admin.query(`DROP ROLE IF EXISTS "${evaluationRoleName(roles.runtimeRole)}"`);
      }
      for (const role of createdRoles.reverse()) {
        await admin.query(`DROP OWNED BY "${role}"; DROP ROLE "${role}"`);
      }
    } finally {
      await admin.end();
    }
  }

  try {
    const urls = new Map<string, string>();
    for (const role of Object.values(roles)) {
      const password = randomBytes(24).toString("hex");
      await admin.query(
        `CREATE ROLE "${role}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
      );
      createdRoles.push(role);
      await admin.query(`GRANT CONNECT ON DATABASE "${database}" TO "${role}"`);
      const url = new URL(base);
      url.username = role;
      url.password = password;
      urls.set(role, url.href);
    }
    function connect(role: string) {
      const connectionString = urls.get(role);
      if (!connectionString) throw new Error("隔离数据库角色未初始化");
      const pool = createPostgresPool({ connectionString, schema, maxConnections: 2 });
      pools.push(pool);
      return pool;
    }
    await admin.query(`CREATE SCHEMA "${schema}" AUTHORIZATION "${roles.migratorRole}"`);
    schemaCreated = true;
    await withTransaction(admin, (client) => bootstrapEvaluationRole(client, roles.runtimeRole));
    await migrateUp(connect(roles.migratorRole), { ...roles, schema });
    return {
      admin,
      runtime: connect(roles.runtimeRole),
      team: connect(roles.teamCoordinatorRole),
      control: connect(roles.adminControlRole),
      roles: { ...roles, evaluationRole: evaluationRoleName(roles.runtimeRole) },
      skillPublisher: connect(roles.skillPublisherRole),
      schema,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

type IsolationDatabase = Awaited<ReturnType<typeof createIsolationDatabase>>;

export async function seedStableBlob<Purpose extends "resource" | "trace">(
  admin: Pool,
  input: { tenantId: string; sha256: string; mediaType: string; body: Uint8Array },
  purpose: Purpose,
) {
  const { tenantId, sha256, mediaType, body } = input;
  const referenceId = randomUUID();
  const incarnationId = randomUUID();
  const physicalObjectKey = `isolation/stable/${tenantId}/${purpose}/sha256/${sha256}/incarnations/${incarnationId}`;
  const operationId =
    purpose === "resource"
      ? referenceId
      : `trace-${createHash("sha256").update(referenceId).digest("hex")}`;
  const size = body.byteLength;
  await withTransaction(admin, async (client) => {
    await client.query(
      `INSERT INTO blob_lifecycles(tenant_id,lifecycle_id,purpose,sha256,size,state,current_incarnation_id)
       VALUES($1,$2,$3,$4,$5,'active',$6)`,
      [tenantId, referenceId, purpose, sha256, size, incarnationId],
    );
    await client.query(
      `INSERT INTO blob_incarnations(tenant_id,lifecycle_id,purpose,sha256,size,incarnation_id,physical_object_key,state)
       VALUES($1,$2,$3,$4,$5,$6,$7,'active')`,
      [tenantId, referenceId, purpose, sha256, size, incarnationId, physicalObjectKey],
    );
    await client.query(
      `INSERT INTO blob_commits(tenant_id,operation_id,status,version,snapshot)
       VALUES($1,$2,'completed',1,'{}'::jsonb)`,
      [tenantId, operationId],
    );
    await client.query(
      `INSERT INTO blob_references(tenant_id,reference_id,operation_id,state,purpose,sha256,size,media_type,
            staging_upload_id,lifecycle_id,incarnation_id,physical_object_key)
       VALUES($1,$2,$3,'stable',$4,$5,$6,$7,$2,$2::text::uuid,$8,$9)`,
      [
        tenantId,
        referenceId,
        operationId,
        purpose,
        sha256,
        size,
        mediaType,
        incarnationId,
        physicalObjectKey,
      ],
    );
  });
  const object = {
    kind: "stable" as const,
    tenantId,
    purpose,
    sha256,
    size,
    mediaType,
    incarnationId,
    physicalObjectKey,
  };
  return { referenceId, object };
}

export async function seedIsolationTenants(database: IsolationDatabase) {
  const core = new PgCoreRepositories(database.runtime);
  const teams = new PgTeamCollaborationRepository(database.team);
  const invitations = new PgTeamLinkInvitationRepository(database.team);

  async function createConversation(scope: TenantScope, label: string) {
    const bundle = await core.tenants.get(scope);
    if (!bundle) throw new Error("缺少对话夹具的有效成员关系");
    const now = currentTime();
    const thread = createThread({
      ...bundle,
      id: threadId(`thread_${label}`),
      title: `对话 ${label}`,
      now,
    });
    const run = createRun({ id: runId(`run_${label}`), thread, now });
    const workspace = createWorkspace({ id: workspaceId(`workspace_${label}`), thread, now });
    await expect(core.threads.create(scope, thread)).resolves.toMatchObject({ outcome: "created" });
    await expect(core.runs.create(scope, run)).resolves.toMatchObject({ outcome: "created" });
    await expect(core.workspaces.create(scope, workspace)).resolves.toMatchObject({
      outcome: "created",
    });
    return { thread, run, workspace };
  }

  async function createActor(label: string) {
    const now = currentTime();
    const user = createUser(userId(`user_${label}`), now);
    const personal = createPersonalTenant({
      id: tenantId(`personal_${label}`),
      ownerMembershipId: membershipId(`membership_${label}`),
      owner: user,
      createdAt: now,
    });
    const scope = { tenantId: personal.tenant.id, userId: user.id };
    await expect(
      core.tenants.createPersonal({
        user,
        tenant: personal.tenant,
        membership: personal.ownerMembership,
      }),
    ).resolves.toEqual({ outcome: "created" });
    await database.admin.query(
      `INSERT INTO user_accounts(user_id,personal_tenant_id,email,normalized_email,display_name,
                                 password_algorithm,password_salt,password_hash,created_at,updated_at)
       VALUES($1,$2,$3,$3,$1,'scrypt-v1',decode(repeat('11',16),'hex'),decode(repeat('22',32),'hex'),now(),now())`,
      [scope.userId, scope.tenantId, `${scope.userId}@example.invalid`],
    );
    return { user, personal, scope, authorization: `Bearer fixture-${label}` };
  }

  const platformAdmin = await createActor("platform_admin");
  await database.admin.query(
    "INSERT INTO platform_control_operators(user_id,role,status) VALUES ($1,'admin','active')",
    [platformAdmin.user.id],
  );
  const settings = new PgUserAppFeatureSettingsRepository(database.control);
  const policy = await settings.read(platformAdmin.user.id);
  await settings.save(platformAdmin.user.id, {
    requestId: "isolation_features",
    expectedGeneration: policy.generation,
    team: { ...policy.team, maxMembersPerTeam: 8 },
    features: {
      ...policy.features,
      teams: true,
      scheduledTasks: true,
      personalization: true,
      skillCenter: true,
    },
  });

  async function createSide(label: "a" | "b") {
    const owner = await createActor(`${label}_owner`);
    const admin = await createActor(`${label}_admin`);
    const member = await createActor(`${label}_member`);
    const removed = await createActor(`${label}_removed`);
    const teamId = tenantId(`team_${label}`);
    const teamScope = { tenantId: teamId, userId: owner.user.id };
    await expect(
      teams.create({
        scope: owner.scope,
        teamId,
        membershipId: membershipId(`team_membership_${label}`),
        displayName: `团队 ${label}`,
        createdAt: currentTime(),
      }),
    ).resolves.toMatchObject({ outcome: "succeeded" });

    for (const [actor, role] of [
      [admin, "admin"],
      [member, "member"],
      [removed, "member"],
    ] as const) {
      const invite = await invitations.createLink({
        scope: teamScope,
        role,
        commandId: randomUUID(),
      });
      if (invite.outcome !== "succeeded" || !invite.value.token) {
        throw new Error("未创建团队成员夹具的邀请");
      }
      await expect(
        invitations.accept({ actorUserId: actor.user.id, proof: { token: invite.value.token } }),
      ).resolves.toMatchObject({ outcome: "succeeded" });
    }
    await expect(
      teams.removeMember({ scope: teamScope, targetUserId: removed.user.id }),
    ).resolves.toMatchObject({
      outcome: "succeeded",
    });

    const now = currentTime();
    const key = createApiKeyToken();
    const apiKey = await new PgApiKeyRepository(database.admin).create({
      scope: owner.scope,
      createdBy: owner.user.id,
      keyHash: hashApiKey(key),
      prefix: key.slice(0, 12),
      name: `隔离 ${label}`,
      scopes: ["threads:read", "runs:read", "end-users:represent"].map(apiKeyScope),
      now,
    });
    const apiKeys = new PgApiKeyRepository(database.runtime);
    const principal = await apiKeys.authenticateKey({ token: key, now });
    if (!principal) throw new Error("缺少已生效的 API Key 夹具");
    const externalId = "Fixture:EndUser";
    const mapped = await apiKeys.mapEndUser({ principal, externalId, now });
    if (!mapped || mapped === "disabled") throw new Error("未能造出终端用户夹具");
    return {
      owner,
      admin,
      member,
      removed,
      teamId,
      teamScope,
      ...(await createConversation(owner.scope, label)),
      teamConversation: await createConversation(teamScope, `team_${label}`),
      endUser: {
        externalId,
        ...mapped,
        ...(await createConversation(mapped, `end_user_${label}`)),
      },
      key,
      apiKey,
    };
  }

  const a = await createSide("a");
  const b = await createSide("b");
  const actors = [
    platformAdmin,
    a.owner,
    a.admin,
    a.member,
    a.removed,
    b.owner,
    b.admin,
    b.member,
    b.removed,
  ];
  const identities = new Map(actors.map((actor) => [actor.authorization, actor.scope]));
  return { a, b, core, teams, invitations, identities, platformAdmin, createConversation };
}
