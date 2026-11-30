// 评测“最终回复”的唯一取文本规则：每个 message.completed 结束一段文本；
// 最后一段若以 toolUse 结束则说明没有最终回复。结果详情与评分取证共用本函数。
export interface EvaluationReplyEvent {
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export function evaluationFinalReply(events: Iterable<EvaluationReplyEvent>): {
  finalText: string | undefined;
  toolNames: string[];
} {
  const toolNames: string[] = [];
  let text = "";
  let finalText: string | undefined;
  for (const event of events) {
    const payload = event.payload;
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
