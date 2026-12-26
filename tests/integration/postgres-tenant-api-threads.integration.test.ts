import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Actor, createHttpIsolation, type HttpIsolation } from "./tenant-isolation-http.js";

let h: HttpIsolation;

beforeAll(async () => {
  h = await createHttpIsolation();
}, 120_000);

afterAll(async () => {
  await h?.close();
});

type Side = HttpIsolation["tenants"]["a"];
type Conversation = Side["teamConversation"];
interface Subject {
  readonly kind: "personal" | "team" | "endUser";
  readonly actor: Actor;
  readonly tenantId?: string;
  readonly conversation: Conversation;
  /** 本方身份之外必须被拒的请求者：他租户、同租户另一名用户、被移除成员。 */
  readonly outsiders: readonly {
    label: string;
    actor: Actor;
    tenantId?: string;
    statuses: number[];
  }[];
}

/** 把夹具展开为三种归属：个人空间、团队空间、API 终端用户；并为每种列出该被拒的身份。 */
function subjects(side: Side, other: Side, sideKey: "a" | "b", otherKey: "a" | "b"): Subject[] {
  const key = { authorization: h.full[sideKey].authorization };
  const otherAuthorization = { authorization: h.full[otherKey].authorization };
  const externalId = side.endUser.externalId;
  return [
    {
      kind: "personal",
      actor: side.owner,
      conversation: side,
      outsiders: [
        { label: "他租户用户（本人空间）", actor: other.owner, statuses: [404] },
        {
          label: "他租户用户（指定本空间）",
          actor: other.owner,
          tenantId: side.owner.scope.tenantId,
          statuses: [403, 404],
        },
        { label: "同租户成员（本人空间）", actor: side.member, statuses: [404] },
        {
          label: "同租户成员（指定所有者空间）",
          actor: side.member,
          tenantId: side.owner.scope.tenantId,
          statuses: [403, 404],
        },
        {
          label: "同租户已移除成员",
          actor: side.removed,
          tenantId: side.owner.scope.tenantId,
          statuses: [403, 404],
        },
      ],
    },
    {
      kind: "team",
      actor: side.owner,
      tenantId: side.teamId,
      conversation: side.teamConversation,
      outsiders: [
        {
          label: "他租户用户（指定本团队）",
          actor: other.owner,
          tenantId: side.teamId,
          statuses: [403, 404],
        },
        { label: "他租户用户（本人空间）", actor: other.owner, statuses: [404] },
        {
          label: "本团队已移除成员",
          actor: side.removed,
          tenantId: side.teamId,
          statuses: [403, 404],
        },
        { label: "本团队所有者但未选团队", actor: side.owner, statuses: [404] },
      ],
    },
    {
      kind: "endUser",
      actor: { ...key, endUser: externalId },
      conversation: side.endUser,
      outsiders: [
        {
          label: "他租户 Key 使用同名终端用户",
          actor: { ...otherAuthorization, endUser: externalId },
          statuses: [404],
        },
        {
          label: "同租户同 Key 的另一名终端用户",
          actor: { ...key, endUser: "Fixture:Other" },
          statuses: [404],
        },
        { label: "同租户所有者（人类身份）", actor: side.owner, statuses: [404] },
      ],
    },
  ];
}

function allSubjects() {
  const { a, b } = h.tenants;
  return [...subjects(a, b, "a", "b"), ...subjects(b, a, "b", "a")];
}

const humanOnly = (subject: Subject) => subject.kind !== "endUser";

