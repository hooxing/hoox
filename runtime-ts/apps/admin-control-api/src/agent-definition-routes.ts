import { createHash } from "node:crypto";
import { EvaluationRedesignError } from "@hoox/admin-control";
import { AgentClientToolSchemaError, validateAgentRevisionContent } from "@hoox/domain";
import {
  AgentDefinitionAccessError,
  type AgentDefinitionAdminRepositoryPort,
  AgentDefinitionValidationError,
} from "@hoox/persistence/admin";
import { GenerationConflictError, PersistenceError } from "@hoox/persistence/postgres";
import { DEFAULT_AGENT_HARNESS_PROMPT } from "@hoox/prompt-builder";
import {
  AdminAgentDefinitionConflictSchema,
  AdminAgentDefinitionListSchema,
  type AdminAgentGeneration,
  AdminAgentGenerationSchema,
  AdminAgentRevisionHistorySchema,
  type AdminCreateAgentDefinition,
  AdminCreateAgentDefinitionSchema,
  type AdminRestoreAgentDefinition,
  AdminRestoreAgentDefinitionResponseSchema,
  AdminRestoreAgentDefinitionSchema,
  type AdminRevokeAgentRevision,
  AdminRevokeAgentRevisionSchema,
  type AdminSaveAgentRevision,
  AdminSaveAgentRevisionSchema,
  AdminSavedAgentRevisionSchema,
  AgentCliOwnershipSchema,
  AgentConfigurationError,
  AgentConfigurationImportRequestSchema,
  AgentDefinitionDtoSchema,
  AgentDefinitionResponseSchema,
  AgentRevisionDtoSchema,
  adminOperations,
  CliAgentPublishRequestSchema,
  createAdminAgentDefinitionStateError,
  IdSchema,
  parseAgentConfiguration,
  serializeAgentConfiguration,
  successEnvelopeSchema,
} from "@hoox/protocol";
import { type TSchema, Type } from "@sinclair/typebox";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

const base = adminOperations.listAgentDefinitions.path;
const strict = { additionalProperties: false } as const;
const definitionPath = Type.Object({ definitionId: IdSchema }, strict);
const revisionPath = Type.Object({ definitionId: IdSchema, revisionId: IdSchema }, strict);
type DefinitionPath = { definitionId: string };
type RevisionPath = DefinitionPath & { revisionId: string };
type CliPublicationPath = DefinitionPath & { requestId: string };
type ImportPath = { definitionId?: string };
type ImportBody = { yaml: string; dryRun: boolean; expectedGeneration?: number };

