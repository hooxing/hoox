import { describe, expect, it } from "vitest";
import {
  type AgentRevisionContent,
  decodeStoredAgentRevisionContent,
  validateAgentRevisionContent,
  validateAgentVersionNotes,
} from "./agent-definition.js";

const content: AgentRevisionContent = {
  displayName: "助手",
  description: "默认",
  suggestedQuestions: [],
  operatorInstructions: "用中文回答",
  model: { mode: "platform_default" },
  tools: {
    mode: "configured",
    builtinTools: ["read"],
    externalTools: [],
    clientTools: [],
    toolCallingMode: "native",
  },
  skillVersions: [],
  includeTenantSkills: true,
  sandboxIdleAction: "pause",
  memory: { mode: "configured", longTermEnabled: false },
};
const configuredTools = content.tools as Extract<
  AgentRevisionContent["tools"],
  { mode: "configured" }
>;
describe("AgentDefinition 领域约束", () => {
  it("草稿验证裁剪提示词，历史 Revision 读取保留原文", () => {
    const padded = {
      ...content,
      operatorInstructions: " \n按事实回答\n使用中文 ",
      harnessPrompt: "\n先核对事实\n再回答\n",
    };
    expect(validateAgentRevisionContent(padded, { trimPrompts: true })).toMatchObject({
      operatorInstructions: "按事实回答\n使用中文",
      harnessPrompt: "先核对事实\n再回答",
    });
    expect(decodeStoredAgentRevisionContent(padded)).toEqual(padded);
    expect(validateAgentRevisionContent(content, { trimPrompts: true })).not.toHaveProperty(
      "harnessPrompt",
    );
  });

  it("Harness 可省略或保存原文，按 UTF-8 字节而不是字符数校验", () => {
    expect(validateAgentRevisionContent(content)).not.toHaveProperty("harnessPrompt");
    const harnessPrompt = `${"字".repeat(5461)}\n`;
    expect(validateAgentRevisionContent({ ...content, harnessPrompt }).harnessPrompt).toBe(
      harnessPrompt,
    );
    expect(() =>
      validateAgentRevisionContent({ ...content, harnessPrompt: `${harnessPrompt}字` }),
    ).toThrow("harnessPrompt 长度无效");
  });
  it.each([
    "",
    " ",
    "使用 {{user}}",
    `使用 \${run}`,
    "</CAPABILITY_MANIFEST>",
    "隐藏\u200b字符",
    "\u0000",
  ])("拒绝非法 Harness 正文 %j", (harnessPrompt) =>
    expect(() => validateAgentRevisionContent({ ...content, harnessPrompt })).toThrow(
      "harnessPrompt",
    ),
  );
  it("只有持久化读取才忽略废弃的回复语言字段", () => {
    const stored = { ...content, replyLanguage: "zh-CN" };
    expect(decodeStoredAgentRevisionContent(stored)).toEqual(content);
    expect(() => validateAgentRevisionContent(stored)).toThrow("未声明字段");
  });
  it("版本说明可省略且最多 2000 字符", () => {
    expect(() => validateAgentVersionNotes(undefined)).not.toThrow();
    expect(() => validateAgentVersionNotes("说".repeat(2000))).not.toThrow();
    expect(() => validateAgentVersionNotes("说".repeat(2001))).toThrow("2000 字符");
  });
  it("允许默认 Agent 跟随平台工具设置，也保留显式工具配置", () => {
    expect(
      validateAgentRevisionContent({ ...content, tools: { mode: "platform_default" } }).tools,
    ).toEqual({ mode: "platform_default" });
    expect(validateAgentRevisionContent(content).tools).toMatchObject({
      mode: "configured",
      builtinTools: ["read"],
      toolCallingMode: "native",
    });
  });
  it("校验精确模型 Revision 引用与平台记忆模式", () => {
    expect(
      validateAgentRevisionContent({
        ...content,
        model: {
          mode: "pinned",
          providerKey: "provider_saved",
          providerRevision: 4,
          modelId: "model_saved",
        },
        memory: { mode: "platform_default" },
      }),
    ).toMatchObject({
      model: { providerKey: "provider_saved", providerRevision: 4, modelId: "model_saved" },
      memory: { mode: "platform_default" },
    });
    expect(() =>
      validateAgentRevisionContent({
        ...content,
        model: {
          mode: "pinned",
          providerKey: "provider_saved",
          providerRevision: 0,
          modelId: "model_saved",
        },
      }),
    ).toThrow("模型引用无效");
  });
  it("指出客户端工具 Schema 中不支持的标准关键字，不回显自定义关键字", () => {
    const check = (key: string) =>
      validateAgentRevisionContent({
        ...content,
        tools: {
          ...configuredTools,
          clientTools: [
            {
              name: "find_order",
              description: "查询订单",
              inputSchema: {
                type: "object",
                properties: { order: { type: "string", [key]: 2 } },
                additionalProperties: false,
              },
            },
          ],
        },
      });
    expect(() => check("minLength")).toThrow(
      "content.tools.clientTools[0].inputSchema 不支持 minLength。支持的关键字为 type、description、properties、required、additionalProperties、items、enum。",
    );
    expect(() => check("private-key-placeholder")).toThrow(
      /^content\.tools\.clientTools\[0\]\.inputSchema 包含不受支持的关键字。/u,
    );
    expect(() => check("private-key-placeholder")).not.toThrow("private-key-placeholder");
  });

  it("拒绝 PTC 客户端工具组合并校验客户端等待时限", () => {
    const clientTool = {
      name: "send_order",
      description: "创建订单",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      waitTimeoutMs: 30_000,
    };
    expect(
      validateAgentRevisionContent({
        ...content,
        tools: { ...configuredTools, clientTools: [clientTool] },
      }).tools,
    ).toMatchObject({
      clientTools: [{ ...clientTool, inputSchema: { ...clientTool.inputSchema, required: [] } }],
    });
    expect(() =>
      validateAgentRevisionContent({
        ...content,
        tools: {
          ...configuredTools,
          clientTools: [
            {
              ...clientTool,
              inputSchema: { type: "object", properties: {}, additionalProperties: true },
            },
          ],
        },
      }),
    ).toThrow("封闭对象");
    expect(() =>
      validateAgentRevisionContent({
        ...content,
        tools: { ...configuredTools, clientTools: [clientTool], toolCallingMode: "ptc" },
      }),
    ).toThrow("不支持 PTC 模式与客户端工具同时启用");
    expect(() =>
      validateAgentRevisionContent({
        ...content,
        tools: {
          ...configuredTools,
          clientTools: [{ ...clientTool, waitTimeoutMs: 999 }],
        },
      }),
    ).toThrow("等待时限");
  });
  it("拒绝请求级模板值并验证指令 UTF-8 字节上限", () => {
    expect(() =>
      validateAgentRevisionContent({ ...content, operatorInstructions: "你好 {{user.name}}" }),
    ).toThrow("不得包含模板变量");
    expect(() =>
      validateAgentRevisionContent({ ...content, credential: "secret" } as AgentRevisionContent),
    ).toThrow("未声明字段");
    expect(() =>
      validateAgentRevisionContent({ ...content, operatorInstructions: "é".repeat(16385) }),
    ).toThrow("长度无效");
  });
  it("启用沙箱浏览器时要求显式工具包含 exec_command 和 skill，并拒绝非布尔值", () => {
    expect(
      validateAgentRevisionContent({
        ...content,
        tools: { mode: "platform_default" },
        browserEnabled: true,
      }).browserEnabled,
    ).toBe(true);
    expect(
      validateAgentRevisionContent({
        ...content,
        tools: { ...configuredTools, builtinTools: ["exec_command", "skill", "read"] },
        browserEnabled: true,
      }).browserEnabled,
    ).toBe(true);
    expect(() =>
      validateAgentRevisionContent({
        ...content,
        tools: { ...configuredTools, builtinTools: ["exec_command"] },
        browserEnabled: true,
      }),
    ).toThrow("exec_command 和 skill");
    expect(() =>
      validateAgentRevisionContent({
        ...content,
        browserEnabled: "yes",
      } as unknown as AgentRevisionContent),
    ).toThrow("browserEnabled 必须是布尔值");
  });
});
