import { randomBytes, randomUUID } from "node:crypto";
import { apiKeyScope, digestCanonical, runId, threadId, workspaceId } from "@hoox/domain";
import { SkillCenterService } from "@hoox/skill";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiApp } from "../../runtime-ts/apps/api/src/app.js";
import { createThreadCursorCodec } from "../../runtime-ts/apps/api/src/cursor.js";
import { createEmbeddedIdentityAuthService } from "../../runtime-ts/apps/api/src/embedded-identity-auth.js";
import { createLocalAccountAuthService } from "../../runtime-ts/apps/api/src/local-account-auth.js";
import { createApiKeyToken, hashApiKey } from "../../runtime-ts/packages/identity/src/api-key.js";
import { emptyIdentityConfiguration } from "../../runtime-ts/packages/identity/src/index.js";
import { PgApiKeyRepository } from "../../runtime-ts/packages/persistence/src/pg-api-keys.js";
import {
  PgArchiveThreadCommand,
  PgRenamePersonalThreadCommand,
} from "../../runtime-ts/packages/persistence/src/pg-core-repositories.js";
import { PgIdentityConfigurationRepository } from "../../runtime-ts/packages/persistence/src/pg-identity-configuration.js";
import { PgInstallationRepository } from "../../runtime-ts/packages/persistence/src/pg-installation.js";
import { PgLocalAccountRepository } from "../../runtime-ts/packages/persistence/src/pg-local-account.js";
import { PgPersonalizationSettingsRepository } from "../../runtime-ts/packages/persistence/src/pg-personalization-settings.js";
import { PgRunFeedbackRepository } from "../../runtime-ts/packages/persistence/src/pg-run-feedback.js";
import { PgScheduledTaskRepository } from "../../runtime-ts/packages/persistence/src/pg-scheduled-tasks.js";
import { PgSkillCenterRepository } from "../../runtime-ts/packages/persistence/src/pg-skill-center.js";
import { PgTeamRuntimeAccess } from "../../runtime-ts/packages/persistence/src/pg-user-app-features.js";
import {
  withTenantTransaction,
  withTransaction,
} from "../../runtime-ts/packages/persistence/src/postgres.js";
import {
  createIsolationDatabase,
  currentTime,
  seedIsolationTenants,
} from "./tenant-isolation-fixture.js";

let database: Awaited<ReturnType<typeof createIsolationDatabase>>;
let tenants: Awaited<ReturnType<typeof seedIsolationTenants>>;
let app: ReturnType<typeof createApiApp>;
let accounts: ReturnType<typeof createLocalAccountAuthService>;
let configuredProbeAccount: Awaited<ReturnType<typeof accounts.register>>;
const embeddedSecret = randomBytes(32).toString("hex");

beforeAll(async () => {
  database = await createIsolationDatabase();
  tenants = await seedIsolationTenants(database);
  const { runtime, team } = database;
  const preferences = new PgPersonalizationSettingsRepository(runtime, team);
  accounts = createLocalAccountAuthService({
    repository: new PgLocalAccountRepository(runtime),
    clock: { now: currentTime },
  });
  configuredProbeAccount = await accounts.register({
    email: "admin-probe@example.invalid",
    password: randomBytes(24).toString("hex"),
    displayName: "探针夹具管理员",
  });
  await database.admin.query(
    "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','active')",
    [configuredProbeAccount.profile.id],
  );
  const embeddedIdentity = createEmbeddedIdentityAuthService({
    database: runtime,
    configurations: new PgIdentityConfigurationRepository(runtime),
    localAccounts: accounts,
    baseURL: "http://localhost:3000",
    secret: embeddedSecret,
  });
  app = createApiApp(
    {
      auth: {
        resolve: async (request) =>
          tenants.identities.get(request.authorization ?? "") ?? accounts.resolve(request),
      },
      localAccounts: accounts,
      localAccountPasswordRoutes: true,
      embeddedIdentity,
      demoAdminUserId: configuredProbeAccount.profile.id,
      installation: {
        repository: new PgInstallationRepository(runtime),
        administratorAccounts: createLocalAccountAuthService({
          repository: new PgLocalAccountRepository(runtime),
          clock: { now: currentTime },
          initialAdministrator: true,
        }),
        runtimeEnvironment: "production",
      },
      repositories: tenants.core,
      apiKeys: new PgApiKeyRepository(runtime),
      runFeedback: new PgRunFeedbackRepository(runtime),
      archiveThread: new PgArchiveThreadCommand(runtime),
      renamePersonalThread: new PgRenamePersonalThreadCommand(runtime),
      teamCollaboration: tenants.teams,
      teamInvitations: tenants.invitations,
      teamEmailInvitations: { configured: async () => true, repository: tenants.invitations },
      teamRuntimeAccess: new PgTeamRuntimeAccess(runtime),
      personalizations: preferences,
      displayPreferences: preferences,
      scheduledTasks: new PgScheduledTaskRepository(runtime),
      skillCenter: new SkillCenterService(new PgSkillCenterRepository(runtime)),
      cursorCodec: createThreadCursorCodec({
        activeKid: "isolation",
        keys: [{ kid: "isolation", secret: randomBytes(32).toString("base64url") }],
        clock: { now: currentTime },
        ttlMilliseconds: 60_000,
        maximumTtlMilliseconds: 60_000,
      }),
      readiness: { probe: async () => undefined },
      clock: { now: currentTime },
      ids: {
        thread: () => threadId(`thread_${randomUUID()}`),
        run: () => runId(`run_${randomUUID()}`),
        workspace: () => workspaceId(`workspace_${randomUUID()}`),
      },
    },
    { logger: false },
  );
}, 60_000);

