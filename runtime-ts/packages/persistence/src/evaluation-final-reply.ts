// 评测“最终回复”的唯一取文本规则：每个 message.completed 结束一段文本；
// 最后一段若以 toolUse 结束则说明没有最终回复。结果详情与评分取证共用本函数。
export interface EvaluationReplyEvent {
  readonly type: string;
  // 门控未通过时投影 payload 为 NULL；此处按“无内容”处理，不抛错。
  readonly payload: Readonly<Record<string, unknown>> | null;
}

export function evaluationFinalReply(events: Iterable<EvaluationReplyEvent>): {
  finalText: string | undefined;
  toolNames: string[];
} {
  const toolNames: string[] = [];
  let text = "";
  let finalText: string | undefined;
  for (const event of events) {
    const payload = event.payload ?? {};
    if (event.type === "tool.started" && typeof payload.name === "string")
      toolNames.push(payload.name);
    if (event.type === "message.delta" && typeof payload.delta === "string") text += payload.delta;
    if (event.type === "message.completed") {
      finalText = payload.stopReason === "toolUse" ? undefined : text;
      text = "";
    }
  }
  return { finalText, toolNames };
}

// 结果详情选择的 Attempt 与评分取证一致的唯一规则：
// - 有结果且记录了评分 Attempt：只能取该 ID（找不到则不展示任何 Attempt 的正文）；
// - 有结果但未记录（迁移前的历史结果）：回退到最新 Attempt，与当时的取证选择一致；
// - 无结果：展示最新 Attempt。
export function evidenceAttemptFor<T extends { readonly attempt_id: string }>(
  attempts: readonly T[],
  result: { readonly evidence_attempt_id: string | null } | undefined,
): T | undefined {
  if (!result || result.evidence_attempt_id === null) return attempts[0];
  return attempts.find((item) => item.attempt_id === result.evidence_attempt_id);
}
