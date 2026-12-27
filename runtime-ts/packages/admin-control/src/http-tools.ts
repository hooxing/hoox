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
export type HttpTrialClaim =
  | { replay: AdminHttpTrialResult }
  | { trialId: string; tool: ExternalToolVersion; credential: string };
export interface HttpToolAdminRepository {
  httpOverview(actorUserId: string): Promise<AdminHttpOverview>;
  saveHttpDraft(
    input: ExternalToolCommandContext & AdminCreateHttpDraft,
    create: boolean,
  ): Promise<AdminHttpDraftDto>;
  setHttpCredential(
    input: HttpDraftCommand & { credential: string | null },
  ): Promise<AdminHttpDraftDto>;
  claimHttpTrial(input: HttpTrialCommand): Promise<HttpTrialClaim>;
  finishHttpTrial(
    actorUserId: string,
    trialId: string,
    status: AdminHttpTrialResult["status"],
    durationMs: number,
  ): Promise<void>;
  prepareHttpPublish(
    input: HttpDraftCommand,
  ): Promise<AdminHttpDraftDto | AdminExternalToolBatchDto>;
  publishHttpBatch(input: HttpDraftCommand): Promise<AdminExternalToolBatchDto>;
}
export interface HttpToolNetwork {
  check(endpoint: string, timeoutMs: number): Promise<void>;
  trial(input: {
    tool: ExternalToolVersion;
    credential: string;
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
      credentialRef: toolVersionId,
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
    const claim = await this.repository.claimHttpTrial(input);
    if ("replay" in claim) return claim.replay;
    const release = await acquireProbeSlot(new URL(claim.tool.endpoint).host.toLowerCase());
    const start = Date.now();
    let result: Omit<AdminHttpTrialResult, "durationMs">;
    try {
      result = await this.network.trial({ ...claim, arguments: input.arguments });
    } catch {
      result = { status: "unknown" };
    } finally {
      release();
    }
    const durationMs = Math.max(0, Date.now() - start);
    await this.repository.finishHttpTrial(
      input.actorUserId,
      claim.trialId,
      result.status,
      durationMs,
    );
    return { ...result, durationMs };
  }
  async publish(input: HttpDraftCommand) {
    const draft = await this.repository.prepareHttpPublish(input);
    if ("batchId" in draft) return draft;
    try {
      await this.network.check(draft.endpoint, draft.timeoutMs);
    } catch {
      throw new ExternalToolAdminError(
        "PUBLISH_REJECTED",
        "无法访问目标地址，请检查地址和出站设置",
      );
    }
    return this.repository.publishHttpBatch(input);
  }
}
