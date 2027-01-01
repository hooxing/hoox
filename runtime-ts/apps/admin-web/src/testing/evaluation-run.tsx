import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import type { EvaluationRedesignApiContract } from "../evaluation-redesign-api.js";
import { EvaluationRunPage } from "../evaluation-run-page.js";

/** 「一次评测」页连同它的单题抽屉；题目选择在应用里由网址保存。 */
export function EvaluationRunHarness({
  api,
  batchId = "batch_current",
  suiteId = "suite_refund",
  definitionId = "agent_refund",
  onOpenRun,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly batchId?: string;
  readonly suiteId?: string;
  readonly definitionId?: string;
  readonly onOpenRun?: (tenantId: string, runId: string) => void;
}) {
  const [caseId, setCaseId] = useState<string>();
  return (
    <MemoryRouter>
      <EvaluationRunPage
        api={api}
        definitionId={definitionId}
        agentName="退款助手"
        onlineRevisionId="rev_published"
        revisions={[]}
        suiteId={suiteId}
        batchId={batchId}
        caseId={caseId}
        onCase={setCaseId}
        onOpenBatch={() => {}}
        onOpenSuite={() => {}}
        onRelaunch={() => {}}
        onCompare={() => {}}
        onOpenRun={onOpenRun}
      />
    </MemoryRouter>
  );
}

/** 点开结果表里第一道题。 */
export function firstCaseButton(root: ParentNode): HTMLButtonElement {
  const found = root.querySelector<HTMLButtonElement>(".ev-table tbody th button");
  if (!found) throw new Error("结果表里没有题目");
  return found;
}