afterAll(async () => {
  try {
    await app?.close();
  } finally {
    await database?.close();
  }
});

type Side = typeof tenants.a;
type Actor = Pick<Side["owner"], "authorization"> & { endUser?: string };
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

function request(actor: Actor, method: Method, url: string, payload?: object, tenantId?: string) {
  return app.inject({
    method,
    url,
    headers: {
      authorization: actor.authorization,
      ...(actor.endUser === undefined ? {} : { "hoox-end-user": actor.endUser }),
      "idempotency-key": randomUUID(),
      ...(tenantId === undefined ? {} : { "x-tenant-id": tenantId }),
    },
    ...(payload === undefined ? {} : { payload }),
  });
}

type Response = Awaited<ReturnType<typeof request>>;

function success<T>(response: Response, status = 200) {
  expect(response.statusCode).toBe(status);
  return response.json<{ data: T }>().data;
}

function denied(response: Response, status = 404) {
  expect(response.statusCode).toBe(status);
  expect(response.json<{ error: { code: string } }>().error.code).toBe(
    { 400: "INVALID_REQUEST", 401: "UNAUTHORIZED", 403: "FORBIDDEN", 404: "NOT_FOUND" }[status],
  );
}

type SnapshotTable =
  | "user_accounts"
  | "memberships"
  | "tenants"
  | "team_member_directory"
  | "team_link_invitations"
  | "team_invitation_mail_outbox"
  | "team_invitation_mail_limits"
  | "team_invitation_rate_limits"
  | "team_personalization_settings"
  | "user_personalization_settings"
  | "user_display_preferences"
  | "user_sessions"
  | "runs"
  | "threads"
  | "run_feedback"
  | "run_dispatch_outbox"
  | "scheduled_tasks"
  | "scheduled_task_commands"
  | "scheduled_task_revisions"
  | "scheduled_task_occurrences"
  | "tenant_skill_installations"
  | "tenant_skill_installation_commands"
  | "tenant_skill_installation_audits";

async function snapshot(tables: readonly SnapshotTable[]) {
  const snapshotRows: string[][] = [];
  for (const table of tables) {
    const { rows } = await database.admin.query<{ value: string }>(
      `SELECT to_jsonb(row)::text AS value FROM ${table} AS row ORDER BY value`,
    );
    snapshotRows.push(rows.map(({ value }) => value));
  }
  return digestCanonical(snapshotRows);
}

async function rejectWithoutChanges(
  tables: readonly SnapshotTable[],
  send: () => Promise<Response>,
  status = 404,
) {
  const before = await snapshot(tables);
  denied(await send(), status);
  expect(await snapshot(tables)).toBe(before);
}

const taskTables = [
  "scheduled_tasks",
  "scheduled_task_commands",
  "scheduled_task_revisions",
  "scheduled_task_occurrences",
] as const;
const invitationTables = [
  "team_link_invitations",
  "team_invitation_mail_outbox",
  "team_invitation_mail_limits",
  "team_invitation_rate_limits",
] as const;
const membershipTables = ["memberships", "team_member_directory"] as const;

