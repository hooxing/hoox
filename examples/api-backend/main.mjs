import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { HooxClient, HooxError } from "@hoox/sdk";

async function main() {
  const apiKey = process.env.HOOX_API_KEY;
  if (!apiKey || apiKey.includes("REPLACE")) throw new Error("请安全注入 HOOX_API_KEY");
  const client = new HooxClient({
    baseUrl: process.env.HOOX_API_ORIGIN ?? "http://127.0.0.1:3001",
    apiKey,
    // 示例固定身份；业务服务必须从自己的已认证登录态派生此 ID。
    endUser: "example:backend-demo",
  });
  const agents = await client.listAgents();
  const agent = agents.items.find(({ id }) => id === process.env.HOOX_AGENT_ID);
  if (!agent) throw new Error("请将 HOOX_AGENT_ID 设为已发布的 Agent ID");
  const thread = await client.createThread(
    { title: "销量汇总", agentDefinitionId: agent.id },
    { idempotencyKey: randomUUID() },
  );
  const filename = process.argv[2] ?? new URL("./sales.csv", import.meta.url);
  const { resourceId, versionId } = await client.uploadResource(
    {
      name: typeof filename === "string" ? basename(filename) : "sales.csv",
      mediaType: "text/csv",
      bytes: await readFile(filename),
    },
    { idempotencyKey: randomUUID() },
  );
  const run = await client.createRun(
    thread.id,
    {
      input: "读取附件 CSV，汇总销量，生成一份 summary.csv 并将其发布为交付物。",
      attachments: [{ resourceId, versionId }],
    },
    { idempotencyKey: randomUUID() },
  );
  for await (const frame of client.streamRunEvents(thread.id, run.id, {
    signal: AbortSignal.timeout(600_000),
  })) {
    if (frame.event !== "run-events") continue;
    for (const item of frame.data.page.items) {
      if (item.type === "message.delta" && typeof item.payload.delta === "string") {
        process.stdout.write(item.payload.delta);
      }
    }
  }
  const completed = await client.getRun(thread.id, run.id);
  console.log(`\nRun ${run.id}：${completed.status}`);
  if (completed.status !== "succeeded") throw new Error("Run 未成功完成");
  const { items } = await client.listArtifacts(thread.id, run.id);
  if (items.length === 0) throw new Error("没有已发布的交付物，请确认 Agent 启用了文件交付工具");
  const dir = await mkdtemp(join(tmpdir(), "hoox-deliverables-"));
  for (const [index, item] of items.entries()) {
    const delivery = await client.downloadArtifact(thread.id, run.id, item.id);
    if (!("url" in delivery)) throw new Error("交付地址不可用");
    // 下载 URL 是短时凭据；请求对象存储时不携带 Hoox API Key，也不输出该 URL。
    const response = await fetch(delivery.url, {
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok || !response.body) throw new Error("交付物下载失败");
    const target = join(
      dir,
      `${index + 1}-${item.name.replace(/[^A-Za-z0-9._-]/gu, "_").slice(0, 100)}`,
    );
    await pipeline(Readable.fromWeb(response.body), createWriteStream(target, { flags: "wx" }));
    console.log(`已保存：${target}`);
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof HooxError)
    console.error({ code: error.code, status: error.status, requestId: error.requestId });
  else console.error("示例未完成；请检查 API Key、Agent ID、文件及对象存储地址是否可用。");
  process.exitCode = 1;
}
