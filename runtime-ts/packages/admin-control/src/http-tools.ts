import {
  digestCanonical,
  httpToolModelSchema,
  normalizeExternalToolSchema,
  validateExternalToolVersion,
  type ExternalToolVersion,
} from "@hoox/domain";
import type {
  AdminCreateHttpDraft,
  AdminHttpDraftDto,
  AdminHttpDraftSettings,
  AdminHttpOverview,
  AdminHttpTrial,
  AdminHttpTrialResult,
  AdminExternalToolBatchDto,
} from "@hoox/protocol";
import type { ValidatedExternalTarget } from "@hoox/run-contracts";
import {
  acquireProbeSlot,
  ExternalToolAdminError,
  type ExternalToolCommandContext,
  validateCredential,
} from "./external-tools.js";

export type HttpDraftCommand = ExternalToolCommandContext & {
  draftId: string;
  expectedGeneration: number;
};
export type HttpTrialCommand = HttpDraftCommand & AdminHttpTrial;
export type UnsentHttpTrial = {
  status: "blocked" | "unavailable";
  durationMs: number;
  failure: { code: "EXTERNAL_TOOL_TIMEOUT" | "EXTERNAL_TOOL_UNAVAILABLE" };
};
export type HttpTrialClaim =
  | { replay: AdminHttpTrialResult }
  | { trialId: string; tool: ExternalToolVersion; credential?: string };
export interface HttpToolAdminRepository {
  httpOverview(actorUserId: string): Promise<AdminHttpOverview>;
  saveHttpDraft(
    input: ExternalToolCommandContext & AdminCreateHttpDraft,
    create: boolean,
  ): Promise<AdminHttpDraftDto>;
  setHttpCredential(
    input: HttpDraftCommand & { credential: string | null },
  ): Promise<AdminHttpDraftDto>;
  prepareHttpTrial(
    input: HttpTrialCommand,
  ): Promise<{ replay: AdminHttpTrialResult } | Pick<AdminHttpDraftDto, "endpoint" | "timeoutMs">>;
  claimHttpTrial(input: HttpTrialCommand, notSent?: UnsentHttpTrial): Promise<HttpTrialClaim>;
  finishHttpTrial(
    actorUserId: string,
    trialId: string,
    status: AdminHttpTrialResult["status"],
    durationMs: number,
    failure?: AdminHttpTrialResult["failure"],
  ): Promise<void>;
  prepareHttpPublish(
    input: HttpDraftCommand,
  ): Promise<AdminHttpDraftDto | AdminExternalToolBatchDto>;
  publishHttpBatch(input: HttpDraftCommand): Promise<AdminExternalToolBatchDto>;
}
export interface HttpToolNetwork {
  check(endpoint: string, timeoutMs: number): Promise<ValidatedExternalTarget>;
  trial(input: {
    target: ValidatedExternalTarget;
    deadlineAt: number;
    tool: ExternalToolVersion;
    credential?: string;
    trialId: string;
    arguments: AdminHttpTrial["arguments"];
  }): Promise<Omit<AdminHttpTrialResult, "durationMs" | "replayed">>;
}

export function httpCandidateId(draftId: string, generation: number) {
  return `etv_${digestCanonical({ draftId, generation })}`;
}

/** 保存、试用、发布使用同一版本构造，固定参数只参与请求绑定。 */
export function httpDraftVersion(
  draftId: string,
  generation: number,
  settings: AdminHttpDraftSettings,
) {
  const spec = settings.httpSpec;
  const toolVersionId = httpCandidateId(draftId, generation);
  try {
    const schema = normalizeExternalToolSchema(httpToolModelSchema(settings.endpoint, spec));
    return validateExternalToolVersion({
      toolVersionId,
      source: "http",
      endpoint: settings.endpoint,
      httpSpec: spec,
      httpMethod: spec.method,
      description: spec.description,
      modelToolName: `http__${settings.serverName}`,
      remoteToolName: null,
      inputSchema: schema.schema,
      inputSchemaDigest: schema.digest,
      timeoutMs: settings.timeoutMs,
      maxResponseBytes: settings.maxResponseBytes,
      sideEffect: settings.sideEffect,
      idempotent: settings.sideEffect === "read_only",
      credentialRef: spec.auth.kind === "none" ? null : toolVersionId,
      resultPolicy: "content",
    });
  } catch {
    throw new ExternalToolAdminError("INVALID", "请检查 HTTP 工具的地址、参数和鉴权设置");
  }
}

