import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PgUserAppFeatureSettingsRepository } from "../../runtime-ts/packages/persistence/src/pg-user-app-features.js";
import { createHttpIsolation, type HttpIsolation } from "./tenant-isolation-http.js";

let fixture: HttpIsolation;

beforeAll(async () => {
  fixture = await createHttpIsolation();
  const settings = new PgUserAppFeatureSettingsRepository(fixture.database.control);
  const userId = fixture.tenants.platformAdmin.user.id;
  const current = await settings.read(userId);
  await settings.save(userId, {
    requestId: randomUUID(),
    expectedGeneration: current.generation,
    team: current.team,
    features: { ...current.features, cloudDrive: true },
  });
}, 60_000);

afterAll(async () => fixture?.close());

type Side = HttpIsolation["tenants"]["a"];
type FileIds = { resourceId: string; versionId: string };

const image = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJr8AAAAASUVORK5CYII=",
  "base64",
);

async function attachFile(side: Side, space: "team" | "personal") {
  const isTeam = space === "team";
  const tenantId = isTeam ? side.teamId : undefined;
  const conversation = isTeam ? side.teamConversation : side;
  const { resourceId, versionId } = await fixture.upload(
    side.owner,
    `${conversation.thread.id}.png`,
    Buffer.concat([image, Buffer.from(conversation.thread.id)]),
    tenantId,
  );
  const file = { resourceId, versionId };
  fixture.ok(
    await fixture.request(
      side.owner,
      "POST",
      `/v1/threads/${conversation.thread.id}/inputs`,
      {
        input: "保存附件",
        mode: "follow_up",
        attachments: [file],
      },
      tenantId === undefined ? {} : { tenantId },
    ),
  );
  return { ...file, threadId: conversation.thread.id };
}

function versionPath({ resourceId, versionId }: FileIds) {
  return `${resourceId}/versions/${versionId}`;
}

it("个人历史列表和文件交付绑定当前空间，附件预览还绑定所属对话", async () => {
  const { a, b } = fixture.tenants;
  const files = [await attachFile(a, "personal"), await attachFile(b, "personal")];
  const sides = [
    [a, b],
    [b, a],
  ] as const;
  for (const [index, [side, other]] of sides.entries()) {
    const file = files[index];
    const otherFile = files[1 - index];
    if (!file || !otherFile) throw new Error("缺少文件夹具");
    const history = "/v1/me/history-files";
    const list = async (actor: Side["owner"]) =>
      fixture.ok<{ items: { threadId: string; files: FileIds[] }[] }>(
        await fixture.request(actor, "GET", history),
      ).items;
    expect(await list(side.owner)).toEqual([
      expect.objectContaining({
        threadId: file.threadId,
        files: [expect.objectContaining({ resourceId: file.resourceId })],
      }),
    ]);
    expect((await list(other.owner)).map(({ threadId }) => threadId)).toEqual([otherFile.threadId]);
    expect(await list(side.member)).toEqual([]);

    const version = versionPath(file);
    for (const path of [
      `/v1/resources/${version}/download`,
      `${history}/${version}/download`,
      `${history}/${version}/preview`,
      `/v1/threads/${file.threadId}/attachments/${version}/preview`,
    ]) {
      expect(fixture.ok<{ url: string }>(await fixture.request(side.owner, "GET", path)).url).toBe(
        fixture.deliveryUrl,
      );
      for (const outsider of [other.owner, side.member]) {
        const denied = await fixture.request(outsider, "GET", path);
        fixture.refuse(denied, [403, 404]);
        expect(denied.body).not.toContain(fixture.deliveryUrl);
      }
    }
    fixture.refuse(
      await fixture.request(
        side.owner,
        "GET",
        `/v1/threads/${file.threadId}/attachments/${versionPath(otherFile)}/preview`,
      ),
    );
  }
});

it("团队文件只可由有效成员导入个人空间，拒绝时不新增资源或 Blob", async () => {
  const { a, b } = fixture.tenants;
  const file = await attachFile(a, "team");
  const otherFile = await attachFile(b, "team");
  const path = "/v1/me/team-files/import";
  const payload = {
    sourceTeamId: a.teamId,
    resourceId: file.resourceId,
    versionId: file.versionId,
  };
  const imported = fixture.ok<FileIds>(await fixture.request(a.owner, "POST", path, payload));
  expect(imported.resourceId).not.toBe(file.resourceId);
  fixture.ok(
    await fixture.request(a.owner, "GET", `/v1/resources/${versionPath(imported)}/download`),
  );
  const tables = [
    "resources",
    "resource_versions",
    "blob_references",
    "blob_lifecycles",
    "blob_incarnations",
    "blob_commits",
  ];
  for (const actor of [b.owner, a.removed]) {
    await fixture.unchanged(
      tables,
      () => fixture.request(actor, "POST", path, payload),
      [403, 404],
    );
  }
  await fixture.unchanged(tables, () =>
    fixture.request(a.owner, "POST", path, {
      ...payload,
      resourceId: otherFile.resourceId,
      versionId: otherFile.versionId,
    }),
  );
});

it("邮件邀请只在收件人的待办中出现，预览、接受与忽略均校验收件人", async () => {
  const { a, b } = fixture.tenants;
  const tables = [
    "team_link_invitations",
    "team_link_invitation_acceptances",
    "memberships",
    "team_invitation_mail_outbox",
  ];
  const { admin } = fixture.database;
  for (const actor of [a.removed, b.removed, a.member]) {
    const identity = `mailbox_${actor.user.id}`;
    const email = `${actor.user.id}@example.invalid`;
    await admin.query(
      "INSERT INTO better_auth_users(id,name,email,email_verified) VALUES ($1,$1,$2,true)",
      [identity, email],
    );
    await admin.query(
      "INSERT INTO better_auth_mailbox_proofs(better_auth_user_id,verified_email) VALUES ($1,$2)",
      [identity, email],
    );
    await admin.query("UPDATE user_accounts SET better_auth_user_id=$1 WHERE user_id=$2", [
      identity,
      actor.user.id,
    ]);
  }
  const invite = async (side: Side) =>
    fixture.ok<{ id: string }>(
      await fixture.request(side.owner, "POST", `/v1/teams/${side.teamId}/email-invitations`, {
        email: `${side.removed.user.id}@example.invalid`,
        role: "member",
      }),
      202,
    ).id;
  const own = await invite(a);
  const other = await invite(b);
  expect(own).toBeTruthy();
  const list = async (actor: Side["owner"]) =>
    fixture
      .ok<{ items: { id: string }[] }>(
        await fixture.request(actor, "GET", "/v1/me/team-invitations"),
      )
      .items.map(({ id }) => id);
  expect(await list(a.removed)).toEqual([own]);
  expect(await list(b.removed)).toEqual([other]);
  expect(await list(a.member)).toEqual([]);
  for (const action of ["preview", "accept", "ignore"]) {
    for (const actor of [b.removed, a.member]) {
      await fixture.unchanged(
        tables,
        () => fixture.request(actor, "POST", `/v1/team-invitations/${action}`, { inviteId: own }),
        [403, 404],
      );
    }
  }
  fixture.ok(
    await fixture.request(a.removed, "POST", "/v1/team-invitations/preview", { inviteId: own }),
  );
  fixture.ok(
    await fixture.request(a.removed, "POST", "/v1/team-invitations/accept", { inviteId: own }),
  );
  fixture.ok(
    await fixture.request(b.removed, "POST", "/v1/team-invitations/ignore", { inviteId: other }),
  );
  expect(await list(a.removed)).toEqual([]);
  expect(await list(b.removed)).toEqual([]);
});
