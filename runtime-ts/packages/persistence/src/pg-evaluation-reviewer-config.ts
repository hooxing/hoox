import type { EvaluationReviewerModel } from "@hoox/protocol";
import { PersistenceError } from "./errors.js";
import type { PoolClient } from "./postgres.js";

export async function approvedReviewerModel(
  client: PoolClient,
  reference: EvaluationReviewerModel,
  requireDigest: boolean,
): Promise<EvaluationReviewerModel> {
  const result = await client.query<{ configuration: unknown; configuration_digest: string }>(
    `SELECT revision.configuration,revision.configuration_digest
       FROM admin_control_active_configs active
       JOIN admin_control_config_revisions revision
         ON revision.object_kind=active.object_kind AND revision.object_key=active.object_key
        AND revision.revision=active.revision
      WHERE active.object_kind='model_provider' AND active.object_key=$1 AND active.revision=$2
      FOR SHARE OF active`,
    [reference.providerKey, reference.providerRevision],
  );
  const row = result.rows[0];
  const config = row?.configuration;
  const models =
    typeof config === "object" && config !== null
      ? (config as Record<string, unknown>).models
      : undefined;
  const matching = Array.isArray(models)
    ? models.some(
        (model) =>
          typeof model === "object" &&
          model !== null &&
          (model as Record<string, unknown>).id === reference.modelId &&
          (model as Record<string, unknown>).enabled === true,
      )
    : false;
  const credential =
    typeof config === "object" && config !== null
      ? (config as Record<string, unknown>).credential
      : undefined;
  const hasCredential =
    typeof credential === "object" &&
    credential !== null &&
    (credential as Record<string, unknown>).version === 1 &&
    typeof (credential as Record<string, unknown>).nonce === "string" &&
    typeof (credential as Record<string, unknown>).ciphertext === "string" &&
    typeof (credential as Record<string, unknown>).authTag === "string";
  if (
    !row ||
    !matching ||
    !hasCredential ||
    (requireDigest && reference.providerDigest !== row.configuration_digest)
  )
    throw new PersistenceError("CONSTRAINT_VIOLATION", "评审模型必须引用当前已发布的模型 Revision");
  return { ...reference, providerDigest: row.configuration_digest };
}
