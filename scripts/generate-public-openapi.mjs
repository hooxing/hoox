import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { IDEMPOTENCY_KEY_PATTERN_SOURCE } from "../runtime-ts/packages/process-runtime/src/http-headers.ts";
import {
  ArtifactDeliverySuccessEnvelopeSchema,
  ArtifactListSuccessEnvelopeSchema,
  AvailableAgentListSuccessEnvelopeSchema,
  CreateRunRequestSchema,
  CreateThreadRequestSchema,
  EndUserHeaderSchema,
  ErrorEnvelopeSchema,
  MAX_RESOURCE_UPLOAD_BYTES,
  PutRunFeedbackRequestSchema,
  ResourceDownloadPathSchema,
  ResourceDownloadSuccessEnvelopeSchema,
  RunArtifactPathSchema,
  RunEventListQuerySchema,
  RunEventPageSuccessEnvelopeSchema,
  RunEventStreamQuerySchema,
  RunFeedbackSuccessEnvelopeSchema,
  RunPathSchema,
  RunSuccessEnvelopeSchema,
  SubmitToolResultSchema,
  ThreadAttachmentPreviewPathSchema,
  ThreadListQuerySchema,
  ThreadPageSuccessEnvelopeSchema,
  ThreadPathSchema,
  ThreadRunListQuerySchema,
  ThreadRunPageSuccessEnvelopeSchema,
  ThreadSuccessEnvelopeSchema,
  ToolResultSuccessEnvelopeSchema,
  UploadedResourceSuccessEnvelopeSchema,
} from "../runtime-ts/packages/protocol/src/index.ts";

