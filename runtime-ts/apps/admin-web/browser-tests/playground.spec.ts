import { expect, test } from "@playwright/test";

for (const outcome of ["succeeded", "failed"] as const) {
  test(`试跑随执行显示思考、工具、确认请求和${outcome === "succeeded" ? "回复" : "失败原因"}`, async ({
    page,
  }) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        "hoox.admin-session.v1",
        JSON.stringify({
          accessToken: "hoox_session_local-placeholder",
          expiresAt: "2099-12-31T23:59:59Z",
        }),
      ),
    );
    const receipt = { tenantId: "space_lin", runId: "run_weather", threadId: "thread_weather" };
    const now = "2026-12-09T09:00:00Z";
    const question = "明天去杭州需要带伞吗？";
    const stages: [string, string, string][] = [
      ["reasoning", "正在思考", "running"],
      ["tool", "查看天气预报", "running"],
      ["waiting", "要查询杭州的逐小时预报吗？", "waiting"],
      outcome === "succeeded"
        ? ["assistant", "明天下午有雨，请带伞。", "completed"]
        : ["error", "天气服务连接超时", "failed"],
    ];
    let stage = 0;
    const definition = { id: "agent_weather" };
    const revision = { id: "rev_weather", revision: 1, displayName: "出行助手", status: "draft" };
    await page.route("**/v1/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      const send = (data: unknown) =>
        route.fulfill({ json: { version: "v1", requestId: "req_weather", data } });
      if (path.endsWith("/installation")) return send({ initialized: true });
      if (path.endsWith("/admin-principal"))
        return send({ userId: "user_lin", displayName: "林晓", role: "admin" });
      if (path.endsWith("/access")) return send({ allowed: true });
      if (path.endsWith("/skill-publication-access"))
        return send({ role: "admin", namespaces: [] });
      if (path.endsWith("/agent-definitions"))
        return send({ items: [{ definition, revision }], canManage: true });
      if (path.endsWith("/revisions")) return send({ items: [revision] });
      if (path.endsWith(`/revisions/${revision.id}`))
        return send({
          ...revision,
          content: { displayName: revision.displayName, tools: { mode: "platform_default" } },
        });
      if (path.endsWith("/playground/runs")) return send(receipt);
      if (path.endsWith("/space_lin/run_weather")) {
        const records = stages.slice(0, stage + 1).map(([kind, summary, status], i) => ({
          id: String(i),
          sequence: i + 1,
          endSequence: i + 1,
          startedAt: now,
          kind,
          status,
          summary,
          event: kind,
          ...(kind === "assistant" ? { detail: { text: summary } } : {}),
        }));
        return send({
          attemptId: "attempt_weather",
          contentAccess: true,
          run: {
            ...receipt,
            threadTitle: question,
            userInput: question,
            attempts: [],
            createdAt: now,
            updatedAt: now,
            status: stage === 3 ? outcome : stage === 2 ? "waiting" : "running",
            usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, generationDurationMs: 0 },
          },
          timeline: {
            records,
            stats: { recordCount: records.length, modelSteps: 1, errors: 0, toolCalls: 1 },
          },
        });
      }
      if (path.endsWith("/trajectory")) {
        const replies = stages.slice(0, stage + 1).map(([, summary]) => ({
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: summary }] },
        }));
        return send({
          bytes: 100,
          hasMore: false,
          events: [{ type: "prompt", text: question }, ...replies].map((event, i) => ({
            schemaVersion: 1,
            sequence: i + 1,
            occurredAt: now,
            monotonicOffsetMs: i,
            source: "pi",
            type: event.type,
            event,
            agentThreadId: "",
            agentTurnId: "",
          })),
        });
      }
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto("/admin/playground");
    await page.getByRole("combobox", { name: /^Agent/ }).selectOption(definition.id);
    await page.getByRole("combobox", { name: /^版本/ }).click();
    await page.locator('.admin-dropdown-popover [role="option"]').first().click();
    await page.getByLabel("用户消息").fill(question);
    await page.getByRole("button", { name: "发起运行" }).click();
    for (const [i, [, message]] of stages.entries()) {
      stage = i;
      await expect(
        page.getByLabel("执行轨迹").getByText(message, { exact: true }).first(),
      ).toBeVisible();
    }
    await test.info().attach("执行结果", {
      body: await page.getByLabel("执行轨迹").screenshot(),
      contentType: "image/png",
    });
  });
}