export class HttpToolAdminService {
  constructor(
    private readonly repository: HttpToolAdminRepository,
    private readonly network: HttpToolNetwork,
  ) {}
  overview(actorUserId: string) {
    return this.repository.httpOverview(actorUserId);
  }
  save(input: ExternalToolCommandContext & AdminCreateHttpDraft, create: boolean) {
    const settings = { ...input.settings, displayName: input.settings.displayName.trim() };
    if (
      !settings.displayName ||
      Buffer.byteLength(settings.displayName) > 200 ||
      (create && input.expectedGeneration !== 0)
    )
      throw new ExternalToolAdminError("INVALID", "请检查草稿名称和修订号");
    httpDraftVersion(input.draftId, input.expectedGeneration, settings);
    return this.repository.saveHttpDraft({ ...input, settings }, create);
  }
  credential(input: HttpDraftCommand & { credential: string | null }) {
    if (input.credential !== null) validateCredential(input.credential);
    return this.repository.setHttpCredential(input);
  }
  async trial(input: HttpTrialCommand): Promise<AdminHttpTrialResult> {
    const prepared = await this.repository.prepareHttpTrial(input);
    if ("replay" in prepared) return prepared.replay;
    const start = Date.now();
    const deadlineAt = start + prepared.timeoutMs;
    const timeout = AbortSignal.timeout(prepared.timeoutMs);
    let release: (() => void) | undefined;
    let target: ValidatedExternalTarget | undefined;
    try {
      try {
        release = await acquireProbeSlot(new URL(prepared.endpoint).host.toLowerCase(), timeout);
        const remaining = deadlineAt - Date.now();
        if (remaining > 0) target = await this.network.check(prepared.endpoint, remaining);
      } catch {
        target = undefined;
      }
      const expired = timeout.aborted || Date.now() >= deadlineAt;
      const claim = await this.repository.claimHttpTrial(
        input,
        target && !expired
          ? undefined
          : {
              status: expired ? "unavailable" : "blocked",
              failure: { code: expired ? "EXTERNAL_TOOL_TIMEOUT" : "EXTERNAL_TOOL_UNAVAILABLE" },
              durationMs: Math.max(0, Date.now() - start),
            },
      );
      if ("replay" in claim) return claim.replay;
      let result: Omit<AdminHttpTrialResult, "durationMs">;
      try {
        result =
          target && !timeout.aborted && Date.now() < deadlineAt
            ? await this.network.trial({ ...claim, target, deadlineAt, arguments: input.arguments })
            : { status: "unavailable", failure: { code: "EXTERNAL_TOOL_TIMEOUT" } };
      } catch {
        result = { status: "unknown", failure: { code: "EXTERNAL_TOOL_RESULT_UNKNOWN" } };
      }
      const durationMs = Math.max(0, Date.now() - start);
      await this.repository.finishHttpTrial(
        input.actorUserId,
        claim.trialId,
        result.status,
        durationMs,
        result.failure,
      );
      return { ...result, durationMs };
    } finally {
      release?.();
    }
  }
  async publish(input: HttpDraftCommand) {
    const draft = await this.repository.prepareHttpPublish(input);
    if ("batchId" in draft) return draft;
    try {
      await this.network.check(draft.endpoint, draft.timeoutMs);
    } catch {
      throw new ExternalToolAdminError(
        "PUBLISH_REJECTED",
        "无法解析目标地址或出站策略不允许访问，请检查地址和出站设置",
        { path: "/settings/endpoint", code: "PUBLISH_REJECTED" },
      );
    }
    return this.repository.publishHttpBatch(input);
  }
}