const target = new URL("../docs/reference/openapi/public-v1.json", import.meta.url);
const json = (schema) => ({ "application/json": { schema: cleanSchema(schema) } });
const operations = [
  ...["get", "put", "delete"].map((method) => ({
    method,
    path: "/v1/threads/{threadId}/runs/{runId}/feedback",
    id: `${method === "delete" ? "delete" : method}RunFeedback`,
    summary:
      method === "get"
        ? "读取当前终端用户的 Run 反馈"
        : method === "put"
          ? "幂等保存当前终端用户的 Run 反馈"
          : "撤销当前终端用户的 Run 反馈",
    scope: method === "get" ? "runs:read" : "runs:create",
    endUserRequired: true,
    params: RunPathSchema,
    ...(method === "put" ? { body: PutRunFeedbackRequestSchema } : {}),
    response: RunFeedbackSuccessEnvelopeSchema,
  })),
  {
    method: "post",
    path: "/v1/threads/{threadId}/runs/{runId}/tool-results",
    id: "submitToolResult",
    summary: "按调用 ID 幂等提交客户端工具结果",
    scope: "tool-results:submit",
    params: RunPathSchema,
    body: SubmitToolResultSchema,
    response: ToolResultSuccessEnvelopeSchema,
  },
  {
    method: "get",
    path: "/v1/agents",
    id: "listAgents",
    summary: "列出平台已发布的 Agent",
    scope: "threads:read",
    response: AvailableAgentListSuccessEnvelopeSchema,
  },
  {
    method: "post",
    path: "/v1/threads",
    id: "createThread",
    summary: "创建 Thread",
    scope: "threads:create",
    body: CreateThreadRequestSchema,
    response: ThreadSuccessEnvelopeSchema,
    idempotent: true,
  },
  {
    method: "get",
    path: "/v1/threads",
    id: "listThreads",
    summary: "分页列出 Thread",
    scope: "threads:read",
    query: ThreadListQuerySchema,
    response: ThreadPageSuccessEnvelopeSchema,
  },
  {
    method: "get",
    path: "/v1/threads/{threadId}",
    id: "getThread",
    summary: "查询 Thread",
    scope: "threads:read",
    params: ThreadPathSchema,
    response: ThreadSuccessEnvelopeSchema,
  },
  {
    method: "get",
    path: "/v1/threads/{threadId}/runs",
    id: "listThreadRuns",
    summary: "列出 Thread 的最近 Run",
    scope: "runs:read",
    params: ThreadPathSchema,
    query: ThreadRunListQuerySchema,
    response: ThreadRunPageSuccessEnvelopeSchema,
  },
  {
    method: "post",
    path: "/v1/threads/{threadId}/runs",
    id: "createRun",
    summary: "创建 Run，可引用当前身份已上传的文件",
    description:
      "input 为空或仅含空白时，必须提供至少一个附件。附件使用上传响应中的 resourceId 和 versionId。重试须保留原有输入和附件顺序。",
    scope: "runs:create",
    params: ThreadPathSchema,
    body: CreateRunRequestSchema,
    response: RunSuccessEnvelopeSchema,
    idempotent: true,
  },
  {
    method: "get",
    path: "/v1/threads/{threadId}/runs/{runId}",
    id: "getRun",
    summary: "查询 Run",
    scope: "runs:read",
    params: RunPathSchema,
    response: RunSuccessEnvelopeSchema,
  },
  {
    method: "delete",
    path: "/v1/threads/{threadId}/runs/{runId}",
    id: "cancelRun",
    summary: "取消 Run",
    scope: "runs:create",
    params: RunPathSchema,
    response: RunSuccessEnvelopeSchema,
  },
  {
    method: "get",
    path: "/v1/threads/{threadId}/runs/{runId}/events",
    id: "listRunEvents",
    summary: "分页读取 Run 事件",
    description:
      "返回最新 Attempt 的事件列表（items[].type 与核心 payload）：message.delta（{delta}，向终端用户展示的正文增量）、message.completed（{stopReason}，正文分段边界）、thinking.started/thinking.delta（{delta}）/thinking.completed（思维链，应忽略或折叠）、activity.preparing（{action}，模型开始组织一次工具调用，只含类别）、tool.started/tool.updated/tool.completed（{callId,name,isError?,presentation?,failure?:{code,message,httpStatus?}}）、requires_action（{threadId,runId,callId,toolName,arguments,deadline,question,checkpointId}，客户端工具指令）、run_waiting（{question,checkpointId}）、attempt_state_changed（{status,stage,code?}）、runtime.notice（{level,code,message,source}）、error（{code,message,action?}），以及辅助事件 agent.started/agent.settled/finalization.*/final_answer.committed/todo.updated/queue.updated/compaction.forbidden；未知 type 应忽略。",
    scope: "runs:read",
    params: RunPathSchema,
    query: RunEventListQuerySchema,
    response: RunEventPageSuccessEnvelopeSchema,
  },
  {
    method: "get",
    path: "/v1/threads/{threadId}/runs/{runId}/events/stream",
    id: "streamRunEvents",
    summary: "订阅 Run 事件",
    description:
      "SSE 流返回 event: run-events（{run,page:{attemptId,items,hasMore}}，id 为 {attemptId}-{sequence} 或 -start）与 event: end（{reason:'settled'|'renew'}）。items[].type 只将 message.delta（{delta}）展示给终端用户，thinking.delta（{delta}）忽略或折叠，在 message.completed（{stopReason}）处分段；其余公开事件含 tool.started/tool.updated/tool.completed（{callId,name,isError?,presentation?,failure?:{code,message,httpStatus?}}）、requires_action（{threadId,runId,callId,toolName,arguments,deadline,question,checkpointId}）、run_waiting（{question,checkpointId}）、attempt_state_changed（{status,stage,code?}）、runtime.notice（{level,code,message,source}）、error（{code,message,action?}）及辅助生命周期事件，未知 type 应忽略。",
    scope: "runs:read",
    params: RunPathSchema,
    query: RunEventStreamQuerySchema,
    sse: true,
  },
  {
    method: "post",
    path: "/v1/resources/uploads",
    id: "uploadResource",
    summary: "上传文件",
    description: `正文为原始文件字节，最大 ${MAX_RESOURCE_UPLOAD_BYTES / (1024 * 1024)} MiB。Content-Length 已超过上限时无需发送正文。`,
    scope: "runs:create",
    binaryBody: true,
    response: UploadedResourceSuccessEnvelopeSchema,
    idempotent: true,
  },
  {
    method: "get",
    path: "/v1/resources/{resourceId}/versions/{versionId}/download",
    id: "downloadResource",
    summary: "通过云盘下载文件",
    scope: "runs:read",
    params: ResourceDownloadPathSchema,
    response: ResourceDownloadSuccessEnvelopeSchema,
  },
  {
    method: "get",
    path: "/v1/threads/{threadId}/attachments/{resourceId}/versions/{versionId}/preview",
    id: "previewThreadAttachment",
    summary: "预览当前对话中已发送的附件图片",
    scope: "runs:read",
    params: ThreadAttachmentPreviewPathSchema,
    response: ResourceDownloadSuccessEnvelopeSchema,
  },
  {
    method: "get",
    path: "/v1/threads/{threadId}/attachments/{resourceId}/versions/{versionId}/download",
    id: "downloadThreadAttachment",
    summary: "下载当前对话中已发送的附件",
    scope: "runs:read",
    params: ThreadAttachmentPreviewPathSchema,
    response: ResourceDownloadSuccessEnvelopeSchema,
  },
  {
    method: "get",
    path: "/v1/threads/{threadId}/runs/{runId}/artifacts",
    id: "listArtifacts",
    summary: "列出已发布 Artifact",
    scope: "runs:read",
    params: RunPathSchema,
    response: ArtifactListSuccessEnvelopeSchema,
  },
  {
    method: "get",
    path: "/v1/threads/{threadId}/runs/{runId}/artifacts/{artifactId}/preview",
    id: "previewArtifact",
    summary: "预览 Artifact",
    description:
      "UTF-8 的 text/plain、text/markdown、text/csv、text/tab-separated-values 和 application/json（可带 charset=utf-8）在 1 MiB 内以 JSON 的 text 字段返回。历史 application/octet-stream 文本交付物也可按扩展名预览。图片和 PDF 仍返回限时 URL。",
    scope: "runs:read",
    params: RunArtifactPathSchema,
    response: ArtifactDeliverySuccessEnvelopeSchema,
  },
  {
    method: "get",
    path: "/v1/threads/{threadId}/runs/{runId}/artifacts/{artifactId}/download",
    id: "downloadArtifact",
    summary: "下载 Artifact",
    scope: "runs:read",
    params: RunArtifactPathSchema,
    response: ArtifactDeliverySuccessEnvelopeSchema,
  },
  {
    method: "get",
    path: "/v1/threads/{threadId}/runs/{runId}/artifacts/{artifactId}/content",
    id: "readArtifactContent",
    summary: "读取 Artifact 原始内容",
    scope: "runs:read",
    params: RunArtifactPathSchema,
    binaryResponse: true,
  },
];

