export const scenarioVersion = 1;
export const fixedCommand = "echo benchmark-sandbox-ok";
export const artifact = { name: "benchmark.txt", text: "benchmark-sandbox-ok\n" };
export const artifactPath = `/workspace/${artifact.name}`;
export const artifactCommand = `${fixedCommand} > ${artifact.name}`;
export const longTurns = 12;
export const longTurnDelayMs = 25_000;
export const longContextPadding = "基准长上下文段落：记录固定规格、约束与验证摘要。".repeat(384);
export const inputs = Object.freeze({
  chat: "请输出固定的基准测试正文。",
  fifo: "请输出固定的基准测试正文。",
  tool: "请调用 todo_write 更新基准测试任务。",
  sandbox: "请在沙箱运行固定的基准测试命令。",
  "sandbox-artifact": "请在沙箱生成并交付固定的基准测试文件。",
  long: "请分多轮更新基准测试任务，然后输出固定正文。",
  "long-context": `请基于以下固定长上下文分多轮更新基准测试任务，然后输出固定正文。\n\n${longContextPadding}`,
});
export const loadScenarios = [...Object.keys(inputs), "mixed"];

export function mixedLane(index) {
  // 六槽共用同一终端用户，每对共用一个 Thread，触发用户限额及 FIFO。
  if (index < 6) return { actor: "hot", thread: Math.floor(index / 2), scenario: "chat" };
  return {
    actor: String(index),
    thread: index,
    scenario: index === 6 ? "long" : ["chat", "chat", "tool", "sandbox-artifact"][(index - 7) % 4],
  };
}
