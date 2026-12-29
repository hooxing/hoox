import { CheckOutlined, CloseOutlined, MinusOutlined, QuestionOutlined } from "@ant-design/icons";
import type { EvaluationMatrix } from "@hoox/protocol";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Alert } from "antd";
import { useAdminCopy } from "./i18n/copy.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  evaluationRedesignKey,
  isAuthDenied,
  isBatchActive,
  outcomeLabels,
  useEvaluationSessionIdentity,
  usePurgeEvaluationSession,
} from "./evaluation-redesign-session.js";
import { EvaluationResultDrawer } from "./evaluation-result-drawer.js";

export type MatrixRow = EvaluationMatrix["rows"][number];
export type MatrixCell = MatrixRow["cells"][number];
export type Outcome = MatrixCell["outcome"];

/** 通过、未通过和其余（无法判定、取消、未跑完）三段。 */
export function ScoreBar({
  passed,
  failed,
  total,
}: {
  readonly passed: number;
  readonly failed: number;
  readonly total: number;
}) {
  const share = (value: number) => `${total > 0 ? (value / total) * 100 : 0}%`;
  return (
    <span className="ev-bar" aria-hidden="true">
      <i className="is-passed" style={{ width: share(passed) }} />
      <i className="is-failed" style={{ width: share(failed) }} />
    </span>
  );
}

export function Score({ passed, total }: { readonly passed: number; readonly total: number }) {
  return (
    <span className="ev-score">
      <strong>{passed}</strong>
      <small>/{total}</small>
    </span>
  );
}

const outcomeIcon: Partial<Record<Outcome, typeof CheckOutlined>> = {
  passed: CheckOutlined,
  failed: CloseOutlined,
  unknown: QuestionOutlined,
};

export function OutcomeTag({ outcome }: { readonly outcome: Outcome }) {
  const { t } = useAdminCopy();
  const Icon = outcomeIcon[outcome] ?? MinusOutlined;
  return (
    <span className={`ev-tag is-${outcome}`}>
      <Icon aria-hidden="true" /> {outcomeLabels(t)[outcome]}
    </span>
  );
}

/**
 * 一组批次的全部逐题结果。批次仍在执行时每 2 秒重读。
 * 同一套题最多 1000 题、每页 100 题。
 */
export function useBatchMatrix(
  api: EvaluationRedesignApiContract,
  session: string,
  suiteId: string,
  batchIds: readonly string[],
  baselineBatchId?: string,
) {
  return useQuery({
    queryKey: evaluationRedesignKey(session, "rows", suiteId, batchIds, baselineBatchId ?? ""),
    enabled: batchIds.length > 0,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const rows: MatrixRow[] = [];
      let columns: EvaluationMatrix["columns"] = [];
      let cursor: string | undefined;
      do {
        const page = await api.getMatrix(suiteId, {
          batchIds: batchIds.join(","),
          ...(baselineBatchId ? { baselineBatchId } : {}),
          ...(cursor ? { cursor } : {}),
          limit: 100,
        });
        columns = page.columns;
        rows.push(...page.rows);
        cursor = page.nextCursor;
      } while (cursor);
      return { columns, rows };
    },
    refetchInterval: (query) =>
      query.state.data?.columns.some((column) => isBatchActive(column.status)) ? 2_000 : false,
  });
}

/**
 * 评测页面共用的会话与失权处理：任一读取被拒绝就清掉本会话缓存，只留提示。
 */
export function useEvaluationView(api: EvaluationRedesignApiContract) {
  const identity = useEvaluationSessionIdentity(api);
  const purge = usePurgeEvaluationSession(identity.session);
  const [revoked, setRevoked] = useState(false);
  return {
    ...identity,
    revoked,
    revoke: () => {
      setRevoked(true);
      purge();
    },
  };
}

export function useRevokeOnDenied(revoke: () => void, ...errors: readonly unknown[]) {
  const denied = errors.some((error) => isAuthDenied(error));
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在首次发现被拒绝时处理。
  useEffect(() => {
    if (denied) revoke();
  }, [denied]);
}

export function RevokedNotice() {
  const { t } = useAdminCopy();
  return (
    <Alert
      type="error"
      showIcon
      title={t("sessionExpiredSignInRefresh2")}
      description={t("localCacheCleared")}
    />
  );
}

/** 单题抽屉：上一题、下一题沿用页面当前的排序。 */
export function CaseDrawer({
  api,
  session,
  sessionToken,
  suiteId,
  batchId,
  caseIds,
  caseId,
  column,
  agentName,
  hadContentAccess,
  onSelect,
  onClose,
  onAccessRevoked,
  onOpenRun,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly session: string;
  readonly sessionToken: string | undefined;
  readonly suiteId: string;
  readonly batchId: string;
  readonly caseIds: readonly string[];
  readonly caseId: string;
  readonly column: EvaluationMatrix["columns"][number] | undefined;
  readonly agentName: string | undefined;
  readonly hadContentAccess: boolean;
  readonly onSelect: (caseId: string) => void;
  readonly onClose: () => void;
  readonly onAccessRevoked: () => void;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
}) {
  const index = caseIds.indexOf(caseId);
  const step = (delta: number) => {
    const next = caseIds[index + delta];
    if (next) onSelect(next);
  };
  return (
    <EvaluationResultDrawer
      key={`${batchId}:${caseId}`}
      open
      api={api}
      session={session}
      sessionToken={sessionToken}
      suiteId={suiteId}
      batchId={batchId}
      caseId={caseId}
      column={column}
      agentName={agentName}
      hadContentAccess={hadContentAccess}
      canPrev={index > 0}
      canNext={index >= 0 && index < caseIds.length - 1}
      onPrev={() => step(-1)}
      onNext={() => step(1)}
      onClose={onClose}
      onAccessRevoked={onAccessRevoked}
      {...(onOpenRun ? { onOpenRun } : {})}
    />
  );
}
