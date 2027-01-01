import { MIMEType } from "node:util";
import {
  AdminControlServiceError,
  type CliRunAccess,
  EvaluationRedesignError,
  parseEvaluationRedesignJson,
} from "@hoox/admin-control";
import {
  AgentDefinitionAccessError,
  type AgentDefinitionAdminRepositoryPort,
  AgentDefinitionValidationError,
  EvaluationImportForbidden,
  type PgEvaluationRepository,
} from "@hoox/persistence/admin";
import { GenerationConflictError, PersistenceError } from "@hoox/persistence/postgres";
import { createRequestHeaderGuards } from "@hoox/process-runtime";
import {
  AdminAgentDefinitionConflictSchema,
  createAdminAgentDefinitionStateError,
  createSuccessEnvelope,
  type EvaluationRedesignErrorEnvelope,
  EvaluationRedesignErrorEnvelopeSchema,
  type EvaluationRedesignRequest,
  type EvaluationRedesignResponse,
  type EvaluationRedesignRoute,
  evaluationCaseFileLimits,
  evaluationRedesignRoutes,
  isLocalGraderVerdict,
} from "@hoox/protocol";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { invalidRequestFields } from "./validation-fields.js";

export type IndependentEvaluationAdminPort = Pick<
  PgEvaluationRepository,
  | "listReviewerModels"
  | "checkImportContentAccess"
  | "searchImportSourceRuns"
  | "listImportThreadTurns"
  | "previewImportSourceRun"
  | "importIndependentCase"
  | "draftImportCases"
  | "importRunCases"
  | "readProtectedAttachmentContent"
  | "previewBatch"
  | "launchBatches"
  | "listBatches"
  | "listAgentBatches"
  | "listSuiteAgents"
  | "getBatch"
  | "getMatrix"
  | "getBatchCase"
  | "getCaseTrajectory"
  | "submitLocalGraderVerdict"
  | "getLocalGraderEvidence"
  | "cancelIndependentBatch"
> & {
  independent: Pick<
    PgEvaluationRepository["independent"],
    keyof PgEvaluationRepository["independent"]
  >;
};

type ImplementedRoute = EvaluationRedesignRoute;
type Request<R extends ImplementedRoute> = EvaluationRedesignRequest<R>;
type Response<R extends ImplementedRoute> = EvaluationRedesignResponse<R>;
type Data<R extends ImplementedRoute> = Response<R> extends { data: infer D } ? D : Response<R>;

const failure = {
  INVALID_REQUEST: [400, "评测请求无效"],
  UNAUTHORIZED: [401, "未通过后台认证"],
  FORBIDDEN: [403, "没有该评测操作所需的权限"],
  NOT_FOUND: [404, "评测对象不存在"],
  CONFLICT: [409, "评测对象版本、状态或请求键冲突"],
  PAYLOAD_TOO_LARGE: [413, "评测请求超过受理限制"],
  UNSUPPORTED_MEDIA_TYPE: [415, "不支持的评测请求媒体类型"],
  INTERNAL: [500, "评测操作失败"],
  DEPENDENCY_UNAVAILABLE: [503, "评测服务暂时不可用"],
} as const;
type Failure = keyof typeof failure;

