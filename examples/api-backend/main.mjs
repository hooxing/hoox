import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { HooxClient, HooxError } from "@hooxing/sdk";

function sanitizeFileName(name) {
  const cleaned = name
    .replace(/[\p{Cc}<>:"/\\|?*]+/gu, "_")
    .replace(/^\.+|\.+$/gu, "_")
    .trim();
  const truncated = Array.from(cleaned).slice(0, 100).join("").trim();
  return truncated && truncated !== "." && truncated !== ".." ? truncated : "artifact";
}

function redactErrorText(value) {
  let result = value;
  const apiKey = process.env.HOOX_API_KEY;
  if (apiKey) result = result.split(apiKey).join("[REDACTED]");
  result = result.replace(/hoox_sk_[^\s"']+/gu, "[REDACTED]");
  result = result.replace(/https?:\/\/[^\s"'<>]+/gu, "[REDACTED_URL]");
  return result;
}

// 中文环境用中文提示和任务，其他环境用英文；HOOX_LANG 可显式指定。
const chinese = /^zh(?![a-z])/iu.test(
  process.env.HOOX_LANG ||
    process.env.LC_ALL ||
    process.env.LC_MESSAGES ||
    process.env.LANG ||
    Intl.DateTimeFormat().resolvedOptions().locale,
);
const say = (zh, en) => (chinese ? zh : en);

async function main() {
  const apiKey = process.env.HOOX_API_KEY;
  if (!apiKey || apiKey.includes("REPLACE"))
    throw new Error(say("请安全注入 HOOX_API_KEY", "Provide HOOX_API_KEY from your secret store"));
  const client = new HooxClient({
    baseUrl: process.env.HOOX_API_ORIGIN ?? "http://127.0.0.1:3001",
    apiKey,
    // 示例固定身份；业务服务必须从自己的已认证登录态派生此 ID。
    endUser: "example:backend-demo",
  });
  const agents = await client.listAgents();
  const agent = agents.items.find(({ id }) => id === process.env.HOOX_AGENT_ID);
  if (!agent)
    throw new Error(
      say("请将 HOOX_AGENT_ID 设为已发布的 Agent ID", "Set HOOX_AGENT_ID to a published agent ID"),
    );
  const thread = await client.createThread(
    { title: say("销量汇总", "Sales summary"), agentDefinitionId: agent.id },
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
      input: say(
        "读取附件 CSV，汇总销量，生成一份 summary.csv 并将其发布为交付物。",
        "Read the attached CSV, total the units, write summary.csv and publish it as a deliverable.",
      ),
      attachments: [{ resourceId, versionId }],
    },
    { idempotencyKey: randomUUID() },
  );
  let assistantOutput = "";
  let needsParagraphBreak = false;
  for await (const frame of client.streamRunEvents(thread.id, run.id, {
    signal: AbortSignal.timeout(600_000),
  })) {
    if (frame.event !== "run-events") continue;
    for (const item of frame.data.page.items) {
      if (
        item.type === "message.delta" &&
        typeof item.payload.delta === "string" &&
        item.payload.delta.length > 0
      ) {
        if (needsParagraphBreak && assistantOutput.length > 0) {
          if (!assistantOutput.endsWith("\n\n") && !item.payload.delta.startsWith("\n\n")) {
            const separator =
              assistantOutput.endsWith("\n") || item.payload.delta.startsWith("\n") ? "\n" : "\n\n";
            process.stdout.write(separator);
            assistantOutput += separator;
          }
          needsParagraphBreak = false;
        }
        process.stdout.write(item.payload.delta);
        assistantOutput += item.payload.delta;
      } else if (item.type === "message.completed" && assistantOutput.length > 0) {
        needsParagraphBreak = true;
      }
    }
  }
  const completed = await client.getRun(thread.id, run.id);
  console.log(`\nRun ${run.id}${say("：", ": ")}${completed.status}`);
  if (completed.status !== "succeeded")
    throw new Error(say("Run 未成功完成", "The run didn't succeed"));
  const { items } = await client.listArtifacts(thread.id, run.id);
  if (items.length === 0)
    throw new Error(
      say(
        "没有已发布的交付物，请确认 Agent 启用了文件交付工具",
        "No deliverable was published; check that the agent has the file delivery tool enabled",
      ),
    );
  const dir = await mkdtemp(join(tmpdir(), "hoox-deliverables-"));
  for (const [index, item] of items.entries()) {
    const delivery = await client.downloadArtifact(thread.id, run.id, item.id);
    if (!("url" in delivery))
      throw new Error(say("交付地址不可用", "No download URL is available"));
    // 下载 URL 是短时凭据；请求对象存储时不携带 Hoox API Key，也不输出该 URL。
    const response = await fetch(delivery.url, {
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok || !response.body)
      throw new Error(
        say(
          `交付物下载失败（HTTP ${response.status}）`,
          `Download failed (HTTP ${response.status})`,
        ),
      );
    const target = join(dir, `${index + 1}-${sanitizeFileName(item.name)}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(target, { flags: "wx" }));
    console.log(say(`已保存：${target}`, `Saved: ${target}`));
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof HooxError) {
    console.error({
      code: error.code,
      status: error.status,
      message: redactErrorText(error.message),
      retryable: error.retryable,
      requestId: error.requestId,
    });
  } else if (error instanceof Error && error.message.trim().length > 0) {
    console.error(redactErrorText(error.message));
  } else {
    console.error(
      say(
        "示例未完成；请检查 API Key、Agent ID、文件及对象存储地址是否可用。",
        "The example didn't finish. Check the API key, agent ID, file and object storage address.",
      ),
    );
  }
  process.exitCode = 1;
}
