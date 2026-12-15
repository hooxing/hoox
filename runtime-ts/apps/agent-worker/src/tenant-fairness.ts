import type { PgClaimedWorkerTenantAssignment } from "@hoox/persistence/run-execution";

export const DEFAULT_PER_TENANT_CLAIM_LIMIT = 4;
const MAX_TRACKED_TENANTS = 4_096;

/**
 * 进程内租户公平调度器：负责恢复优先排序、租户轮转（最少最近服务优先）以及
 * 两阶段槽位预算（首轮公平上限 + 二轮空闲额度借用）。所有持久权限、单用户并发
 * 额度与 Thread FIFO 仍在 PostgreSQL Tenant RLS 事务内裁决。
 */
export class TenantFairnessScheduler {
  private serveSequence = 0;
  private readonly lastServedSeq = new Map<string, number>();
  private readonly recoveryPriorityTenants = new Set<string>();

  /** 恢复优先租户排在最前，同级内按最近服务顺序轮转（从未服务过优先）。 */
  orderAssignments(
    assignments: readonly PgClaimedWorkerTenantAssignment[],
  ): readonly PgClaimedWorkerTenantAssignment[] {
    if (assignments.length <= 1) return assignments;
    return assignments
      .map((assignment, originalIndex) => ({
        assignment,
        originalIndex,
        recoveryTier:
          assignment.recovered === true || this.recoveryPriorityTenants.has(assignment.tenantId)
            ? 0
            : 1,
        lastSeq: this.lastServedSeq.get(assignment.tenantId) ?? 0,
      }))
      .sort(
        (left, right) =>
          left.recoveryTier - right.recoveryTier ||
          left.lastSeq - right.lastSeq ||
          left.originalIndex - right.originalIndex,
      )
      .map((entry) => entry.assignment);
  }

  /**
   * 首轮领取预算：多租户并发到达时按公平份额并封顶于 perTenantClaimLimit，保证低流量
   * 租户在首轮即获得槽位；仅单租户活跃时直接给予单次批量上限，避免无谓的二次查询。
   */
  computePass1Budgets(input: {
    readonly tenantCount: number;
    readonly availableRunSlots: number;
    readonly perTenantClaimLimit: number;
    readonly dispatchClaimBatchSize: number;
  }): readonly number[] {
    const { tenantCount, availableRunSlots, perTenantClaimLimit, dispatchClaimBatchSize } = input;
    if (tenantCount <= 0) return [];
    if (availableRunSlots <= 0) return Array<number>(tenantCount).fill(0);
    const hardBatchCap = Math.min(dispatchClaimBatchSize, 100);
    if (tenantCount === 1) {
      return [Math.min(availableRunSlots, hardBatchCap)];
    }
    const pass1Cap = Math.min(perTenantClaimLimit, hardBatchCap);
    const base = Math.floor(availableRunSlots / tenantCount);
    const extra = availableRunSlots % tenantCount;
    return Array.from({ length: tenantCount }, (_, index) =>
      Math.min(base + (index < extra ? 1 : 0), pass1Cap),
    );
  }

  /**
   * 二轮空闲借用（work-conserving）：把首轮未用完的空闲槽位按注水法均分给已打满首轮
   * 上限的饥饿租户，同时不超过各自单轮的 dispatchClaimBatchSize 上限。
   */
  computeBorrowBudgets(input: {
    readonly hungry: readonly { readonly alreadyClaimed: number }[];
    readonly remainingRunSlots: number;
    readonly dispatchClaimBatchSize: number;
  }): readonly number[] {
    const { hungry, remainingRunSlots, dispatchClaimBatchSize } = input;
    if (hungry.length === 0) return [];
    const budgets = Array<number>(hungry.length).fill(0);
    if (remainingRunSlots <= 0) return budgets;
    const hardBatchCap = Math.min(dispatchClaimBatchSize, 100);
    const capacities = hungry.map((entry) => Math.max(0, hardBatchCap - entry.alreadyClaimed));
    let remaining = remainingRunSlots;
    let activeIndices = capacities
      .map((cap, index) => (cap > 0 ? index : -1))
      .filter((index) => index >= 0);

    while (remaining > 0 && activeIndices.length > 0) {
      const share = Math.max(1, Math.floor(remaining / activeIndices.length));
      const nextActive: number[] = [];
      for (const index of activeIndices) {
        if (remaining <= 0) break;
        const room = (capacities[index] ?? 0) - (budgets[index] ?? 0);
        if (room <= 0) continue;
        const grant = Math.min(room, share, remaining);
        budgets[index] = (budgets[index] ?? 0) + grant;
        remaining -= grant;
        if (grant < room) nextActive.push(index);
      }
      activeIndices = nextActive;
    }
    return budgets;
  }

  /** 仅在实际领到至少 1 条 Run 后推进轮转位次，避免空扫或 0 预算维护吞掉租户排位。 */
  markServed(tenantId: string): void {
    this.serveSequence += 1;
    this.lastServedSeq.delete(tenantId);
    this.lastServedSeq.set(tenantId, this.serveSequence);
    this.recoveryPriorityTenants.delete(tenantId);
    if (this.lastServedSeq.size > MAX_TRACKED_TENANTS) {
      const oldest = this.lastServedSeq.keys().next().value;
      if (oldest !== undefined) this.lastServedSeq.delete(oldest);
    }
  }

  /** Run 中断需要恢复时标记所属租户，下一轮重领时优先于普通新请求获得槽位。 */
  markRecoveryPriority(tenantId: string): void {
    this.recoveryPriorityTenants.delete(tenantId);
    this.recoveryPriorityTenants.add(tenantId);
    if (this.recoveryPriorityTenants.size > MAX_TRACKED_TENANTS) {
      const oldest = this.recoveryPriorityTenants.values().next().value;
      if (oldest !== undefined) this.recoveryPriorityTenants.delete(oldest);
    }
  }
}
