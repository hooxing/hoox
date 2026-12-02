import { describe, expect, it, vi } from "vitest";
import { RuntimeApi } from "./api.js";
import { normalizePublicUserAppResponse } from "./user-app-client.js";

describe("公开用户端配置适配层", () => {
  it("归一化嵌套与平铺响应，缺失可选字段时优雅降级", () => {
    expect(
      normalizePublicUserAppResponse({
        enabled: true,
        agent: {
          id: "agent_legal",
          displayName: "法务合规顾问",
          description: "审阅采购与保密协议条款",
          welcomeMessage: "请发送合同文本",
          suggestedQuestions: ["核查违约责任上限"],
        },
      }),
    ).toEqual({
      status: "enabled",
      agent: {
        id: "agent_legal",
        displayName: "法务合规顾问",
        description: "审阅采购与保密协议条款",
        welcomeMessage: "请发送合同文本",
        suggestedQuestions: ["核查违约责任上限"],
      },
    });

    expect(
      normalizePublicUserAppResponse({
        id: "agent_support",
        displayName: "客户支持工程师",
      }),
    ).toEqual({
      status: "enabled",
      agent: {
        id: "agent_support",
        displayName: "客户支持工程师",
        description: "",
        suggestedQuestions: [],
      },
    });

    expect(normalizePublicUserAppResponse({ enabled: false })).toEqual({ status: "disabled" });
  });

  it("RuntimeApi.getPublicUserApp 区分用户端关闭 404 与旧后端未注册路由 404", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          version: "v1",
          requestId: "req_1",
          data: {
            enabled: true,
            agent: {
              id: "agent_legal",
              displayName: "法务合规顾问",
              description: "审阅合同条款",
              suggestedQuestions: ["核查违约上限"],
            },
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: "USER_APP_DISABLED", message: "closed" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Route GET:/v1/public/user-app not found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
      );
    const api = new RuntimeApi(fetcher, "/api");

    const enabled = await api.getPublicUserApp();
    expect(enabled).toEqual({
      status: "enabled",
      agent: {
        id: "agent_legal",
        displayName: "法务合规顾问",
        description: "审阅合同条款",
        suggestedQuestions: ["核查违约上限"],
      },
    });
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/public/user-app");

    await expect(api.getPublicUserApp()).resolves.toEqual({ status: "disabled" });
    await expect(api.getPublicUserApp()).resolves.toEqual({ status: "unavailable" });
  });
});