describe("HTTP 租户隔离 / PostgreSQL", () => {
  it("定时任务列表只含本空间，并拒绝在请求体中引用外空间对话", async () => {
    const { a, b } = tenants;
    const url = "/v1/automations";
    const body = (side: Side) => ({
      targetThreadId: side.thread.id,
      name: `定时任务 ${side.thread.id}`,
      instruction: "整理测试记录",
      firstRunAt: new Date(Date.now() + 86_400_000).toISOString(),
      timezone: "UTC",
    });
    const taskA = success<{ id: string }>(await request(a.owner, "POST", url, body(a)));
    const taskB = success<{ id: string }>(await request(b.owner, "POST", url, body(b)));
    for (const [side, task] of [
      [a, taskA],
      [b, taskB],
    ] as const) {
      const items = success<{ items: { id: string; tenantId: string }[] }>(
        await request(side.owner, "GET", url),
      ).items;
      expect(items.map(({ id, tenantId }) => [id, tenantId])).toEqual([
        [task.id, side.owner.scope.tenantId],
      ]);
    }
    denied(await request(b.owner, "GET", url, undefined, a.owner.scope.tenantId));
    await rejectWithoutChanges(taskTables, () => request(b.owner, "POST", url, body(a)));
  });

  it("定时任务暂停只修改本空间任务", async () => {
    const { a, b } = tenants;
    const task = success<{ id: string }>(
      await request(a.owner, "POST", "/v1/automations", {
        targetThreadId: a.thread.id,
        name: "待暂停的任务",
        instruction: "整理测试记录",
        firstRunAt: new Date(Date.now() + 86_400_000).toISOString(),
        timezone: "UTC",
      }),
    );
    const url = `/v1/automations/${task.id}`;
    const body = { action: "pause" };
    await rejectWithoutChanges(taskTables, () => request(b.owner, "PATCH", url, body));
    expect(success(await request(a.owner, "PATCH", url, body))).toMatchObject({
      id: task.id,
      status: "paused",
    });
  });

  it("团队邀请列表及分页游标限定在当前团队", async () => {
    const { a, b } = tenants;
    const url = (side: Side) => `/v1/teams/${side.teamId}/invitations`;
    const cursors: string[] = [];
    for (const side of [a, b]) {
      const list = success<{ items: { id: string }[]; nextCursor: string }>(
        await request(side.owner, "GET", `${url(side)}?limit=1`),
      );
      expect(list.items).toHaveLength(1);
      expect(list.nextCursor).toBe(list.items[0]?.id);
      expect(list.nextCursor).toBeTruthy();
      const remaining = success<{ items: { id: string }[] }>(
        await request(side.owner, "GET", `${url(side)}?cursor=${list.nextCursor}`),
      );
      expect(remaining.items.length).toBeGreaterThan(0);
      const { rows } = await database.admin.query<{ id: string }>(
        "SELECT id FROM team_link_invitations WHERE tenant_id=$1 ORDER BY created_at DESC,id DESC",
        [side.teamId],
      );
      const received = [...list.items, ...remaining.items].map(({ id }) => id);
      expect(received).toEqual(rows.map(({ id }) => id));
      cursors.push(list.nextCursor);
    }
    denied(await request(b.owner, "GET", url(a)));
    const [cursor] = cursors;
    denied(await request(b.owner, "GET", `${url(b)}?cursor=${cursor}`), 400);
  });

  it.each([
    { operation: "撤销链接", method: "DELETE", path: "invitations", status: 200 },
    { operation: "重发邮箱邀请", method: "POST", path: "email-invitations", status: 202 },
  ] as const)("团队邀请的$operation限于本空间", async ({ method, path, status }) => {
    const { a, b } = tenants;
    const createUrl = `/v1/teams/${a.teamId}/${path}`;
    const createBody =
      method === "DELETE"
        ? { role: "member" }
        : { email: "recipient@example.invalid", role: "member" };
    await rejectWithoutChanges(invitationTables, () =>
      request(b.owner, "POST", createUrl, createBody),
    );
    const inviteId =
      method === "DELETE"
        ? success<{ invitation: { id: string } }>(
            await request(a.owner, "POST", createUrl, createBody),
            201,
          ).invitation.id
        : success<{ id: string }>(await request(a.owner, "POST", createUrl, createBody), 202).id;
    const url = (side: Side) =>
      `/v1/teams/${side.teamId}/${path}/${inviteId}${method === "POST" ? "/resend" : ""}`;
    await rejectWithoutChanges(invitationTables, () => request(b.owner, method, url(a)));
    await rejectWithoutChanges(invitationTables, () => request(b.owner, method, url(b)));
    const result = success(await request(a.owner, method, url(a)), status);
    expect(result).toMatchObject(
      method === "DELETE" ? { revoked: true } : { deliveryStatus: "queued" },
    );
    const { rows } = await database.admin.query(
      "SELECT revoked_at FROM team_link_invitations WHERE tenant_id=$1 AND id=$2",
      [a.teamId, inviteId],
    );
    expect(rows).toEqual([{ revoked_at: expect.any(Date) }]);
  });

  it("团队个性化仅本空间管理员可写，降级在下一次请求生效", async () => {
    const { a, b } = tenants;
    const url = (side: Side) => `/v1/teams/${side.teamId}/personalization`;
    const content = { content: "团队偏好甲", expectedVersion: 0 };
    expect(success(await request(a.admin, "PUT", url(a), content))).toMatchObject({
      teamId: a.teamId,
      version: 1,
      canEdit: true,
    });
    expect(
      success(await request(b.admin, "PUT", url(b), { ...content, content: "团队偏好乙" })),
    ).toMatchObject({ teamId: b.teamId, version: 1, canEdit: true });
    const edited = { content: "更新团队偏好甲", expectedVersion: 1 };
    await rejectWithoutChanges(["team_personalization_settings"], () =>
      request(b.admin, "PUT", url(a), edited),
    );
    await rejectWithoutChanges(["team_personalization_settings"], () =>
      request(a.member, "PUT", url(a), edited),
    );
    const roleUrl = `/v1/teams/${a.teamId}/members/${a.admin.user.id}`;
    await rejectWithoutChanges(membershipTables, () =>
      request(b.owner, "PATCH", roleUrl, { role: "member" }, a.teamId),
    );
    expect(
      success(await request(a.owner, "PATCH", roleUrl, { role: "member" }, a.teamId)),
    ).toMatchObject({ role: "member" });
    await rejectWithoutChanges(["team_personalization_settings"], () =>
      request(a.admin, "PUT", url(a), edited),
    );
    expect(success(await request(a.admin, "GET", url(a)))).toMatchObject({
      content: content.content,
      version: 1,
      canEdit: false,
    });
    denied(await request(b.admin, "GET", url(a)));
  });

  it("团队成员列表限定在本空间，移除在下一次请求生效", async () => {
    const { a, b } = tenants;
    const url = (side: Side) => `/v1/teams/${side.teamId}/members`;
    for (const side of [a, b]) {
      const members = success<{ items: { userId: string }[] }>(
        await request(side.member, "GET", url(side), undefined, side.teamId),
      );
      expect(members.items.map(({ userId }) => userId).sort()).toEqual(
        [side.owner.user.id, side.admin.user.id, side.member.user.id].sort(),
      );
      denied(await request(side.removed, "GET", url(side), undefined, side.teamId));
    }
    denied(await request(b.member, "GET", url(a), undefined, a.teamId));
    const memberUrl = `${url(a)}/${a.member.user.id}`;
    await rejectWithoutChanges(membershipTables, () =>
      request(b.owner, "DELETE", memberUrl, undefined, a.teamId),
    );
    expect(success(await request(a.owner, "DELETE", memberUrl, undefined, a.teamId))).toEqual({
      removed: true,
    });
    denied(await request(a.member, "GET", url(a), undefined, a.teamId));
    const leave = `/v1/teams/${a.teamId}/leave`;
    await rejectWithoutChanges(membershipTables, () =>
      request(b.admin, "POST", leave, undefined, a.teamId),
    );
    expect(success(await request(a.admin, "POST", leave, undefined, a.teamId))).toEqual({
      left: true,
    });
    denied(await request(a.admin, "GET", url(a), undefined, a.teamId));
  });

  it("团队目录只列自己的团队，外部身份不能创建、改名或解散目标空间", async () => {
    const { a, b } = tenants;
    const tables = ["tenants", ...membershipTables] as const;
    const list = (side: Side) => request(side.owner, "GET", "/v1/me/teams");
    const capabilities = "/v1/me/team-capabilities";
    for (const side of [a, b]) {
      const { items } = success<{ items: { id: string }[] }>(await list(side));
      expect(items.map(({ id }) => id)).toEqual([side.teamId]);
      expect(success(await request(side.owner, "GET", capabilities))).toMatchObject({
        limits: { maxMembersPerTeam: 8 },
        emailInvitesAvailable: true,
      });
    }
    denied(await request({ authorization: `Bearer ${b.key}` }, "GET", capabilities), 403);
    denied(await request(b.owner, "GET", "/v1/me/teams", undefined, a.owner.scope.tenantId));
    const body = { displayName: "用于管理回归的团队" };
    await rejectWithoutChanges(tables, () =>
      request(b.owner, "POST", "/v1/teams", body, a.owner.scope.tenantId),
    );
    const team = success<{ id: string }>(await request(a.owner, "POST", "/v1/teams", body));
    const url = `/v1/teams/${team.id}`;
    const rename = { displayName: "改名后的团队" };
    await rejectWithoutChanges(tables, () => request(b.owner, "PATCH", url, rename, team.id));
    expect(success(await request(a.owner, "PATCH", url, rename, team.id))).toMatchObject(rename);
    await rejectWithoutChanges(tables, () => request(b.owner, "DELETE", url, undefined, team.id));
    expect(success(await request(a.owner, "DELETE", url, undefined, team.id))).toEqual({
      dissolved: true,
    });
    const { items } = success<{ items: { id: string }[] }>(await list(a));
    expect(items.map(({ id }) => id)).toEqual([a.teamId]);
  });

  it("个人个性化限定在本人空间", async () => {
    const { a, b } = tenants;
    const url = "/v1/me/personalization";
    for (const side of [a, b]) {
      const body = {
        content: `个人偏好 ${side.owner.user.id}`,
        expectedVersion: 0,
        applyToTeamTasks: true,
      };
      expect(success(await request(side.owner, "PUT", url, body))).toMatchObject({
        content: body.content,
        version: 1,
      });
      expect(success(await request(side.owner, "GET", url))).toMatchObject({
        content: body.content,
        version: 1,
      });
    }
    denied(await request(b.owner, "GET", url, undefined, a.owner.scope.tenantId));
    await rejectWithoutChanges(["user_personalization_settings"], () =>
      request(
        b.owner,
        "PUT",
        url,
        {
          content: "跨空间更新",
          expectedVersion: 1,
          applyToTeamTasks: false,
        },
        a.owner.scope.tenantId,
      ),
    );
  });

  it("本地登录校验账号密码，退出只撤销出示的会话", async () => {
    const a = { email: "login-a@example.invalid", password: randomBytes(20).toString("hex") };
    const b = { email: "login-b@example.invalid", password: randomBytes(20).toString("hex") };
    const accountA = await accounts.register({ ...a, displayName: "用户甲" });
    const accountB = await accounts.register({ ...b, displayName: "用户乙" });
    const anonymous = { authorization: "" };
    const login = (input: typeof a) => request(anonymous, "POST", "/v1/auth/login", input);
    const sessionA = success<{ accessToken: string; profile: { id: string } }>(await login(a));
    const sessionB = success<{ accessToken: string; profile: { id: string } }>(await login(b));
    expect(sessionA.profile.id).toBe(accountA.profile.id);
    expect(sessionB.profile.id).toBe(accountB.profile.id);
    await rejectWithoutChanges(
      ["user_sessions"],
      () => login({ email: a.email, password: b.password }),
      401,
    );
    const tokenA = { authorization: `Bearer ${sessionA.accessToken}` };
    const tokenB = { authorization: `Bearer ${sessionB.accessToken}` };
    const path = "/v1/auth/logout";
    expect(success(await request(tokenB, "POST", path))).toEqual({ loggedOut: true });
    expect((await request(tokenA, "GET", "/v1/auth/me")).statusCode).toBe(200);
    denied(await request(tokenB, "GET", "/v1/auth/me"), 401);
    expect(success(await request(tokenA, "POST", path))).toEqual({ loggedOut: true });
    denied(await request(tokenA, "GET", "/v1/auth/me"), 401);
  });

  it("嵌入认证的会话读取与兑换绑定当前 Cookie", async () => {
    await database.admin.query(
      "UPDATE installation_state SET registration_default_enabled=true WHERE singleton",
    );
    const origin = "http://localhost:3000";
    async function signUp(label: string) {
      const email = `${label}@example.invalid`;
      const result = await app.inject({
        method: "POST",
        url: "/api/auth/sign-up/email",
        headers: { origin },
        payload: {
          email,
          name: label,
          password: randomBytes(24).toString("hex"),
        },
      });
      expect(result.statusCode).toBe(200);
      const cookies = result.cookies.map(({ name, value }) => `${name}=${value}`).join("; ");
      if (!cookies) throw new Error("嵌入认证缺少会话 Cookie");
      return { cookie: cookies, id: result.json<{ user: { id: string } }>().user.id, email };
    }
    const a = await signUp("auth-fixture-a");
    const b = await signUp("auth-fixture-b");
    const url = "/api/auth/get-session";
    for (const actor of [a, b]) {
      const response = await app.inject({ method: "GET", url, headers: { cookie: actor.cookie } });
      expect(response.statusCode).toBe(200);
      expect(response.json<{ user: { id: string } }>().user.id).toBe(actor.id);
    }
    const anonymous = await app.inject({ method: "GET", url });
    expect(anonymous.statusCode).toBe(200);
    expect(anonymous.json()).toBeNull();
    const sessions = async () =>
      (await database.admin.query("SELECT id,user_id FROM better_auth_sessions ORDER BY id")).rows;
    const before = await sessions();
    expect(before).toHaveLength(2);
    for (const method of ["DELETE", "OPTIONS", "PATCH", "PUT"] as const) {
      const response = await app.inject({ method, url, headers: { cookie: b.cookie, origin } });
      expect(response.statusCode, method).toBe(404);
    }
    expect(await sessions()).toEqual(before);

    const exchangeUrl = "/v1/auth/exchange";
    const userIds = new Set<string>();
    for (const actor of [a, b]) {
      const response = await app.inject({
        method: "POST",
        url: exchangeUrl,
        headers: { cookie: actor.cookie, origin },
      });
      const { profile, accessToken } = success<{
        profile: { id: string; email: string };
        accessToken: string;
      }>(response);
      expect(profile.email).toBe(actor.email);
      userIds.add(profile.id);
      expect(
        success(await request({ authorization: `Bearer ${accessToken}` }, "GET", "/v1/auth/me")),
      ).toMatchObject({ id: profile.id });
    }
    expect(userIds.size).toBe(2);
    const beforeExchange = await snapshot(["user_sessions"]);
    denied(await app.inject({ method: "POST", url: exchangeUrl, headers: { origin } }), 401);
    expect(await snapshot(["user_sessions"])).toBe(beforeExchange);
  });

  it("注册开关保护账号写入，后台身份探针只接受有权限的有效会话", async () => {
    const registration = "/v1/auth/register";
    const accountsTables = ["user_accounts", "user_sessions", "memberships", "tenants"] as const;
    const anonymous = { authorization: "" };
    const registered = [];
    const configuration = new PgIdentityConfigurationRepository(database.control);
    const changeRegistration = async (enabled: boolean, expectedVersionToken: number) => {
      await expect(
        configuration.save({
          actorUserId: configuredProbeAccount.profile.id,
          configuration: {
            ...emptyIdentityConfiguration(enabled),
            versionToken: expectedVersionToken + 1,
          },
          secrets: { providerSecrets: {} },
          expectedVersionToken,
          idempotencyKey: randomUUID(),
          requestDigest: digestCanonical([enabled, expectedVersionToken]),
          reason: "验证注册权限",
          secret: embeddedSecret,
        }),
      ).resolves.toBe("saved");
    };
    await changeRegistration(true, 0);
    try {
      for (const label of ["alpha", "beta"]) {
        const input = {
          email: `registration-${label}@example.invalid`,
          password: randomBytes(24).toString("hex"),
          displayName: "普通注册账号",
        };
        const session = success<{ accessToken: string; profile: { id: string } }>(
          await request(anonymous, "POST", registration, input),
        );
        registered.push(session);
        const before = await snapshot(accountsTables);
        expect(
          (
            await request(anonymous, "POST", registration, {
              ...input,
              password: randomBytes(24).toString("hex"),
            })
          ).statusCode,
        ).toBe(409);
        expect(await snapshot(accountsTables)).toEqual(before);
      }
      expect(new Set(registered.map(({ profile }) => profile.id)).size).toBe(2);
      await changeRegistration(false, 1);
      await rejectWithoutChanges(
        accountsTables,
        () =>
          request(anonymous, "POST", registration, {
            email: "registration-closed@example.invalid",
            password: randomBytes(24).toString("hex"),
            displayName: "关闭注册夹具",
          }),
        403,
      );
    } finally {
      const current = await configuration.read(embeddedSecret, configuredProbeAccount.profile.id);
      if (current?.configuration.registrationEnabled === false)
        await changeRegistration(true, current.configuration.versionToken);
    }
    const adminActor = { authorization: `Bearer ${configuredProbeAccount.accessToken}` };
    const adminPath = "/v1/auth/admin-principal";
    const previewPath = "/v1/auth/demo-admin-access";
    expect(success(await request(adminActor, "GET", adminPath))).toEqual({
      userId: configuredProbeAccount.profile.id,
    });
    expect((await request(adminActor, "GET", previewPath)).statusCode).toBe(204);
    for (const session of registered) {
      const actor = { authorization: `Bearer ${session.accessToken}` };
      denied(await request(actor, "GET", adminPath), 401);
      denied(await request(actor, "GET", previewPath), 401);
    }
    await accounts.logout(adminActor.authorization);
    denied(await request(adminActor, "GET", adminPath), 401);
    denied(await request(adminActor, "GET", previewPath), 401);
  });

  it("展示偏好按认证用户分别读写，集成凭据不可读写", async () => {
    const { a, b } = tenants;
    const url = "/v1/me/display-preferences";
    for (const [side, displayDetail] of [
      [a, "detailed"],
      [b, "result"],
    ] as const) {
      expect(success(await request(side.owner, "PUT", url, { displayDetail }))).toEqual({
        displayDetail,
      });
    }
    expect(success(await request(a.owner, "GET", url))).toEqual({ displayDetail: "detailed" });
    expect(success(await request(b.owner, "GET", url))).toEqual({ displayDetail: "result" });
    const integration = { authorization: `Bearer ${b.key}` };
    denied(await request(integration, "GET", url), 403);
    await rejectWithoutChanges(
      ["user_display_preferences"],
      () => request(integration, "PUT", url, { displayDetail: "milestones" }),
      403,
    );
  });

  it("技能安装列表、配置及卸载按当前空间隔离", async () => {
    const { a, b } = tenants;
    const tableNames = [
      "tenant_skill_installations",
      "tenant_skill_installation_commands",
      "tenant_skill_installation_audits",
    ] as const;
    const root = "/v1/me/skills";
    const keyA = "fixture-a";
    const keyB = "fixture-b";
    await withTransaction(database.admin, async (client) => {
      for (const key of [keyA, keyB]) {
        await client.query(
          `INSERT INTO skills(id,canonical_key,publisher,display_name,recommended_version,status)
           VALUES($1,$1,'测试发布者',$1,'1.0.0','active')`,
          [key],
        );
        await client.query(
          `INSERT INTO skill_versions(skill_id,version,description,compatibility,package_digest,
                                      entrypoint_path,entrypoint_digest,package_blob_ref,security_status,status)
           VALUES($1,'1.0.0','隔离检查','runtime >= 1',repeat('a',64),'SKILL.md',repeat('b',64),$2,'verified','available')`,
          [key, `skills/${key}/1.0.0/package`],
        );
      }
    });
    const catalog = "/v1/skills?q=fixture-";
    for (const side of [a, b]) {
      const { items } = success<{ items: { canonicalKey: string }[] }>(
        await request(side.owner, "GET", catalog),
      );
      expect(items.map(({ canonicalKey }) => canonicalKey)).toEqual([keyA, keyB]);
    }
    denied(await request(b.owner, "GET", catalog, undefined, a.owner.scope.tenantId));
    const installBody = (key: string) => ({ version: "recommended", invocationName: key });
    const installationA = success<{ versionToken: number }>(
      await request(a.owner, "PUT", `${root}/${keyA}`, installBody(keyA)),
    );
    success(await request(b.owner, "PUT", `${root}/${keyB}`, installBody(keyB)));
    for (const [side, key] of [
      [a, keyA],
      [b, keyB],
    ] as const) {
      const list = success<{ items: { canonicalKey: string }[] }>(
        await request(side.owner, "GET", root),
      );
      expect(list.items.map(({ canonicalKey }) => canonicalKey)).toEqual([key]);
    }
    const foreign = a.owner.scope.tenantId;
    const before = await snapshot(tableNames);
    for (const [own, other] of [
      [a, b],
      [b, a],
    ] as const) {
      await withTenantTransaction(database.runtime, own.owner.scope, async (client) => {
        for (const table of tableNames) {
          const { rows } = await client.query(`SELECT tenant_id FROM ${table}`);
          expect(rows, table).toEqual([{ tenant_id: own.owner.scope.tenantId }]);
        }
        const result = await client.query(
          "UPDATE tenant_skill_installations SET status='disabled' WHERE tenant_id=$1",
          [other.owner.scope.tenantId],
        );
        expect(result.rowCount).toBe(0);
      });
    }
    expect(await snapshot(tableNames)).toBe(before);
    denied(await request(b.owner, "GET", root, undefined, foreign));
    await rejectWithoutChanges(tableNames, () =>
      request(b.owner, "PUT", `${root}/${keyA}`, installBody(keyA), foreign),
    );
    const url = `${root}/${keyA}`;
    const edit = { expectedVersionToken: installationA.versionToken, enabled: false };
    await rejectWithoutChanges(tableNames, () => request(b.owner, "PATCH", url, edit));
    await rejectWithoutChanges(tableNames, () => request(b.owner, "PATCH", url, edit, foreign));
    const patched = success<{ versionToken: number }>(await request(a.owner, "PATCH", url, edit));
    expect(patched).toMatchObject({ status: "disabled" });
    const uninstall = `${url}?expectedVersionToken=${patched.versionToken}`;
    await rejectWithoutChanges(tableNames, () => request(b.owner, "DELETE", uninstall));
    await rejectWithoutChanges(tableNames, () =>
      request(b.owner, "DELETE", uninstall, undefined, foreign),
    );
    expect(success(await request(a.owner, "DELETE", uninstall))).toEqual({
      canonicalKey: keyA,
      uninstalled: true,
    });
    expect(success(await request(a.owner, "GET", root))).toEqual({ items: [] });
  });

  it("API Key 仅可读取本空间的对话，吊销在下一次请求生效", async () => {
    const { a, b } = tenants;
    const keyRepo = new PgApiKeyRepository(database.admin);
    const revocableKey = createApiKeyToken();
    const revokeTarget = await keyRepo.create({
      scope: a.owner.scope,
      createdBy: a.owner.user.id,
      keyHash: hashApiKey(revocableKey),
      prefix: revocableKey.slice(0, 12),
      name: "撤销夹具",
      scopes: [apiKeyScope("threads:read")],
      now: currentTime(),
    });
    const credential = (key: string) => ({ authorization: `Bearer ${key}` });
    const url = (side: Side) => `/v1/threads/${side.thread.id}`;
    expect(success(await request(credential(revocableKey), "GET", url(a)))).toMatchObject({
      id: a.thread.id,
    });
    expect(success(await request(credential(b.key), "GET", url(b)))).toMatchObject({
      id: b.thread.id,
    });
    denied(await request(credential(b.key), "GET", url(a)));
    await expect(
      keyRepo.revoke(a.owner.scope, revokeTarget.id, currentTime()),
    ).resolves.toMatchObject({ id: revokeTarget.id });
    denied(await request(credential(revocableKey), "GET", url(a)), 401);
  });

  it("团队和同名 API 终端用户的对话及运行各自隔离", async () => {
    const { a, b } = tenants;
    function represented(side: Side) {
      return { authorization: `Bearer ${side.key}`, endUser: side.endUser.externalId };
    }
    for (const [side, other] of [
      [a, b],
      [b, a],
    ] as const) {
      for (const [actor, scope, conversation, outsider, otherScope] of [
        [side.owner, side.teamId, side.teamConversation, other.owner, other.teamId],
        [represented(side), undefined, side.endUser, represented(other), undefined],
      ] as const) {
        const list = success<{ items: { id: string }[] }>(
          await request(actor, "GET", "/v1/threads", undefined, scope),
        );
        expect(list.items.map(({ id }) => id)).toEqual([conversation.thread.id]);
        const path = `/v1/threads/${conversation.thread.id}`;
        const runs = success<{ items: { id: string }[] }>(
          await request(actor, "GET", `${path}/runs`, undefined, scope),
        );
        expect(runs.items.map(({ id }) => id)).toEqual([conversation.run.id]);
        const runPath = `${path}/runs/${conversation.run.id}`;
        expect(success(await request(actor, "GET", runPath, undefined, scope))).toMatchObject({
          id: conversation.run.id,
        });
        denied(await request(outsider, "GET", `${path}/runs`, undefined, otherScope));
        denied(await request(outsider, "GET", runPath, undefined, otherScope));
      }
    }
  });

  it("运行反馈与取消只修改请求身份所属的运行", async () => {
    const { a, b } = tenants;
    const runUrl = (side: Side) => `/v1/threads/${side.thread.id}/runs/${side.run.id}`;
    const url = (side: Side) => `${runUrl(side)}/feedback`;
    for (const [side, rating] of [
      [a, "up"],
      [b, "down"],
    ] as const) {
      expect(success(await request(side.owner, "PUT", url(side), { rating }))).toMatchObject({
        feedback: { runId: side.run.id, rating },
      });
      expect(success(await request(side.owner, "GET", url(side)))).toMatchObject({
        feedback: { runId: side.run.id, rating },
      });
    }
    denied(await request(b.owner, "GET", url(a)));
    await rejectWithoutChanges(["run_feedback"], () =>
      request(b.owner, "PUT", url(a), { rating: "down" }),
    );
    await rejectWithoutChanges(["run_feedback"], () => request(b.owner, "DELETE", url(a)));
    expect(success(await request(a.owner, "DELETE", url(a)))).toEqual({ feedback: null });
    await rejectWithoutChanges(["runs", "run_dispatch_outbox"], () =>
      request(b.owner, "DELETE", runUrl(a)),
    );
    expect(success(await request(a.owner, "DELETE", runUrl(a)))).toMatchObject({
      id: a.run.id,
      status: "cancelled",
    });
  });

  it("个人对话改名和归档只写入本人空间", async () => {
    const { a, b } = tenants;
    const url = `/v1/threads/${a.thread.id}`;
    const body = { title: "新的对话名称" };
    await rejectWithoutChanges(["threads"], () => request(b.owner, "PATCH", url, body));
    expect(success(await request(a.owner, "PATCH", url, body))).toMatchObject({
      id: a.thread.id,
      title: body.title,
    });
    await rejectWithoutChanges(["threads", "runs"], () => request(b.owner, "DELETE", url));
    expect(success(await request(a.owner, "DELETE", url))).toMatchObject({
      id: a.thread.id,
      status: "archived",
    });
  });
});
