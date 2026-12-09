/**
 * 手动真实 Key 多协议冒烟脚本（不纳入 CI，仅在显式提供环境变量时运行）。
 *
 * 用法示例（按需只填需要验证的协议，日志绝不打印 API Key）：
 *   SMOKE_OPENAI_API_KEY=... SMOKE_OPENAI_MODEL=gpt-4.1-mini \
 *   SMOKE_ANTHROPIC_API_KEY=... SMOKE_ANTHROPIC_MODEL=claude-haiku-4-5 \
 *   SMOKE_GEMINI_API_KEY=... SMOKE_GEMINI_MODEL=gemini-2.5-flash \
 *   SMOKE_OPENAI_COMPAT_API_KEY=... SMOKE_OPENAI_COMPAT_BASE_URL=https://api.deepseek.com SMOKE_OPENAI_COMPAT_MODEL=deepseek-chat \
 *   corepack pnpm test:model-protocols:real
 */
import process from "node:process";
import type { Tool } from "@earendil-works/pi-ai";
import type { ModelProviderProtocol } from "@hoox/protocol";
import { redactProbeMessage } from "@hoox/process-runtime";
import { Type } from "typebox";
import {
  createModelPiProvider,
  discoverProviderModels,
  probeModelProvider,
} from "./model-protocol.js";

interface SmokeTarget {
  readonly label: string;
  readonly providerKey: string;
  readonly protocol: ModelProviderProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
}

function readEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value && value.length > 0 ? value : undefined;
}

function collectTargets(): readonly SmokeTarget[] {
  const targets: SmokeTarget[] = [];
  const compatKey = readEnv("SMOKE_OPENAI_COMPAT_API_KEY");
  const compatUrl = readEnv("SMOKE_OPENAI_COMPAT_BASE_URL");
  const compatModel = readEnv("SMOKE_OPENAI_COMPAT_MODEL");
  if (compatKey && compatUrl && compatModel) {
    targets.push({
      label: "openai-completions",
      providerKey: readEnv("SMOKE_OPENAI_COMPAT_PROVIDER_KEY") ?? "custom-compat",
      protocol: "openai-completions",
      baseUrl: compatUrl,
      apiKey: compatKey,
      modelId: compatModel,
    });
  }
  const openaiKey = readEnv("SMOKE_OPENAI_API_KEY");
  if (openaiKey) {
    targets.push({
      label: "openai-responses",
      providerKey: "openai",
      protocol: "openai-responses",
      baseUrl: readEnv("SMOKE_OPENAI_BASE_URL") ?? "https://api.openai.com/v1",
      apiKey: openaiKey,
      modelId: readEnv("SMOKE_OPENAI_MODEL") ?? "gpt-4.1-mini",
    });
  }
  const anthropicKey = readEnv("SMOKE_ANTHROPIC_API_KEY");
  if (anthropicKey) {
    targets.push({
      label: "anthropic-messages",
      providerKey: "anthropic",
      protocol: "anthropic-messages",
      baseUrl: readEnv("SMOKE_ANTHROPIC_BASE_URL") ?? "https://api.anthropic.com",
      apiKey: anthropicKey,
      modelId: readEnv("SMOKE_ANTHROPIC_MODEL") ?? "claude-haiku-4-5",
    });
  }
  const geminiKey = readEnv("SMOKE_GEMINI_API_KEY");
  if (geminiKey) {
    targets.push({
      label: "google-generative-ai",
      providerKey: "google",
      protocol: "google-generative-ai",
      baseUrl:
        readEnv("SMOKE_GEMINI_BASE_URL") ?? "https://generativelanguage.googleapis.com/v1beta",
      apiKey: geminiKey,
      modelId: readEnv("SMOKE_GEMINI_MODEL") ?? "gemini-2.5-flash",
    });
  }
  return targets;
}

const echoTool: Tool = {
  name: "echo_tag",
  description: "原样返回给定标签，用于验证工具调用链路。",
  parameters: Type.Object({ tag: Type.String() }),
};

async function runTarget(target: SmokeTarget): Promise<void> {
  console.log(`\n[${target.label}] 开始验证 model=${target.modelId} baseUrl=${target.baseUrl}`);

  await probeModelProvider({
    providerKey: target.providerKey,
    protocol: target.protocol,
    baseUrl: target.baseUrl,
    apiKey: target.apiKey,
    defaultModelId: target.modelId,
    models: [{ id: target.modelId, enabled: true, maxTokens: 4_096 }],
    timeoutMs: 15_000,
  });
  console.log(`[${target.label}] probeModelProvider: OK`);

  const discovered = await discoverProviderModels({
    providerKey: target.providerKey,
    protocol: target.protocol,
    baseUrl: target.baseUrl,
    apiKey: target.apiKey,
    timeoutMs: 15_000,
  });
  console.log(`[${target.label}] discoverProviderModels: count=${discovered.length}`);

  const { modelRuntime, model } = await createModelPiProvider({
    providerKey: target.providerKey,
    displayName: target.label,
    protocol: target.protocol,
    baseUrl: target.baseUrl,
    apiKey: target.apiKey,
    defaultModelId: target.modelId,
    models: [
      {
        id: target.modelId,
        name: target.modelId,
        enabled: true,
        reasoning: false,
        input: ["text", "image"],
        contextWindow: 128_000,
        maxTokens: 4_096,
      },
    ],
  });

  const textResult = await modelRuntime.completeSimple(
    model,
    { messages: [{ role: "user", content: "Reply with exactly PONG.", timestamp: Date.now() }] },
    { maxTokens: 64, maxRetries: 0 },
  );
  if (textResult.stopReason === "error") {
    throw new Error(`流式文本失败: ${textResult.errorMessage ?? "unknown"}`);
  }
  const textPreview = textResult.content
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("")
    .trim();
  console.log(
    `[${target.label}] stream text: stopReason=${textResult.stopReason} text=${JSON.stringify(textPreview.slice(0, 60))}`,
  );

  const toolResult = await modelRuntime.completeSimple(
    model,
    {
      messages: [
        {
          role: "user",
          content: 'You must call the echo_tag tool once with tag="smoke-ok".',
          timestamp: Date.now(),
        },
      ],
      tools: [echoTool],
    },
    { maxTokens: 128, maxRetries: 0 },
  );
  const toolCall = toolResult.content.find((item) => item.type === "toolCall");
  console.log(
    `[${target.label}] tool call: stopReason=${toolResult.stopReason} callId=${toolCall?.type === "toolCall" ? toolCall.id : "none"}`,
  );
}

const targets = collectTargets();
if (targets.length === 0) {
  console.log(
    "未检测到任何 SMOKE_*_API_KEY 环境变量，跳过真实 Key 冒烟。请参考脚本顶部注释配置后重试。",
  );
  process.exit(0);
}

let failed = 0;
for (const target of targets) {
  try {
    await runTarget(target);
  } catch (error) {
    failed += 1;
    console.error(
      `[${target.label}] FAILED:`,
      error instanceof Error ? redactProbeMessage(error.message, target.apiKey, 320) : "unknown",
    );
  }
}
if (failed > 0) process.exit(1);
console.log("\n全部已配置协议真实 Key 冒烟通过。");
