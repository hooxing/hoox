import { describe, expect, it, vi } from "vitest";
import { AdminCreateHttpDraftSchema, type AdminHttpDraftSettings } from "@hoox/protocol";
import { Value } from "@sinclair/typebox/value";
import { acquireProbeSlot, ExternalToolAdminError } from "./external-tools.js";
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
      {
        prepareHttpTrial: async () => settings,
        claimHttpTrial,
        finishHttpTrial,
      } as unknown as HttpToolAdminRepository,
      { trial, check: vi.fn().mockResolvedValue({}) },
    );
    const input = { ...command, arguments: { id: "sample" } };
    expect(await service.trial(input)).toEqual({
      status: "unknown",
      failure: { code: "EXTERNAL_TOOL_RESULT_UNKNOWN" },
      durationMs: expect.any(Number),
    });
    expect(await service.trial(input)).toMatchObject({ replayed: true, status: "unknown" });
    expect(trial).toHaveBeenCalledOnce();
    expect(finishHttpTrial).toHaveBeenCalledWith(
      "admin",
      "trial_1",
      "unknown",
      expect.any(Number),
      { code: "EXTERNAL_TOOL_RESULT_UNKNOWN" },
    );
  });
  it("排队超时记录未发送，释放名额后也不发包", async () => {
    const host = new URL(settings.endpoint).host;
    const releaseFirst = await acquireProbeSlot(host);
    const releaseSecond = await acquireProbeSlot(host);
    const check = vi.fn();
    const trial = vi.fn();
    const claimHttpTrial = vi.fn(async (_input, notSent) => ({ replay: notSent }));
    const service = new HttpToolAdminService(
      {
        prepareHttpTrial: async () => ({ endpoint: settings.endpoint, timeoutMs: 10 }),
        claimHttpTrial,
      } as unknown as HttpToolAdminRepository,
      { check, trial },
    );
    const input = { ...command, arguments: { id: "sample" }, confirmWrite: true as const };
    try {
      await expect(service.trial(input)).resolves.toMatchObject({ status: "unavailable" });
      expect(claimHttpTrial).toHaveBeenCalledExactlyOnceWith(input, {
        status: "unavailable",
        failure: { code: "EXTERNAL_TOOL_TIMEOUT" },
        durationMs: expect.any(Number),
      });
    } finally {
      releaseFirst();
      releaseSecond();
    }
    expect(check).not.toHaveBeenCalled();
    expect(trial).not.toHaveBeenCalled();
  });
  it.each(["清除密钥", "替换密钥", "修改草稿", "取消管理员权限"])(
    "排队期间%s，出站前重新领取发送权",
    async (change) => {
      const host = new URL(settings.endpoint).host;
      const releaseFirst = await acquireProbeSlot(host);
      const releaseSecond = await acquireProbeSlot(host);
      const prepareHttpTrial = vi.fn(async () => settings);
      let changed = false;
      const code = change === "取消管理员权限" ? "NOT_AUTHORIZED" : "CONFLICT";
      const claimHttpTrial = vi.fn(async () => {
        if (changed) throw new ExternalToolAdminError(code, "已变更");
        throw new Error("提前领取");
      });
      const check = vi.fn().mockResolvedValue({});
      const trial = vi.fn();
      const service = new HttpToolAdminService(
        { prepareHttpTrial, claimHttpTrial } as unknown as HttpToolAdminRepository,
        { check, trial },
      );
      try {
        const pending = service.trial({
          ...command,
          arguments: { id: "sample" },
          confirmWrite: true,
        });
        await new Promise((resolve) => setImmediate(resolve));
        expect(prepareHttpTrial).toHaveBeenCalledOnce();
        expect(claimHttpTrial).not.toHaveBeenCalled();
        changed = true;
        releaseFirst();
        await expect(pending).rejects.toMatchObject({ code });
        expect(check.mock.invocationCallOrder[0]).toBeLessThan(
          claimHttpTrial.mock.invocationCallOrder[0] ?? 0,
        );
        expect(trial).not.toHaveBeenCalled();
      } finally {
        releaseFirst();
        releaseSecond();
      }
    },
  );
});
