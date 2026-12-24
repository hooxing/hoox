import type {
  RunScreeningBatch,
  RunScreeningCategory,
  RunScreeningGroup,
  RunScreeningGroupScope,
} from "@hoox/protocol";

export type ScreeningCandidate = {
  readonly tenantId: string;
  readonly run_id: string;
  readonly agent_definition_id: string | null;
  readonly created_at: Date;
  readonly suspicious: boolean;
  readonly sample_key: string;
};

/** 同一请求的不同写法归一，保证预览、确认与幂等重放比较一致。 */
export function normalizeGroupScope(scope: RunScreeningGroupScope): RunScreeningGroupScope {
  return {
    ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
    ...(scope.agentDefinitionIds?.length
      ? { agentDefinitionIds: [...scope.agentDefinitionIds].sort() }
      : {}),
    createdFrom: scope.createdFrom,
    createdTo: scope.createdTo,
    ...(scope.origin ? { origin: scope.origin } : {}),
    selection: scope.selection ?? "suspect",
    ...(scope.limit === undefined ? {} : { limit: scope.limit }),
  };
}

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const bySample = (left: ScreeningCandidate, right: ScreeningCandidate) =>
  compareText(left.sample_key, right.sample_key) || compareText(left.run_id, right.run_id);
const byRecent = (left: ScreeningCandidate, right: ScreeningCandidate) =>
  right.created_at.getTime() - left.created_at.getTime() ||
  compareText(right.run_id, left.run_id) ||
  compareText(left.tenantId, right.tenantId);

/** 跨空间按与单空间一致的抽样规则取总条数；各空间只需提供每种排序的前 limit 条。 */
export function selectAcrossSpaces(
  candidates: readonly ScreeningCandidate[],
  selection: NonNullable<RunScreeningGroupScope["selection"]>,
  limit: number,
): readonly ScreeningCandidate[] {
  if (selection === "random") return [...candidates].sort(bySample).slice(0, limit);
  if (selection !== "suspect") return [...candidates].sort(byRecent).slice(0, limit);
  const sampled = [...candidates].sort(bySample).slice(0, Math.max(1, Math.floor(limit / 10)));
  const reserved = new Set(sampled);
  const rest = candidates
    .filter((item) => !reserved.has(item))
    .sort(
      (left, right) => Number(right.suspicious) - Number(left.suspicious) || byRecent(left, right),
    );
  return [...sampled, ...rest].slice(0, limit);
}

/** 组视图只聚合各空间批次的计数。 */
export function screeningGroupView(
  groupId: string,
  scope: RunScreeningGroupScope,
  batches: readonly RunScreeningBatch[],
): RunScreeningGroup {
  const sum = (read: (batch: RunScreeningBatch) => number) =>
    batches.reduce((total, batch) => total + read(batch), 0);
  const categoryCounts: Partial<Record<RunScreeningCategory, number>> = {};
  for (const batch of batches)
    for (const [category, value] of Object.entries(batch.categoryCounts ?? {}))
      categoryCounts[category as RunScreeningCategory] =
        (categoryCounts[category as RunScreeningCategory] ?? 0) + (value ?? 0);
  const has = (status: RunScreeningBatch["status"]) =>
    batches.some((batch) => batch.status === status);
  const reusedFinishedAt = batches
    .flatMap((batch) => batch.reusedFinishedAt ?? [])
    .sort()
    .at(-1);
  return {
    id: groupId,
    createdAt: batches.map((batch) => batch.createdAt).sort()[0] as string,
    status: has("running")
      ? "running"
      : has("queued")
        ? "queued"
        : batches.every((batch) => batch.status === "cancelled")
          ? "cancelled"
          : "completed",
    scope,
    total: sum((batch) => batch.total),
    processed: sum((batch) => batch.processed),
    issues: sum((batch) => batch.issues),
    failed: sum((batch) => batch.failed),
    cancelled: sum((batch) => batch.cancelled),
    inputTokens: sum((batch) => batch.inputTokens),
    historicalResults: batches.every((batch) => batch.historicalResults !== false),
    ...(reusedFinishedAt
      ? { reusedRuns: sum((batch) => batch.reusedRuns ?? 0), reusedFinishedAt }
      : {}),
    categoryCounts,
    spaces: batches.map((batch) => ({
      tenantId: batch.tenantId,
      batchId: batch.id,
      total: batch.total,
    })),
  };
}