describe("HTTP 租户隔离 / 对话、运行与读取（PostgreSQL）", () => {
  it("连续性与上下文只对有权访问对话的身份可见", async () => {
    for (const subject of allSubjects().filter(humanOnly)) {
      const base = `/v1/threads/${subject.conversation.thread.id}`;
      for (const path of ["continuity", "context"]) {
        const options = subject.tenantId === undefined ? {} : { tenantId: subject.tenantId };
        h.ok(await h.request(subject.actor, "GET", `${base}/${path}`, undefined, options));
        for (const outsider of subject.outsiders) {
          const response = await h.request(
            outsider.actor,
            "GET",
            `${base}/${path}`,
            undefined,
            outsider.tenantId === undefined ? {} : { tenantId: outsider.tenantId },
          );
          h.refuse(response, outsider.statuses);
          expect(response.body).not.toContain(subject.conversation.thread.title);
        }
      }
    }
  });

  it("API Key 不能读取连续性与上下文", async () => {
    for (const subject of allSubjects().filter((item) => item.kind === "endUser")) {
      for (const path of ["continuity", "context"]) {
        h.refuse(
          await h.request(
            subject.actor,
            "GET",
            `/v1/threads/${subject.conversation.thread.id}/${path}`,
          ),
          [403],
        );
      }
    }
  });

  it("提交输入与读取回执：他人被拒且回执表不变，回执标识换成他方同样被拒", async () => {
    const tables = ["thread_input_receipts", "threads", "runs", "run_dispatch_outbox"];
    for (const subject of allSubjects().filter(humanOnly)) {
      const url = `/v1/threads/${subject.conversation.thread.id}/inputs`;
      const options = subject.tenantId === undefined ? {} : { tenantId: subject.tenantId };
      const receipt = h.ok<{ receiptId: string }>(
        await h.request(
          subject.actor,
          "POST",
          url,
          { input: `补充 ${randomUUID()}`, mode: "follow_up" },
          options,
        ),
      );
      expect(receipt.receiptId).toBeTruthy();
      h.ok(
        await h.request(subject.actor, "GET", `${url}/${receipt.receiptId}`, undefined, options),
      );
      for (const outsider of subject.outsiders) {
        const where = outsider.tenantId === undefined ? {} : { tenantId: outsider.tenantId };
        await h.unchanged(
          tables,
          () =>
            h.request(outsider.actor, "POST", url, { input: "越权输入", mode: "follow_up" }, where),
          outsider.statuses,
        );
        h.refuse(
          await h.request(outsider.actor, "GET", `${url}/${receipt.receiptId}`, undefined, where),
          outsider.statuses,
        );
      }
    }
  });

  it("回执标识属于别的对话时，即使对话归本人也读不到", async () => {
    const { a } = h.tenants;
    const own = `/v1/threads/${a.thread.id}/inputs`;
    const team = `/v1/threads/${a.teamConversation.thread.id}/inputs`;
    const receipt = h.ok<{ receiptId: string }>(
      await h.request(
        a.owner,
        "POST",
        team,
        { input: "团队回执", mode: "follow_up" },
        { tenantId: a.teamId },
      ),
    );
    h.refuse(await h.request(a.owner, "GET", `${own}/${receipt.receiptId}`));
    h.refuse(await h.request(a.owner, "GET", `${team}/${receipt.receiptId}`));
  });

  it("复制对话：本人可复制，他人被拒，目标团队换成他方被拒且对话与分支记录不变", async () => {
    const tables = ["threads", "thread_forks", "runs", "workspaces"];
    for (const subject of allSubjects().filter(humanOnly)) {
      const url = `/v1/threads/${subject.conversation.thread.id}/forks`;
      const options = subject.tenantId === undefined ? {} : { tenantId: subject.tenantId };
      const forked = h.ok<{ id: string }>(
        await h.request(subject.actor, "POST", url, { title: "复制的对话" }, options),
      );
      expect(forked.id).not.toBe(subject.conversation.thread.id);
      for (const outsider of subject.outsiders) {
        await h.unchanged(
          tables,
          () =>
            h.request(
              outsider.actor,
              "POST",
              url,
              { title: "越权复制" },
              outsider.tenantId === undefined ? {} : { tenantId: outsider.tenantId },
            ),
          outsider.statuses,
        );
      }
    }
    const { a, b } = h.tenants;
    // 请求体中的目标团队换成对方团队：本人对话不能被发布进别人的团队。
    await h.unchanged(
      tables,
      () =>
        h.request(a.owner, "POST", `/v1/threads/${a.thread.id}/forks`, { targetTeamId: b.teamId }),
      [403, 404],
    );
    await h.unchanged(
      tables,
      () =>
        h.request(b.owner, "POST", `/v1/threads/${a.thread.id}/forks`, { targetTeamId: b.teamId }),
      [403, 404],
    );
  });

  it("创建对话受空间成员关系和 Key 权限约束", async () => {
    const tables = [
      "threads",
      "runs",
      "workspaces",
      "api_thread_idempotency_records",
      "thread_execution_heads",
    ];
    const { a, b } = h.tenants;
    const created = h.ok<{ id: string; tenantId?: string }>(
      await h.request(a.owner, "POST", "/v1/threads", { title: "新对话" }),
    );
    expect(created.id).toBeTruthy();
    h.ok(
      await h.request(
        a.owner,
        "POST",
        "/v1/threads",
        { title: "团队新对话" },
        { tenantId: a.teamId },
      ),
    );
    await h.unchanged(
      tables,
      () =>
        h.request(
          a.member,
          "POST",
          "/v1/threads",
          { title: "其他用户的个人空间" },
          { tenantId: a.owner.scope.tenantId },
        ),
      [403, 404],
    );
    const keyOnly = h.ok<{ id: string }>(
      await h.request(
        { authorization: h.full.a.authorization, endUser: "Fixture:Creator" },
        "POST",
        "/v1/threads",
        {
          title: "终端用户新对话",
        },
      ),
    );
    expect(keyOnly.id).toBeTruthy();
    const readOnlyKey = { authorization: `Bearer ${a.key}`, endUser: a.endUser.externalId };
    await h.unchanged(
      tables,
      () => h.request(readOnlyKey, "POST", "/v1/threads", { title: "缺权限" }),
      [403],
    );
    await h.unchanged(
      tables,
      () =>
        h.request(b.owner, "POST", "/v1/threads", { title: "越权创建" }, { tenantId: a.teamId }),
      [403, 404],
    );
    await h.unchanged(
      tables,
      () =>
        h.request(
          a.removed,
          "POST",
          "/v1/threads",
          { title: "已移除成员创建" },
          { tenantId: a.teamId },
        ),
      [403, 404],
    );
    await h.unchanged(
      tables,
      () =>
        h.request({ authorization: "Bearer hk_invalid" }, "POST", "/v1/threads", {
          title: "无凭据",
        }),
      [401],
    );
  });

  it("检索仅返回本人能访问的对话", async () => {
    const { a, b } = h.tenants;
    const path = "/v1/user-app/threads/search";
    for (const [side, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const title = `isolation${randomUUID().replaceAll("-", "")}`;
      const ownThread = h.ok<{ id: string }>(
        await h.request(side.owner, "POST", "/v1/threads", { title }),
      );
      const query = { q: title };
      const search = async (actor: Actor) =>
        h.ok<{ items: { threadId: string }[] }>(await h.request(actor, "POST", path, query)).items;
      const own = await search(side.owner);
      expect(own.map(({ threadId }) => threadId)).toEqual([ownThread.id]);
      expect(await search(other.owner)).toEqual([]);
      expect(await search(side.member)).toEqual([]);
    }
  });

  it("读取运行事件：本人成功，其它身份得到 404；游标与标识不能跨对话", async () => {
    const { a } = h.tenants;
    for (const subject of allSubjects()) {
      await h.seedEvents(subject.conversation);
      const url = `/v1/threads/${subject.conversation.thread.id}/runs/${subject.conversation.run.id}/events`;
      const options = subject.tenantId === undefined ? {} : { tenantId: subject.tenantId };
      const page = h.ok<{ items: { payload: { text?: string } }[] }>(
        await h.request(subject.actor, "GET", url, undefined, options),
      );
      expect(page.items.map(({ payload }) => payload.text)).toEqual([
        `事件 ${subject.conversation.thread.tenantId}`,
        `事件 ${subject.conversation.thread.tenantId}`,
      ]);
      for (const outsider of subject.outsiders) {
        const response = await h.request(
          outsider.actor,
          "GET",
          url,
          undefined,
          outsider.tenantId === undefined ? {} : { tenantId: outsider.tenantId },
        );
        h.refuse(response, outsider.statuses);
        expect(response.body).not.toContain("事件");
      }
    }
    // Run 属于另一对话：路径里换成他对话的 Thread 或 Run，即使两者都归本人也不能混用。
    const personal = a.thread.id;
    const teamRun = a.teamConversation.run.id;
    h.refuse(await h.request(a.owner, "GET", `/v1/threads/${personal}/runs/${teamRun}/events`));
  });

  it("订阅事件流：本人收到事件，其它身份在流开始前被拒", async () => {
    const origin = await h.listen();
    for (const subject of allSubjects()) {
      await h.seedEvents(subject.conversation);
      const path = `/v1/threads/${subject.conversation.thread.id}/runs/${subject.conversation.run.id}/events/stream`;
      const headers = (actor: Actor, tenantId?: string) => ({
        authorization: actor.authorization,
        ...(actor.endUser === undefined ? {} : { "hoox-end-user": actor.endUser }),
        ...(tenantId === undefined ? {} : { "x-tenant-id": tenantId }),
      });
      for (const outsider of subject.outsiders) {
        const response = await fetch(origin + path, {
          headers: headers(outsider.actor, outsider.tenantId),
          signal: AbortSignal.timeout(2_000),
        });
        expect(outsider.statuses).toContain(response.status);
        expect(await response.text()).not.toContain("事件");
      }
      const response = await fetch(origin + path, {
        headers: headers(subject.actor, subject.tenantId),
        signal: AbortSignal.timeout(2_000),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
      if (!reader) throw new Error("缺少 SSE 响应正文");
      const expected = `事件 ${subject.conversation.thread.tenantId}`;
      let received = "";
      try {
        while (!received.includes(expected)) {
          const chunk = await reader.read();
          if (chunk.done) break;
          received += chunk.value;
        }
        expect(received).toContain(expected);
      } finally {
        await reader.cancel().catch(() => undefined);
      }
    }
  });

  it("模型诊断索引与正文仅对所属运行的授权身份可见", async () => {
    const { a, b } = h.tenants;
    const traceA = await h.seedWireTrace(a);
    const traceB = await h.seedWireTrace(b);
    for (const [side, other, trace, foreignTrace] of [
      [a, b, traceA, traceB],
      [b, a, traceB, traceA],
    ] as const) {
      const path = `/v1/threads/${side.thread.id}/runs/${side.run.id}/model-wire-traces`;
      const bodyPath = `${path}/${trace.attempt}/0/0/request/body`;
      const list = h.ok<{ items: { attemptId: string; bodyAvailable: boolean }[] }>(
        await h.request(side.owner, "GET", path),
      );
      expect(list.items).toEqual([
        expect.objectContaining({ attemptId: trace.attempt, bodyAvailable: true }),
      ]);
      const body = await h.request(side.owner, "GET", bodyPath);
      expect(body.statusCode).toBe(200);
      expect(body.rawPayload).toEqual(trace.body);
      for (const actor of [other.owner, side.member]) {
        for (const target of [path, bodyPath]) {
          const response = await h.request(actor, "GET", target);
          h.refuse(response);
          expect(response.body).not.toContain(trace.body.toString());
        }
      }
      h.refuse(
        await h.request(side.owner, "GET", `${path}/${foreignTrace.attempt}/0/0/request/body`),
      );
    }
  });
});