function failureCode(error: unknown): Failure | undefined {
  if (error instanceof EvaluationRedesignError) return error.code;
  if (error instanceof AgentDefinitionValidationError) return "INVALID_REQUEST";
  if (
    error instanceof EvaluationImportForbidden ||
    error instanceof AgentDefinitionAccessError ||
    (error instanceof AdminControlServiceError && error.code === "NOT_AUTHORIZED")
  )
    return "FORBIDDEN";
  if (error instanceof PersistenceError) {
    if (error.code === "CONSTRAINT_VIOLATION") return "INVALID_REQUEST";
    if (error.code === "CONFLICT") return "CONFLICT";
    if (error.code === "UNAVAILABLE") return "DEPENDENCY_UNAVAILABLE";
    if (
      error.cause &&
      typeof error.cause === "object" &&
      "code" in error.cause &&
      error.cause.code === "42501"
    )
      return "FORBIDDEN";
  }
  if (typeof error === "object" && error !== null) {
    if ("validation" in error || ("statusCode" in error && error.statusCode === 400))
      return "INVALID_REQUEST";
    if ("statusCode" in error && error.statusCode === 413) return "PAYLOAD_TOO_LARGE";
    if ("statusCode" in error && error.statusCode === 415) return "UNSUPPORTED_MEDIA_TYPE";
    if ("code" in error && error.code === "42501") return "FORBIDDEN";
    if ("code" in error && typeof error.code === "string" && error.code.startsWith("23"))
      return "INVALID_REQUEST";
  }
  return undefined;
}
// 与评测协议错误信封一致：头部守卫失败映射为 INVALID_REQUEST／UNSUPPORTED_MEDIA_TYPE，而不是通用 Admin 错误。
const evaluationHeaderGuards = createRequestHeaderGuards({
  badRequest: () => {
    throw new EvaluationRedesignError("INVALID_REQUEST");
  },
  unsupportedMediaType: () => {
    throw new EvaluationRedesignError("UNSUPPORTED_MEDIA_TYPE");
  },
});
function rejectUnless<T>(value: T | undefined): T {
  if (value === undefined) throw new EvaluationRedesignError("NOT_FOUND");
  return value;
}

