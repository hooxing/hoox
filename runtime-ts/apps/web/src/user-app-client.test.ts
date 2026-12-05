import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { RuntimeApi } from "./api.js";
import {
  CONSERVATIVE_USER_APP_FEATURES,
  DEFAULT_USER_APP_FEATURES,
  initialUserAppFeatures,
} from "./user-app-client.js";

const agent = {
  id: "agent_legal",
  displayName: "法务合规顾问",
  description: "",
  suggestedQuestions: ["核查违约上限"],
};
const response = (data: unknown) => Response.json({ version: "v1", requestId: "req_1", data });

describe("自带用户端公开配置", () => {
  it("读取现行嵌套响应，只有明确的 NOT_FOUND 才表示停用", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({ enabled: true, agent }))
      .mockResolvedValueOnce(Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 }))
      .mockResolvedValueOnce(
        Response.json({ message: "Route GET:/v1/public/user-app not found" }, { status: 404 }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: { code: "DEPENDENCY_UNAVAILABLE" } }, { status: 503 }),
      );
    const api = new RuntimeApi(fetcher, "/api");
    await expect(api.getPublicUserApp()).resolves.toEqual({ status: "enabled", agent });
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/v1/public/user-app");
    await expect(api.getPublicUserApp()).resolves.toEqual({ status: "disabled" });
    await expect(api.getPublicUserApp()).rejects.toMatchObject({ status: 404 });
    await expect(api.getPublicUserApp()).rejects.toMatchObject({
      status: 503,
      code: "DEPENDENCY_UNAVAILABLE",
    });
  });

  it.each([
    { enabled: false },
    { enabled: true },
    agent,
    { enabled: true, agent: { ...agent, id: undefined, agentDefinitionId: agent.id } },
  ])("拒绝不符合绑定响应契约的数据 %#", async (data) => {
    const api = new RuntimeApi(vi.fn(async () => response(data)));
    await expect(api.getPublicUserApp()).rejects.toMatchObject({ status: 502 });
  });

  it("区分未提供功能策略、关闭功能与异常数据", async () => {
    const features = {
      teams: false,
      personalization: true,
      cloudDrive: false,
      scheduledTasks: true,
      skillCenter: true,
    };
    const api = new RuntimeApi(
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(response(features))
        .mockResolvedValueOnce(Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 }))
        .mockResolvedValueOnce(response(null))
        .mockResolvedValueOnce(
          Response.json({ error: { code: "DEPENDENCY_UNAVAILABLE" } }, { status: 503 }),
        ),
    );
    await expect(api.getPublicUserAppFeatures()).resolves.toEqual({ status: "ready", features });
    await expect(api.getPublicUserAppFeatures()).resolves.toEqual({ status: "unavailable" });
    await expect(api.getPublicUserAppFeatures()).rejects.toMatchObject({ status: 502 });
    await expect(api.getPublicUserAppFeatures()).rejects.toMatchObject({ status: 503 });
  });

  it("功能开关未确认时团队默认关闭，其余开关保持开启", () => {
    expect(CONSERVATIVE_USER_APP_FEATURES).toEqual({
      teams: false,
      personalization: true,
      cloudDrive: true,
      scheduledTasks: true,
      skillCenter: true,
    });
    expect(Object.isFrozen(CONSERVATIVE_USER_APP_FEATURES)).toBe(true);
  });

  it("首次读取前：存在功能接口时团队关闭，无接口时沿用全开默认值", () => {
    expect(initialUserAppFeatures(true)).toEqual(CONSERVATIVE_USER_APP_FEATURES);
    expect(initialUserAppFeatures(true).teams).toBe(false);
    expect(initialUserAppFeatures(false)).toEqual(DEFAULT_USER_APP_FEATURES);
    expect(initialUserAppFeatures(false).teams).toBe(true);
  });

  it("工作台必须通过 initialUserAppFeatures 决定初始开关，防止直接写回全开默认值", () => {
    const main = readFileSync(join(import.meta.dirname, "main.tsx"), "utf8");
    expect(main).toMatch(
      /initialUserAppFeatures\(apiClient\.getPublicUserAppFeatures !== undefined\)/u,
    );
  });
});
