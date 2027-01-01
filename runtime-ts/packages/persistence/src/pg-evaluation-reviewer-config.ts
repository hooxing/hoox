import { evaluationFieldError } from "@hoox/admin-control";
import type { EvaluationReviewerModel } from "@hoox/protocol";
import type { PoolClient } from "./postgres.js";

export async function readEvaluationReviewerRubric(client: PoolClient, suiteId: string) {
  return (
    await client.query<{ reviewer_rubric: string }>(
      "SELECT reviewer_rubric FROM agent_evaluation_review_configs WHERE suite_id=$1",
      [suiteId],
    )
  ).rows[0]?.reviewer_rubric;
}

export async function approvedReviewerModel(
  client: PoolClient,
  reference: EvaluationReviewerModel,
  path = "/reviewer/model",
): Promise<EvaluationReviewerModel> {
  const result = await client.query<{
    configuration: unknown;
    configuration_digest: string;
    revision: string;
  }>(
    `SELECT revision.configuration,revision.configuration_digest,active.revision::text
       FROM admin_control_active_configs active
       JOIN admin_control_config_revisions revision
         ON revision.object_kind=active.object_kind AND revision.object_key=active.object_key
        AND revision.revision=active.revision
      WHERE active.object_kind='model_provider' AND active.object_key=$1
      FOR SHARE OF active`,
    [reference.providerKey],
  );
  const row = result.rows[0];
  if (!row)
    throw evaluationFieldError(
      `${path}/providerKey`,
      "REVIEWER_UNPUBLISHED",
      "评审模型供应商尚未发布",
    );
  if (Number(row.revision) !== reference.providerRevision)
    throw evaluationFieldError(
      `${path}/providerRevision`,
      "REVIEWER_STALE",
      "评审模型须引用供应商当前发布版本",
    );
  const { models, hasCredential } = reviewerConfiguration(row.configuration);
  if (!models.some((model) => model.id === reference.modelId && model.enabled === true))
    throw evaluationFieldError(
      `${path}/modelId`,
      "REVIEWER_DISABLED",
      "评审模型未在当前发布版本中启用",
    );
  if (!hasCredential)
    throw evaluationFieldError(
      `${path}/providerKey`,
      "REVIEWER_KEY_MISSING",
      "评审模型供应商未配置 API Key",
    );
  if (reference.providerDigest === undefined)
    throw evaluationFieldError(
      `${path}/providerDigest`,
      "REQUIRED",
      "请从可选评审模型复制完整引用",
    );
  if (reference.providerDigest !== row.configuration_digest)
    throw evaluationFieldError(
      `${path}/providerDigest`,
      "REVIEWER_STALE",
      "评审模型摘要已过期，请重新查询可选模型",
    );
  return { ...reference, providerDigest: row.configuration_digest };
}

export function reviewerConfiguration(configuration: unknown) {
  const config = asRecord(configuration);
  const credential = asRecord(config?.credential);
  return {
    models: Array.isArray(config?.models)
      ? (config.models as unknown[]).map(asRecord).filter((model) => model !== undefined)
      : [],
    hasCredential:
      credential?.version === 1 &&
      typeof credential.nonce === "string" &&
      typeof credential.ciphertext === "string" &&
      typeof credential.authTag === "string",
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