export function registerEvaluationRedesignRoutes(
  app: FastifyInstance,
  ports: {
    evaluations?: IndependentEvaluationAdminPort;
    agents?: Pick<AgentDefinitionAdminRepositoryPort, "publish" | "publishCli" | "decline">;
  },
  helpers: {
    actor(request: FastifyRequest): Promise<string>;
    requireJson(request: FastifyRequest): void;
    cliWorkspace?(request: FastifyRequest): string | undefined;
    cliTokenId?(request: FastifyRequest): string | undefined;
    /** 命令行凭据的用户端对话授权；浏览器会话返回 undefined，凭据没有授权时抛出。 */
    cliRunAccess?(request: FastifyRequest): Promise<CliRunAccess | undefined>;
    adminWebUrl?: string;
  },
) {
  void app.register(async (scoped) => {
    const uploadActors = new WeakMap<FastifyRequest, string>();
    scoped.removeContentTypeParser("application/json");
    scoped.addContentTypeParser<Buffer>(
      "application/json",
      { parseAs: "buffer" },
      async (_request: FastifyRequest, body: Buffer) => parseEvaluationRedesignJson(body),
    );
    scoped.addContentTypeParser(
      ["text/csv", "application/x-ndjson"],
      { parseAs: "buffer", bodyLimit: evaluationCaseFileLimits.maxBytes },
      (_request, body, done) => done(null, body),
    );
    scoped.setErrorHandler(async (error, request, reply) => {
      if (error instanceof PersistenceError && error.code === "AGENT_REVOKED") {
        // 只记录稳定错误码与请求编号，不记录请求体、评测样本或底层数据库错误文本。
        request.log.warn(
          { requestId: request.id, status: 409, code: error.code },
          "评测重设计请求失败",
        );
        await reply
          .code(409)
          .send(createAdminAgentDefinitionStateError(String(request.id), error.code));
        return;
      }
      const code = failureCode(error);
      if (!code) throw error;
      const [status, defaultMessage] = failure[code];
      // AgentDefinitionValidationError 仅承载受控中文业务校验文案（不含凭据或底层 SQL），发布失败时直接透出。
      const message =
        error instanceof GenerationConflictError ||
        (code === "INVALID_REQUEST" && error instanceof AgentDefinitionValidationError)
          ? error.message
          : code === "CONFLICT" &&
              request.routeOptions.url === evaluationRedesignRoutes.getLocalGraderEvidence.path
            ? "脚本评分材料不完整或不可用"
            : defaultMessage;
      request.log.warn({ requestId: request.id, status, code }, "评测重设计请求失败");
      const fields =
        error instanceof EvaluationRedesignError || error instanceof GenerationConflictError
          ? error.validationErrors
          : invalidRequestFields(error, request.routeOptions.schema);
      const body = {
        version: "v1",
        requestId: String(request.id),
        error: { code, message, retryable: code === "DEPENDENCY_UNAVAILABLE" },
        ...(fields?.length ? { validationErrors: fields } : {}),
        ...(error instanceof EvaluationRedesignError && error.details
          ? { details: error.details }
          : {}),
      } as EvaluationRedesignErrorEnvelope;
      await reply.code(status).send(body);
    });
    scoped.addHook("onSend", async (request, reply) => {
      if (request.routeOptions.config.evaluationPrivateResponse) {
        void reply
          .header("cache-control", "private, no-store")
          .header("x-content-type-options", "nosniff");
      }
    });
    function route<R extends ImplementedRoute>(
      key: R,
      action: (
        actor: string,
        args: Request<R>,
        reply: FastifyReply,
        request: FastifyRequest,
      ) => Promise<Data<R>>,
    ) {
      const definition = evaluationRedesignRoutes[key];
      const uploadRepo = key === "importCaseFile" ? ports.evaluations : undefined;
      const download = key === "exportCaseFile" || key === "downloadAttachment";
      scoped.route({
        method: definition.method,
        url: definition.path,
        config: {
          evaluationPrivateResponse:
            download ||
            key === "getBatchCase" ||
            key === "getCaseTrajectory" ||
            key === "getLocalGraderEvidence",
        },
        ...(uploadRepo
          ? {
              bodyLimit: evaluationCaseFileLimits.maxBytes,
              onRequest: async (request: FastifyRequest) => {
                const actor = await helpers.actor(request);
                if (!(await uploadRepo.checkImportContentAccess(actor)).contentAccess)
                  throw new EvaluationRedesignError("FORBIDDEN");
                uploadActors.set(request, actor);
                const media = caseFileMediaType(request.headers["content-type"]);
                if (media === undefined)
                  throw new EvaluationRedesignError("UNSUPPORTED_MEDIA_TYPE");
                request.headers["content-type"] = media;
                const encoding = request.headers["content-encoding"];
                if (encoding !== undefined && encoding !== "identity")
                  throw new EvaluationRedesignError("UNSUPPORTED_MEDIA_TYPE");
                // 提交会写入持久层，必须在缓冲正文前拒绝缺失或非法的幂等键；预检（validate）不写入，不要求。
                if ((request.query as { mode?: unknown } | undefined)?.mode === "commit")
                  evaluationHeaderGuards.requireIdempotencyKey(request);
              },
            }
          : {}),
        ...(!uploadRepo && "body" in definition
          ? {
              preValidation: async (request: FastifyRequest) => {
                helpers.requireJson(request);
                if (key === "submitLocalGraderVerdict" && !isLocalGraderVerdict(request.body))
                  throw new EvaluationRedesignError("INVALID_REQUEST");
              },
            }
          : {}),
        schema: {
          ...("params" in definition ? { params: definition.params } : {}),
          ...("query" in definition ? { querystring: definition.query } : {}),
          ...("headers" in definition ? { headers: definition.headers } : {}),
          ...(!uploadRepo && "body" in definition ? { body: definition.body } : {}),
          response: {
            ...(download ? {} : { [definition.status]: definition.response }),
            ...(key === "publishRevision" ? { 409: AdminAgentDefinitionConflictSchema } : {}),
            "4xx": EvaluationRedesignErrorEnvelopeSchema,
            "5xx": EvaluationRedesignErrorEnvelopeSchema,
          },
        },
        handler: async (request, reply) => {
          const actor = uploadActors.get(request) ?? (await helpers.actor(request));
          const args = {
            params: request.params,
            query: request.query,
            headers: request.headers,
            body: request.body,
          } as Request<R>;
          const data = await action(actor, args, reply, request);
          return reply
            .code(definition.status)
            .send(download ? data : createSuccessEnvelope(String(request.id), data));
        },
      });
    }
    const agents = ports.agents;
    if (agents) {
      route("declineRevision", async (actor, { params, headers, body }, _reply, request) => {
        const cliWorkspaceId = helpers.cliWorkspace?.(request);
        return rejectUnless(
          await agents.decline?.({
            ...params,
            ...body,
            actorUserId: actor,
            idempotencyKey: headers["idempotency-key"],
            ...(cliWorkspaceId === undefined ? {} : { cliWorkspaceId }),
          }),
        );
      });
      route("publishRevision", async (actor, { params, headers, body }, _reply, request) => {
        const cliWorkspaceId = helpers.cliWorkspace?.(request);
        const tokenId = helpers.cliTokenId?.(request);
        const command = {
          ...params,
          ...body,
          actorUserId: actor,
          idempotencyKey: headers["idempotency-key"],
          ...(cliWorkspaceId === undefined ? {} : { cliWorkspaceId }),
        };
        if (
          cliWorkspaceId === undefined ||
          tokenId === undefined ||
          agents.publishCli === undefined
        )
          return agents.publish(command);
        const result = await agents.publishCli({ ...command, cliWorkspaceId, tokenId });
        if (result.status !== "pending_confirmation") return result;
        const path = `agent-definitions/${encodeURIComponent(params.definitionId)}`;
        return {
          status: "pending_confirmation",
          confirmationUrl: `${helpers.adminWebUrl ?? "/admin/"}${path}?confirmPublication=${encodeURIComponent(result.requestId)}`,
        } as const;
      });
    }
    const repo = ports.evaluations;
    if (!repo) return;
    const cliCaseAccess = (request: FastifyRequest) => {
      const workspaceId = helpers.cliWorkspace?.(request);
      const tokenId = helpers.cliTokenId?.(request);
      return workspaceId === undefined || tokenId === undefined
        ? undefined
        : { workspaceId, tokenId };
    };
    route("listSuites", (actor, { query }, _reply, request) =>
      repo.independent.listSuites(actor, query, helpers.cliWorkspace?.(request)),
    );
    route("createSuite", (actor, { body }, _reply, request) =>
      repo.independent.createSuite(actor, body, helpers.cliWorkspace?.(request)),
    );
    route("getSuite", (actor, { params }) => repo.independent.getSuite(actor, params.suiteId));
    route("updateSuite", (actor, { params, body }) =>
      repo.independent.updateSuite(actor, params.suiteId, body),
    );
    route("archiveSuite", (actor, { params, headers }) => {
      const expected = Number(headers["if-match"].slice(1, -1));
      if (!Number.isSafeInteger(expected)) throw new EvaluationRedesignError("INVALID_REQUEST");
      return repo.independent.archiveSuite(actor, params.suiteId, expected);
    });
    route("listCases", (actor, { params, query }, _reply, request) =>
      repo.independent.listCases(actor, params.suiteId, query, cliCaseAccess(request)),
    );
    route("updateCases", (actor, { params, body }) =>
      repo.independent.updateCases(actor, params.suiteId, body),
    );
    route("importCaseFile", (actor, { params, query, headers, body }) => {
      if (headers["content-type"] !== mediaType(query.format))
        throw new EvaluationRedesignError("UNSUPPORTED_MEDIA_TYPE");
      if (!Buffer.isBuffer(body)) throw new EvaluationRedesignError("INVALID_REQUEST");
      return repo.independent.importCaseFile(
        actor,
        params.suiteId,
        query,
        headers["idempotency-key"],
        body,
      );
    });
    route("exportCaseFile", async (actor, { params, query }, reply) => {
      const file = await repo.independent.exportCaseFile(actor, params.suiteId, query);
      void reply
        .type(`${mediaType(query.format)}; charset=utf-8`)
        .header("content-disposition", `attachment; filename="evaluation-cases.${query.format}"`)
        .header("x-evaluation-content-version", String(file.contentVersion));
      if (file.nextCursor) void reply.header("x-evaluation-next-cursor", file.nextCursor);
      return file.body;
    });
    route("listReviewerModels", async (actor) => {
      const data = await repo.listReviewerModels(actor);
      if (data.contentAccess) return { contentAccess: true as const, models: [...data.models] };
      return { contentAccess: false as const, models: [] };
    });
    route("getImportSourceAccess", (actor) => repo.checkImportContentAccess(actor));
    route("searchImportSources", (actor, { body }) => repo.searchImportSourceRuns(actor, body));
    route("listImportTurns", async (actor, { params }) => ({
      items: [
        ...rejectUnless(await repo.listImportThreadTurns(actor, params.tenantId, params.threadId)),
      ],
    }));
    route("previewImportSource", async (actor, { body }) =>
      rejectUnless(
        await repo.previewImportSourceRun(actor, {
          ...body,
          includeAssistantReply: body.includeAssistantReply ?? false,
        }),
      ),
    );
    route("importSourceCase", async (actor, { params, body }) => {
      const imported = rejectUnless(await repo.importIndependentCase(actor, params.suiteId, body));
      const { id, name, ...content } = imported.testCase;
      return {
        ...imported,
        contentVersion: body.expectedContentVersion + 1,
        testCase: { caseId: id, name, imported: true, content },
      };
    });
    route("draftImportCases", async (actor, { body }, _reply, request) =>
      repo.draftImportCases(actor, body, await helpers.cliRunAccess?.(request)),
    );
    route("importSourceCases", async (actor, { params, body }, _reply, request) =>
      repo.importRunCases(actor, params.suiteId, body, await helpers.cliRunAccess?.(request)),
    );
    route("downloadAttachment", async (actor, { params }, reply) => {
      const file = rejectUnless(await repo.readProtectedAttachmentContent(actor, params));
      void reply.type("application/octet-stream").header("content-disposition", "attachment");
      return Buffer.from(file.body);
    });
    route("previewBatch", (actor, { params, body }, _reply, request) =>
      repo.previewBatch(actor, params.suiteId, body, cliCaseAccess(request)),
    );
    route("launchBatches", async (actor, { params, headers, body }, _reply, request) => {
      const result = await repo.launchBatches(
        actor,
        params.suiteId,
        body,
        headers["idempotency-key"],
        cliCaseAccess(request),
      );
      const batchIds = result.batches.map(({ batchId }) => batchId);
      const batchId = batchIds.length === 1 ? batchIds[0] : undefined;
      return { ...result, batchIds, ...(batchId === undefined ? {} : { batchId }) };
    });
    route("listBatches", (actor, { params, query }) =>
      repo.listBatches(actor, params.suiteId, query),
    );
    route("listAgentBatches", (actor, { query }) => repo.listAgentBatches(actor, query));
    route("listSuiteAgents", (actor, { params, query }) =>
      repo.listSuiteAgents(actor, params.suiteId, query),
    );
    route("getMatrix", (actor, { params, query }) => repo.getMatrix(actor, params.suiteId, query));
    route("getBatch", (actor, { params }) => repo.getBatch(actor, params.suiteId, params.batchId));
    route("getBatchCase", (actor, { params }, _reply, request) =>
      repo.getBatchCase(actor, params, cliCaseAccess(request)),
    );
    route("getLocalGraderEvidence", (actor, { params }, _reply, request) => {
      const access = cliCaseAccess(request);
      if (access === undefined) throw new EvaluationRedesignError("FORBIDDEN");
      return repo.getLocalGraderEvidence(actor, params, access);
    });
    route("getCaseTrajectory", (actor, { params, query }, _reply, request) =>
      repo.getCaseTrajectory(actor, params, query, cliCaseAccess(request)),
    );
    route("submitLocalGraderVerdict", (actor, { params, body }, _reply, request) =>
      repo.submitLocalGraderVerdict(actor, params, body, helpers.cliWorkspace?.(request)),
    );
    route("cancelBatch", (actor, { params }) =>
      repo.cancelIndependentBatch(actor, params.suiteId, params.batchId),
    );
  });
}
function caseFileMediaType(header: string | undefined) {
  if (!header) return undefined;
  try {
    const mime = new MIMEType(header);
    const charset = mime.params.get("charset");
    if (charset !== null && charset.toLowerCase() !== "utf-8") return undefined;
    return mime.essence === "text/csv" || mime.essence === "application/x-ndjson"
      ? mime.essence
      : undefined;
  } catch {
    return undefined;
  }
}

function mediaType(format: "csv" | "jsonl") {
  return format === "csv" ? "text/csv" : "application/x-ndjson";
}

declare module "fastify" {
  interface FastifyContextConfig {
    evaluationPrivateResponse?: boolean;
  }
}
