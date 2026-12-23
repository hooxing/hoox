import { EvaluationUsageAppendError } from "@hoox/persistence/admin";
import type {
  EvaluationAttachmentProxyPort,
  EvaluationCommand,
  EvaluationCommandResult,
} from "@hoox/persistence/postgres";

export function evaluationAttachmentProxyClient(apiUrl: string): EvaluationAttachmentProxyPort {
  const endpoint = new URL("/internal/evaluation-attachment-command", apiUrl);
  async function invokeJson(
    token: string,
    commandId: string,
    action: "copy_from_source" | "delete_released_copy" | "cleanup_staging",
  ): Promise<{ readonly cleaned?: number }> {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ commandId, action }),
    });
    if (!response.ok) throw new Error(`评测受保护附件代理请求失败（${response.status}）`);
    return (await response.json()) as { readonly cleaned?: number };
  }
  return {
    async copyFromSource({ token, commandId }) {
      await invokeJson(token, commandId, "copy_from_source");
    },
    async readProtectedCopy({ token, commandId }) {
      const response = await fetch(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ commandId, action: "read_protected_copy" }),
      });
      if (!response.ok) throw new Error(`评测受保护附件读取失败（${response.status}）`);
      return new Uint8Array(await response.arrayBuffer());
    },
    async deleteReleasedCopy({ token, commandId }) {
      await invokeJson(token, commandId, "delete_released_copy");
    },
    async cleanupStaging({ token, commandId }) {
      const result = await invokeJson(token, commandId, "cleanup_staging");
      return typeof result.cleaned === "number" ? result.cleaned : 0;
    },
  };
}

export function evaluationCommandClient(apiUrl: string) {
  const endpoint = new URL("/internal/evaluation-command", apiUrl);
  return async ({ token, ...input }: EvaluationCommand): Promise<EvaluationCommandResult> => {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (response.status === 404) return "stale";
    if (!response.ok) throw new Error("评测命令响应未知");
    const payload: unknown = await response.json();
    const result =
      typeof payload === "object" && payload !== null && "status" in payload
        ? payload.status
        : undefined;
    if (
      typeof result !== "string" ||
      !["active", "succeeded", "failed", "cancelled", "not_started", "unavailable"].includes(result)
    )
      throw new Error("评测命令响应无效");
    return result as Exclude<EvaluationCommandResult, "stale">;
  };
}
export function startEvaluationLoop(
  driver: { tick(): Promise<boolean> },
  interval: number,
  concurrency = 1,
) {
  let stopped = false;
  const active = new Set<Promise<void>>();
  const run = async () => {
    try {
      for (let i = 0; i < 32 && !stopped; i++) if (!(await driver.tick())) break;
    } catch (error) {
      if (error instanceof EvaluationUsageAppendError) {
        const { batchId, caseId, generation, failures, settlementFailure } = error;
        console.error("评审用量写入未获确认，请按原尝试对账，不要重发评审", {
          batchId,
          caseId,
          generation,
          failures,
          ...(settlementFailure ? { settlementFailure } : {}),
        });
      } else console.error("评测调度未完成，将在租约到期后重试");
    }
  };
  const timer = setInterval(() => {
    if (stopped) return;
    while (active.size < concurrency) {
      const pending = run().finally(() => active.delete(pending));
      active.add(pending);
    }
  }, interval);
  timer.unref();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await Promise.all(active);
  };
}