const schemaComponents = {};

function cleanSchema(schema) {
  if (Array.isArray(schema)) return schema.map(cleanSchema);
  if (schema === null || typeof schema !== "object") return schema;
  if (typeof schema.$id === "string") {
    const name = schema.$id;
    if (schemaComponents[name] === undefined) {
      schemaComponents[name] = {};
      schemaComponents[name] = cleanSchema(
        Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "$id")),
      );
    }
    return { $ref: `#/components/schemas/${name}` };
  }
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key]) => key !== "$id" && key !== "$schema")
      .map(([key, value]) => [key, cleanSchema(value)]),
  );
}

function schemaParameters(schema, location) {
  if (schema === undefined) return [];
  return Object.entries(schema.properties ?? {}).map(([name, property]) => ({
    name,
    in: location,
    required: location === "path" || (schema.required ?? []).includes(name),
    description: property.description,
    schema: cleanSchema(property),
  }));
}

function operation(item) {
  const parameters = [
    {
      name: "Hoox-End-User",
      in: "header",
      required: item.endUserRequired === true,
      description: "终端用户标识；提供时需要 end-users:represent 作用域。",
      schema: cleanSchema(EndUserHeaderSchema),
    },
    ...schemaParameters(item.params, "path"),
    ...schemaParameters(item.query, "query"),
    ...(item.idempotent
      ? [
          {
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: {
              type: "string",
              minLength: 8,
              maxLength: 128,
              pattern: IDEMPOTENCY_KEY_PATTERN_SOURCE,
            },
          },
        ]
      : []),
    ...(item.id === "streamRunEvents"
      ? [
          {
            name: "Last-Event-ID",
            in: "header",
            required: false,
            description: "SSE 续连游标；格式为 attemptId-sequence。",
            schema: { type: "string" },
          },
        ]
      : []),
    ...(item.id === "uploadResource"
      ? [
          {
            name: "X-File-Name",
            in: "header",
            required: true,
            description: "URL 编码的文件名。",
            schema: { type: "string", maxLength: 1024 },
          },
          {
            name: "X-File-Media-Type",
            in: "header",
            required: false,
            schema: { type: "string", maxLength: 255 },
          },
        ]
      : []),
  ];
  const responses = {
    200: {
      description: "成功",
      content: item.sse
        ? { "text/event-stream": { schema: { type: "string" } } }
        : item.binaryResponse
          ? { "application/octet-stream": { schema: { type: "string", format: "binary" } } }
          : json(item.response),
    },
    400: {
      description: "请求参数无效；message 指明缺失或无效的请求头或字段。",
      content: json(ErrorEnvelopeSchema),
    },
    401: { description: "认证失败", content: json(ErrorEnvelopeSchema) },
    403: {
      description: `凭据无权执行此操作；作用域不足时，message 指明缺少的 ${item.scope} 或 end-users:represent。`,
      content: json(ErrorEnvelopeSchema),
    },
    404: { description: "资源不存在或不可见", content: json(ErrorEnvelopeSchema) },
    500: {
      description:
        item.method === "get"
          ? "内部错误"
          : "内部错误；TRANSACTION_OUTCOME_UNKNOWN 表示写入可能已提交，retryable 为 false，不得自动重试",
      content: json(ErrorEnvelopeSchema),
    },
    503: { description: "依赖暂不可用", content: json(ErrorEnvelopeSchema) },
  };
  if (item.binaryBody || item.body !== undefined) {
    responses[413] = {
      description: item.binaryBody
        ? `请求正文超过 ${MAX_RESOURCE_UPLOAD_BYTES / (1024 * 1024)} MiB 限制。`
        : "请求正文超过大小限制；message 指明上限。",
      content: json(ErrorEnvelopeSchema),
    };
    responses[415] = {
      description: `不支持的媒体类型；请使用 Content-Type: ${item.binaryBody ? "application/octet-stream" : "application/json"}。`,
      content: json(ErrorEnvelopeSchema),
    };
  }
  if (item.idempotent || item.id === "submitToolResult") {
    responses[409] = {
      description: "幂等键冲突或资源状态冲突",
      content: json(ErrorEnvelopeSchema),
    };
  }
  if (
    [
      "createRun",
      "cancelRun",
      "previewArtifact",
      "downloadArtifact",
      "previewThreadAttachment",
    ].includes(item.id)
  ) {
    responses[422] = { description: "当前状态不支持该操作", content: json(ErrorEnvelopeSchema) };
  }
  return {
    operationId: item.id,
    summary: item.summary,
    ...(item.description === undefined ? {} : { description: item.description }),
    tags: ["Public v1"],
    security: [{ bearerAuth: [] }],
    "x-hoox-api-key-scope": item.scope,
    ...(parameters.length === 0 ? {} : { parameters }),
    ...(item.body === undefined && !item.binaryBody
      ? {}
      : {
          requestBody: {
            required: true,
            content: item.binaryBody
              ? { "application/octet-stream": { schema: { type: "string", format: "binary" } } }
              : json(item.body),
          },
        }),
    responses,
  };
}

const document = {
  openapi: "3.1.0",
  info: {
    title: "Hoox Public API",
    version: "1.0.0",
    description: "Hoox 对外承诺的 v1 API。内部工作台路由不属于此兼容契约。",
  },
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "Hoox API Key" },
    },
    schemas: schemaComponents,
  },
  paths: operations.reduce((paths, item) => {
    paths[item.path] ??= {};
    paths[item.path][item.method] = operation(item);
    return paths;
  }, {}),
};

const output = execFileSync(
  "corepack",
  ["pnpm", "exec", "biome", "format", "--stdin-file-path", "docs/reference/openapi/public-v1.json"],
  { input: `${JSON.stringify(document, null, 2)}\n`, encoding: "utf8" },
);
if (process.argv.includes("--check")) {
  const current = await readFile(target, "utf8").catch(() => "");
  if (current !== output) {
    console.error(
      "公开 API OpenAPI 文档与 protocol Schema 不一致；运行 pnpm api:openapi:generate 更新。",
    );
    process.exitCode = 1;
  }
} else {
  await mkdir(new URL("../docs/reference/openapi/", import.meta.url), { recursive: true });
  await writeFile(target, output);
}
