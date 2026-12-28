import type { EvaluationEvidence } from "@hoox/admin-control";

// 评测“最终回复”的唯一取文本规则：每个 message.completed 结束一段文本；
// 只有正常结束的最后一段才可作为证据。结果详情与评分取证共用本函数。
export interface EvaluationReplyEvent {
  readonly type: string;
  // 门控未通过时投影 payload 为 NULL；此处按“无内容”处理，不抛错。
  readonly payload: Readonly<Record<string, unknown>> | null;
}

export function evaluationFinalReply(events: Iterable<EvaluationReplyEvent>): {
  finalText: string | undefined;
  toolCalls: EvaluationEvidence["toolCalls"];
} {
  const starts: { toolName: string; callId: string | undefined }[] = [];
  const errorsByCallId = new Map<string, boolean>();
  let text = "";
  let valid = true;
  let finalText: string | undefined;
  for (const event of events) {
    const payload = event.payload ?? {};
    const callId = typeof payload.callId === "string" ? payload.callId : undefined;
    if (event.type === "tool.started" && typeof payload.name === "string")
      starts.push({ toolName: payload.name, callId });
    if (
      event.type === "tool.completed" &&
      callId !== undefined &&
      typeof payload.isError === "boolean"
    )
      errorsByCallId.set(callId, payload.isError);
    if (event.type === "message.delta") {
      finalText = undefined;
      if (typeof payload.delta === "string") text += payload.delta;
      else valid = false;
    }
    if (event.type === "message.completed") {
      finalText =
        valid && payload.stopReason === "stop" && Buffer.byteLength(text, "utf8") <= 32 * 1024
          ? text
          : undefined;
      text = "";
      valid = true;
    }
  }
  const toolCalls = starts.map(({ toolName, callId }): EvaluationEvidence["toolCalls"][number] => {
    const isError = callId === undefined ? undefined : errorsByCallId.get(callId);
    return {
      toolName,
      status: isError === undefined ? "unknown" : isError ? "failed" : "succeeded",
    };
  });
  return { finalText, toolCalls };
}

// Attempt 序号在持久化时连续分配。留存缺口不能作为文字或工具不存在的证据。
export function completeEvaluationEventRange(
  count: number,
  first: number,
  last: number,
  next: number,
): boolean {
  return count > 0 && first === 0 && last === count - 1 && next === count;
}

// evidence_attempt_id 的三种取值含义（新结果只能写前两种之一）：
// - 非空：评分实际取证的 Attempt，详情与轨迹只能取该 ID；
// - UNJUDGED（空串）：本次评分未取得证据（取证失败、超时或未进入评分），绝不回退到其他 Attempt；
// - NULL：0045 迁移之前写入的历史结果，取证依据已无法确认，展示时须标注证据可能不一致。
export const UNJUDGED_EVIDENCE_ATTEMPT = "";

export type EvidenceBasis = "judged" | "historical" | "unjudged";

export function evidenceBasisOf(
  result: { readonly evidence_attempt_id: string | null } | undefined,
): EvidenceBasis | undefined {
  if (!result) return undefined;
  if (result.evidence_attempt_id === null) return "historical";
  return result.evidence_attempt_id === UNJUDGED_EVIDENCE_ATTEMPT ? "unjudged" : "judged";
}

// 结果详情与默认轨迹选择 Attempt 的唯一规则：
// - 无结果（进行中）：展示最新 Attempt；
// - 已评分且记录了 Attempt：只取该 ID，找不到则为 undefined；
// - 未取证：undefined，不展示任何 Attempt 的正文；
// - 历史结果（NULL）：回退到最新 Attempt，展示端须标注“证据可能不一致”。
export function evidenceAttemptFor<T extends { readonly attempt_id: string }>(
  attempts: readonly T[],
  result: { readonly evidence_attempt_id: string | null } | undefined,
): T | undefined {
  if (!result) return attempts[0];
  switch (evidenceBasisOf(result)) {
    case "historical":
      return attempts[0];
    case "unjudged":
      return undefined;
    default:
      return attempts.find((item) => item.attempt_id === result.evidence_attempt_id);
  }
}
