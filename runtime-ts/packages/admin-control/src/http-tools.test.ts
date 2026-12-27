import { describe, expect, it, vi } from "vitest";
import { AdminCreateHttpDraftSchema, type AdminHttpDraftSettings } from "@hoox/protocol";
import { Value } from "@sinclair/typebox/value";
import {
  httpDraftVersion,
  HttpToolAdminService,
  type HttpToolAdminRepository,
} from "./http-tools.js";
const settings: AdminHttpDraftSettings = {
  displayName: "查看记录详情",
  serverName: "records",
  endpoint: "https://records.example.invalid",
  timeoutMs: 10000,
  maxResponseBytes: 65536,
  sideEffect: "read_only",
  httpSpec: {
    format: 1,
    method: "GET",
    description: "按编号查询记录",
    pathTemplate: "/records/{id}",
    auth: { kind: "bearer" },
    parameters: [
      { location: "path", source: "model", name: "id", type: "string", required: true },
      { location: "query", source: "fixed", name: "lang", type: "string", value: "en-US" },
    ],
    resultPaths: [],
  },
};
const command = {
  actorUserId: "admin",
  idempotencyKey: "once-only",
  draftId: "record_lookup",
  expectedGeneration: 1,
};
describe("后台 HTTP 工具", () => {
  it("草稿协议只接受两种参数来源，鉴权内不能夹带密钥", () => {
    const check = (patch: object) =>
      Value.Check(AdminCreateHttpDraftSchema, {
        draftId: command.draftId,
        expectedGeneration: 0,
        settings: { ...settings, httpSpec: { ...settings.httpSpec, ...patch } },
      });
    expect(check({})).toBe(true);
    expect(check({ auth: { kind: "bearer", credential: "placeholder" } })).toBe(false);
    expect(
      check({ parameters: [{ name: "id", source: "other", type: "string", location: "path" }] }),
    ).toBe(false);
  });
  it("同修订使用相同的候选版本，固定值不进模型输入", () => {
    const version = httpDraftVersion(command.draftId, 1, settings);
    expect(version.toolVersionId).toBe(
      httpDraftVersion(command.draftId, 1, settings).toolVersionId,
    );
    expect(version.toolVersionId).not.toBe(
      httpDraftVersion(command.draftId, 2, settings).toolVersionId,
    );
    expect(Object.keys(version.inputSchema.properties as object)).toEqual(["id"]);
    expect(() =>
      httpDraftVersion(command.draftId, 1, { ...settings, sideEffect: "write" }),
    ).toThrow();
  });
  it("断线只记录受控状态，不重试或转发原始错误", async () => {
    const finishHttpTrial = vi.fn();
    const trial = vi.fn().mockRejectedValue(new Error("placeholder"));
    const claimHttpTrial = vi
      .fn()
      .mockResolvedValueOnce({
        trialId: "trial_1",
        tool: httpDraftVersion(command.draftId, 1, settings),
        credential: "placeholder",
      })
      .mockResolvedValueOnce({ replay: { status: "unknown", durationMs: 0, replayed: true } });
    const service = new HttpToolAdminService(
      { claimHttpTrial, finishHttpTrial } as unknown as HttpToolAdminRepository,
      { trial, check: vi.fn() },
    );
    const input = { ...command, arguments: { id: "sample" } };
    expect(await service.trial(input)).toEqual({
      status: "unknown",
      durationMs: expect.any(Number),
    });
    expect(await service.trial(input)).toMatchObject({ replayed: true, status: "unknown" });
    expect(trial).toHaveBeenCalledOnce();
    expect(finishHttpTrial).toHaveBeenCalledWith("admin", "trial_1", "unknown", expect.any(Number));
  });
});
