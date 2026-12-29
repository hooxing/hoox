/** Agent「运行记录」页签里当前看什么；全部来自网址，返回和刷新都停在原处。 */
export interface RunsView {
  /** 打开的那一次运行。 */
  readonly trace?: { readonly tenantId: string; readonly runId: string } | undefined;
  /** 「筛查」小页签。 */
  readonly screening: boolean;
  /** 打开的筛查批次或跨空间批次组。 */
  readonly batch?:
    | { readonly tenantId: string; readonly batchId: string; readonly groupId?: never }
    | { readonly groupId: string; readonly tenantId?: never; readonly batchId?: never }
    | undefined;
}

export function readRunsView(search: URLSearchParams): RunsView {
  const runId = search.get("trace");
  const traceSpace = search.get("traceSpace");
  const groupId = search.get("group");
  const batchId = search.get("batch");
  const batchSpace = search.get("batchSpace");
  return {
    ...(runId && traceSpace ? { trace: { tenantId: traceSpace, runId } } : {}),
    screening: search.get("screen") === "1",
    ...(groupId
      ? { batch: { groupId } }
      : batchId && batchSpace
        ? { batch: { tenantId: batchSpace, batchId } }
        : {}),
  };
}

/** 改写网址里的页签内位置，列表筛选等其余参数原样保留。 */
export function writeRunsView(current: URLSearchParams, view: RunsView): URLSearchParams {
  const search = new URLSearchParams(current);
  for (const key of ["trace", "traceSpace", "screen", "batch", "batchSpace", "group"])
    search.delete(key);
  search.set("tab", "runs");
  if (view.screening) search.set("screen", "1");
  if (view.batch?.groupId !== undefined) search.set("group", view.batch.groupId);
  else if (view.batch) {
    search.set("batch", view.batch.batchId);
    search.set("batchSpace", view.batch.tenantId);
  }
  if (view.trace) {
    search.set("trace", view.trace.runId);
    search.set("traceSpace", view.trace.tenantId);
  }
  return search;
}

export const agentPath = (definitionId: string) =>
  `/agent-definitions/${encodeURIComponent(definitionId)}`;

export function agentRunPath(
  definitionId: string,
  tenantId: string,
  runId: string,
  current: URLSearchParams = new URLSearchParams(),
): string {
  const search = writeRunsView(current, { screening: false, trace: { tenantId, runId } });
  return `${agentPath(definitionId)}?${search}`;
}

/** 打开运行时带上来处的返回按钮文字；返回按浏览器历史回到那一页。 */
export interface RunBackState {
  readonly runBack?: string | undefined;
}

export const runBackLabel = (state: unknown): string | undefined =>
  (state as RunBackState | null)?.runBack;