export function registerAgentDefinitionRoutes(
  app: FastifyInstance,
  agents: AgentDefinitionAdminRepositoryPort,
  helpers: {
    actor: (request: FastifyRequest) => Promise<string>;
    administrator: (request: FastifyRequest) => Promise<string>;
    cliWorkspace?: (request: FastifyRequest) => string | undefined;
    success: (request: FastifyRequest, data: unknown) => unknown;
    requireJson: (request: FastifyRequest) => void;
    idempotencyKey: (request: FastifyRequest) => string;
    notFound: () => never;
    forbidden: () => never;
    responseSchemas: (schema: object) => object;
  },
): void {
  const {
    actor,
    administrator,
    success,
    requireJson,
    idempotencyKey,
    notFound,
    forbidden,
    responseSchemas,
  } = helpers;
  const response = (schema: TSchema) => responseSchemas(successEnvelopeSchema(schema));
  const json = async (request: FastifyRequest) => requireJson(request);
  const command = async (request: FastifyRequest) => ({
    actorUserId: await actor(request),
    idempotencyKey: idempotencyKey(request),
    ...cliWorkspace(request),
  });
  const cliWorkspace = (request: FastifyRequest) => {
    const id = helpers.cliWorkspace?.(request);
    return id === undefined ? {} : { cliWorkspaceId: id };
  };
  const publicationPath = `${base}/:definitionId/cli-publications/:requestId`;
  const publicationParams = Type.Object({ definitionId: IdSchema, requestId: IdSchema }, strict);
  app.get<{ Params: CliPublicationPath }>(
    publicationPath,
    { schema: { params: publicationParams, response: response(CliAgentPublishRequestSchema) } },
    async (request, reply) => {
      const user = await administrator(request);
      if (!agents.inspectCliPublication) return notFound();
      reply.header("Cache-Control", "no-store");
      const { definitionId, requestId } = request.params;
      return success(request, await agents.inspectCliPublication(user, definitionId, requestId));
    },
  );
  app.post<{ Params: CliPublicationPath }>(
    publicationPath,
    {
      preValidation: json,
      schema: {
        params: publicationParams,
        body: Type.Object({}, strict),
        response: response(AgentDefinitionDtoSchema),
      },
    },
    async (request) => {
      const user = await administrator(request);
      if (!agents.confirmCliPublication) return notFound();
      const { definitionId, requestId } = request.params;
      return success(request, await agents.confirmCliPublication(user, definitionId, requestId));
    },
  );
  app.get<{ Params: DefinitionPath }>(
    `${base}/:definitionId/cli-ownership`,
    { schema: { params: definitionPath, response: response(AgentCliOwnershipSchema) } },
    async (request, reply) => {
      const user = await administrator(request);
      if (!agents.readCliOwnership) return notFound();
      reply.header("Cache-Control", "no-store");
      return success(request, await agents.readCliOwnership(user, request.params.definitionId));
    },
  );
  app.put<{ Params: DefinitionPath; Body: AdminAgentGeneration & { assigned: boolean } }>(
    `${base}/:definitionId/cli-ownership`,
    {
      preValidation: json,
      schema: {
        params: definitionPath,
        body: Type.Composite(
          [AdminAgentGenerationSchema, Type.Object({ assigned: Type.Boolean() })],
          strict,
        ),
        response: response(AgentDefinitionDtoSchema),
      },
    },
    async (request) => {
      const actorUserId = await administrator(request);
      if (!agents.saveCliOwnership) return notFound();
      return success(
        request,
        await agents.saveCliOwnership({
          actorUserId,
          idempotencyKey: idempotencyKey(request),
          ...request.params,
          ...request.body,
        }),
      );
    },
  );
  app.get(
    base,
    { schema: { response: response(AdminAgentDefinitionListSchema) } },
    async (request) =>
      success(request, {
        ...(await agents.listDefinitions(await actor(request), helpers.cliWorkspace?.(request))),
        defaultHarnessPrompt: DEFAULT_AGENT_HARNESS_PROMPT,
      }),
  );
  app.get<{ Params: DefinitionPath }>(
    `${base}/:definitionId/revisions`,
    { schema: { params: definitionPath, response: response(AdminAgentRevisionHistorySchema) } },
    async (request) => {
      const result = await agents.listRevisions(await actor(request), request.params.definitionId);
      return success(request, result ?? notFound());
    },
  );
  app.get<{ Params: RevisionPath }>(
    `${base}/:definitionId/revisions/:revisionId`,
    { schema: { params: revisionPath, response: response(AgentRevisionDtoSchema) } },
    async (request) => {
      const result = await agents.readAdminRevision(
        await actor(request),
        request.params.definitionId,
        request.params.revisionId,
      );
      return success(request, result ?? notFound());
    },
  );
  app.get<{ Params: RevisionPath }>(
    `${base}/:definitionId/revisions/:revisionId/export`,
    { schema: { params: revisionPath } },
    async (request, reply) => {
      const result = await agents.readRevisionForExport(
        await actor(request),
        request.params.definitionId,
        request.params.revisionId,
      );
      if (!result) return notFound();
      const yaml = serializeAgentConfiguration({
        schemaVersion: 1,
        definition: {
          id: result.definition.id,
        },
        revision: {
          content: result.revision.content,
          ...(result.revision.versionNotes === undefined
            ? {}
            : { versionNotes: result.revision.versionNotes }),
        },
      });
      return reply
        .type("application/yaml; charset=utf-8")
        .header("content-disposition", `attachment; filename="${result.definition.id}.yaml"`)
        .send(yaml);
    },
  );
  const importSchema = {
    body: AgentConfigurationImportRequestSchema,
    response: {
      ...response(AgentDefinitionResponseSchema),
      200: successEnvelopeSchema(
        Type.Union([
          Type.Object({ valid: Type.Literal(true), definitionId: IdSchema }, strict),
          Type.Object(
            {
              valid: Type.Literal(false),
              errors: Type.Array(
                Type.Object(
                  { path: Type.String(), code: Type.String(), message: Type.String() },
                  strict,
                ),
              ),
            },
            strict,
          ),
        ]),
      ),
    },
  };
  const importConfiguration = async (
    request: FastifyRequest<{ Params: ImportPath; Body: ImportBody }>,
    reply: FastifyReply,
  ) => {
    const actorUserId = await actor(request);
    const imported = (() => {
      try {
        return parseAgentConfiguration(request.body.yaml);
      } catch (error) {
        if (error instanceof AgentConfigurationError && request.body.dryRun) {
          return { errors: error.errors } as const;
        }
        throw error;
      }
    })();
    if ("errors" in imported) {
      return success(request, { valid: false, errors: imported.errors });
    }
    const definitionId = request.params.definitionId;
    const existing = definitionId !== undefined;
    if (existing && request.body.expectedGeneration === undefined) {
      throw new AgentConfigurationError([
        {
          path: "/expectedGeneration",
          code: "INVALID_VALUE",
          message: "追加到现有 Agent 时必须提供 expectedGeneration",
        },
      ]);
    }
    if (
      !existing &&
      request.body.expectedGeneration !== undefined &&
      request.body.expectedGeneration !== 0
    ) {
      throw new AgentConfigurationError([
        {
          path: "/expectedGeneration",
          code: "INVALID_VALUE",
          message: "新建 Agent 的 expectedGeneration 必须为 0",
        },
      ]);
    }
    const source = imported.revision.content;
    let content: ReturnType<typeof validateAgentRevisionContent>;
    try {
      const validated = validateAgentRevisionContent(source, { trimPrompts: true });
      // 导入命令的幂等摘要仍包含文件中的提示词原文，草稿写入时再裁剪。
      content = {
        ...validated,
        operatorInstructions: source.operatorInstructions,
        ...(source.harnessPrompt === undefined ? {} : { harnessPrompt: source.harnessPrompt }),
      };
    } catch (error) {
      const validationErrors = [
        error instanceof AgentClientToolSchemaError
          ? {
              path: `/revision/content/tools/clientTools/${error.index}/inputSchema`,
              code: error.schemaError ? "UNSUPPORTED_SCHEMA_KEYWORD" : "INVALID_VALUE",
              message: error.schemaError?.hint ?? "必须使用受支持的封闭对象 Schema。",
            }
          : {
              path: "/revision/content",
              code: "INVALID_VALUE",
              message: "Agent Revision 内容不符合领域约束",
            },
      ];
      if (request.body.dryRun) return success(request, { valid: false, errors: validationErrors });
      throw new AgentConfigurationError(validationErrors);
    }
    if (request.body.dryRun) {
      try {
        await agents.validateImport(actorUserId, {
          id: imported.definition.id,
          content,
          ...(definitionId === undefined ? {} : { definitionId }),
          ...(request.body.expectedGeneration === undefined
            ? {}
            : { expectedGeneration: request.body.expectedGeneration }),
        });
      } catch (error) {
        if (error instanceof AgentDefinitionAccessError) throw error;
        if (error instanceof AgentDefinitionValidationError) {
          return success(request, {
            valid: false,
            errors: [
              {
                path: "/revision/content",
                code: "REFERENCE_INVALID",
                message: error.message,
              },
            ],
          });
        }
        if (error instanceof GenerationConflictError)
          return success(request, { valid: false, errors: error.validationErrors });
        if (error instanceof PersistenceError && error.code === "CONFLICT") {
          return success(request, {
            valid: false,
            errors: [
              {
                path: "/definition/id",
                code: "CONFLICT",
                message: "导入目标不存在、状态已变化或新建 ID 已被占用",
              },
            ],
          });
        }
        throw error;
      }
      return success(request, { valid: true, definitionId: imported.definition.id });
    }
    const idempotency = idempotencyKey(request);
    const revisionId = `agent_revision_import_${createHash("sha256")
      .update(idempotency)
      .digest("hex")
      .slice(0, 32)}`;
    const notes = imported.revision.versionNotes;
    try {
      if (existing) {
        const result = await agents.createDraftRevision({
          actorUserId,
          idempotencyKey: idempotency,
          definitionId,
          revisionId,
          content,
          expectedGeneration: request.body.expectedGeneration as number,
          auditAction: "imported",
          ...cliWorkspace(request),
          importDefinition: { id: imported.definition.id },
          ...(notes === undefined ? {} : { versionNotes: notes }),
        });
        // 导入回执的契约是版本本身；定义代数只随“保存版本”接口返回。
        const { definitionGeneration: _definitionGeneration, ...revision } = result;
        return reply.code(201).send(success(request, revision));
      }
      const result = await agents.createDraft({
        actorUserId,
        idempotencyKey: idempotency,
        id: imported.definition.id,
        revisionId,
        content,
        expectedGeneration: 0,
        auditAction: "imported",
        ...cliWorkspace(request),
        ...(notes === undefined ? {} : { versionNotes: notes }),
      });
      return reply.code(201).send(success(request, result));
    } catch (error) {
      if (error instanceof AgentDefinitionAccessError) throw error;
      if (error instanceof AgentDefinitionValidationError) {
        throw new AgentConfigurationError([
          {
            path: "/revision/content",
            code: "REFERENCE_INVALID",
            message: error.message,
          },
        ]);
      }
      throw error;
    }
  };
  app.post<{ Params: ImportPath; Body: ImportBody }>(
    `${base}/import`,
    { bodyLimit: 6_500_000, preValidation: json, schema: importSchema },
    async (request, reply) => importConfiguration(request, reply),
  );
  app.post<{ Params: DefinitionPath; Body: ImportBody }>(
    `${base}/:definitionId/import`,
    {
      bodyLimit: 6_500_000,
      preValidation: json,
      schema: {
        ...importSchema,
        params: definitionPath,
        response: { ...importSchema.response, 201: successEnvelopeSchema(AgentRevisionDtoSchema) },
      },
    },
    async (request, reply) => importConfiguration(request, reply),
  );
  app.post<{ Body: AdminCreateAgentDefinition }>(
    base,
    {
      preValidation: json,
      schema: {
        body: AdminCreateAgentDefinitionSchema,
        response: response(AgentDefinitionResponseSchema),
      },
    },
    async (request, reply) => {
      const result = await agents.createDraft({
        ...(await command(request)),
        ...request.body,
      });
      return reply.code(201).send(success(request, result));
    },
  );
  app.post<{ Params: DefinitionPath; Body: AdminSaveAgentRevision }>(
    `${base}/:definitionId/revisions`,
    {
      preValidation: json,
      schema: {
        params: definitionPath,
        body: AdminSaveAgentRevisionSchema,
        response: response(AdminSavedAgentRevisionSchema),
      },
    },
    async (request, reply) => {
      const result = await agents.createDraftRevision({
        ...(await command(request)),
        ...request.params,
        ...request.body,
      });
      return reply.code(201).send(success(request, result));
    },
  );
  app.post<{ Params: DefinitionPath; Body: AdminRestoreAgentDefinition }>(
    `${base}/:definitionId/restore`,
    {
      preValidation: json,
      schema: {
        params: definitionPath,
        body: AdminRestoreAgentDefinitionSchema,
        response: {
          ...response(AdminRestoreAgentDefinitionResponseSchema),
          409: AdminAgentDefinitionConflictSchema,
        },
      },
    },
    async (request, reply) => {
      const context = await command(request);
      try {
        const restored = await agents.restore({
          ...context,
          ...request.params,
          ...request.body,
        });
        // 恢复成功必定写入当前版本，端口的通用返回类型没有表达这一点。
        return success(
          request,
          restored as typeof restored & { readonly currentRevisionId: string },
        );
      } catch (error) {
        if (error instanceof AgentDefinitionAccessError) return forbidden();
        if (error instanceof EvaluationRedesignError && error.code === "NOT_FOUND")
          return notFound();
        if (!(error instanceof PersistenceError) || error.code !== "AGENT_NOT_REVOKED") throw error;
        return reply
          .code(409)
          .send(createAdminAgentDefinitionStateError(String(request.id), error.code));
      }
    },
  );
  app.post<{ Params: DefinitionPath; Body: AdminAgentGeneration }>(
    adminOperations.deactivateAgent.path,
    {
      preValidation: json,
      schema: {
        params: definitionPath,
        body: AdminAgentGenerationSchema,
        response: response(AgentDefinitionDtoSchema),
      },
    },
    async (request) =>
      success(
        request,
        await agents.deactivate({
          ...(await command(request)),
          ...request.params,
          ...request.body,
        }),
      ),
  );
  app.post<{ Params: RevisionPath; Body: AdminRevokeAgentRevision }>(
    `${base}/:definitionId/revisions/:revisionId/revoke`,
    {
      preValidation: json,
      schema: {
        params: revisionPath,
        body: AdminRevokeAgentRevisionSchema,
        response: response(AgentDefinitionDtoSchema),
      },
    },
    async (request) => {
      const context = await command(request);
      const reason = request.body.reason;
      if (reason.trim().length === 0 || Buffer.byteLength(reason, "utf8") > 500) {
        throw new AgentDefinitionValidationError("撤销原因不能为空，且不得超过 500 字节");
      }
      return success(
        request,
        await agents.revoke({ ...context, ...request.params, ...request.body }),
      );
    },
  );
}
