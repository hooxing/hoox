import type { EvaluationCommand } from "@hoox/persistence/postgres";
import {
  adminOperations,
  ErrorEnvelopeSchema,
  IdSchema,
  MAX_RUN_INPUT_UTF8_BYTES,
} from "@hoox/protocol";
import type { FastifyInstance } from "fastify";
import type { ApiDependencies } from "../dependencies.js";
import { requireIdempotencyKey, requireJsonContentType, success } from "../http.js";
import type { AuthenticateRequest } from "../request-auth.js";
import { ApiFailure } from "../service.js";

const receipt = {
  type: "object",
  additionalProperties: false,
  required: ["tenantId", "threadId", "runId"],
  properties: { tenantId: IdSchema, threadId: IdSchema, runId: IdSchema },
};

export function registerPlaygroundRoutes(
  app: FastifyInstance,
  playground: ApiDependencies["playground"],
  authenticate: AuthenticateRequest,
): void {
  if (!playground) return;
  app.post<{
    Body: {
      definitionId: string;
      revisionId: string;
      message: string;
      mocks?: Record<string, unknown>;
    };
  }>(
    adminOperations.startPlaygroundRun.path,
    {
      preValidation: async (request) => requireJsonContentType(request),
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["definitionId", "revisionId", "message"],
          properties: {
            definitionId: IdSchema,
            revisionId: IdSchema,
            message: { type: "string", minLength: 1, maxLength: MAX_RUN_INPUT_UTF8_BYTES },
            mocks: { type: "object", maxProperties: 64, additionalProperties: true },
          },
        },
        response: {
          200: {
            type: "object",
            required: ["version", "requestId", "data"],
            properties: {
              version: { const: "v1", type: "string" },
              requestId: { type: "string" },
              data: receipt,
            },
          },
          400: ErrorEnvelopeSchema,
          401: ErrorEnvelopeSchema,
          403: ErrorEnvelopeSchema,
          404: ErrorEnvelopeSchema,
          409: ErrorEnvelopeSchema,
          415: ErrorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const { definitionId, revisionId, message } = request.body;
      if (
        !message.trim() ||
        Buffer.byteLength(message) > MAX_RUN_INPUT_UTF8_BYTES ||
        message.includes("\0")
      ) {
        throw new ApiFailure("bad_request");
      }
      const mocks = request.body.mocks ?? {};
      if (Buffer.byteLength(JSON.stringify(mocks)) > 65_536) throw new ApiFailure("bad_request");
      const input = {
        definitionId,
        revisionId,
        message,
        mocks,
        idempotencyKey: requireIdempotencyKey(request),
      };
      const cliToken = /^Bearer (hoox_at_[A-Za-z0-9_-]{43})$/u.exec(
        request.headers.authorization ?? "",
      )?.[1];
      let accepted: Awaited<ReturnType<typeof playground.accept>>;
      if (cliToken !== undefined && playground.acceptCli) {
        if (request.headers["x-tenant-id"] !== undefined) throw new ApiFailure("not_found");
        accepted = await playground.acceptCli(cliToken, input);
      } else {
        const auth = await authenticate(request);
        if (
          request.headers["x-tenant-id"] !== undefined ||
          auth.tenant.tenant.kind !== "personal" ||
          auth.tenant.tenant.ownerUserId !== auth.scope.userId ||
          auth.tenant.user.kind !== "human"
        )
          throw new ApiFailure("forbidden");
        accepted = await playground.accept({ ...input, scope: auth.scope });
      }
      if (!accepted) throw new ApiFailure("forbidden");
      void reply.header("cache-control", "private, no-store");
      return success(request, accepted);
    },
  );
}

export function registerEvaluationCommandRoute(
  app: FastifyInstance,
  capability: ApiDependencies["evaluationCommand"],
): void {
  if (!capability) return;
  app.post<{ Body: Omit<EvaluationCommand, "token"> }>(
    "/internal/evaluation-command",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["batchId", "tenantId", "userId", "generation", "plannedRunId"],
          properties: {
            batchId: IdSchema,
            tenantId: IdSchema,
            userId: IdSchema,
            generation: { type: "string", pattern: "^[0-9]{1,19}$" },
            plannedRunId: { type: "string", format: "uuid" },
          },
        },
      },
    },
    async (request, reply) => {
      const token = /^Bearer ([a-f0-9-]{36})$/.exec(request.headers.authorization ?? "")?.[1];
      if (!token) throw new ApiFailure("unauthorized");
      const result = await capability.execute({ ...request.body, token });
      if (result === "stale") throw new ApiFailure("not_found");
      return reply.header("cache-control", "no-store").send({ status: result });
    },
  );
}

export function registerEvaluationAttachmentCommandRoute(
  app: FastifyInstance,
  capability: ApiDependencies["evaluationAttachmentCommand"],
): void {
  if (!capability) return;
  app.post<{
    Body: {
      readonly commandId: string;
      readonly action:
        | "copy_from_source"
        | "read_protected_copy"
        | "delete_released_copy"
        | "cleanup_staging";
    };
  }>(
    "/internal/evaluation-attachment-command",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          required: ["commandId", "action"],
          properties: {
            commandId: IdSchema,
            action: {
              type: "string",
              enum: [
                "copy_from_source",
                "read_protected_copy",
                "delete_released_copy",
                "cleanup_staging",
              ],
            },
          },
        },
      },
    },
    async (request, reply) => {
      const token = /^Bearer ([a-f0-9-]{36})$/.exec(request.headers.authorization ?? "")?.[1];
      if (!token) throw new ApiFailure("unauthorized");
      const result = await capability.execute({ ...request.body, token });
      if (result.status === "stale") throw new ApiFailure("not_found");
      if (result.status !== "completed") throw new ApiFailure("dependency_unavailable");
      if (result.action === "read_protected_copy") {
        return reply
          .header("cache-control", "no-store")
          .header("x-content-type-options", "nosniff")
          .type("application/octet-stream")
          .send(Buffer.from(result.body));
      }
      return reply.header("cache-control", "no-store").send({
        status: result.status,
        ...(result.action === "cleanup_staging" ? { cleaned: result.cleaned } : {}),
      });
    },
  );
}
