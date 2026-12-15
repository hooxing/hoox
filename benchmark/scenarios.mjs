export const scenarioVersion = 1;
export const fixedCommand = "echo benchmark-sandbox-ok";
export const artifact = { name: "benchmark.txt", text: "benchmark-sandbox-ok\n" };
export const artifactPath = `/workspace/${artifact.name}`;
export const artifactCommand = `${fixedCommand} > ${artifact.name}`;
export const inputs = Object.freeze({
  chat: "请输出固定的基准测试正文。",
  fifo: "请输出固定的基准测试正文。",
  tool: "请调用 todo_write 更新基准测试任务。",
  sandbox: "请在沙箱运行固定的基准测试命令。",
});
