import {
  ErrorEnvelopeSchema,
  type ThreadSearchRequest,
  ThreadSearchRequestSchema,
  ThreadSearchSuccessEnvelopeSchema,
} from "@hoox/protocol";
import type { FastifyInstance } from "fastify";
import type { ApiDependencies } from "../dependencies.js";
import { requireJsonContentType, success } from "../http.js";
import type { AuthenticateRequest } from "../request-auth.js";
import { ApiFailure } from "../service.js";

export function registerThreadSearchRoute(
  app: FastifyInstance,
  search: ApiDependencies["threadSearch"],
  authenticateDefaultTenant: AuthenticateRequest,
): void {
  const windowMs = 60_000;
  const counts = new Map<string, number>();
  let windowEndsAt = 0;
  app.post<{ Body: ThreadSearchRequest }>(
    "/v1/user-app/threads/search",
    {
      bodyLimit: 2_048,
      onRequest: async (_request, reply) => {
        reply.header("Cache-Control", "no-store");
      },
      preValidation: async (request) => {
        requireJsonContentType(request);
        if (typeof request.body?.q !== "string") throw new ApiFailure("bad_request");
        if (request.body.limit !== undefined && typeof request.body.limit !== "number") {
          throw new ApiFailure("bad_request");
        }
      },
      schema: {
        body: ThreadSearchRequestSchema,
        response: {
          200: ThreadSearchSuccessEnvelopeSchema,
          400: ErrorEnvelopeSchema,
          401: ErrorEnvelopeSchema,
          403: ErrorEnvelopeSchema,
          404: ErrorEnvelopeSchema,
          413: ErrorEnvelopeSchema,
          415: ErrorEnvelopeSchema,
          429: ErrorEnvelopeSchema,
          500: ErrorEnvelopeSchema,
          503: ErrorEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      const auth = await authenticateDefaultTenant(request);
      if (
        auth.principal.kind === "integration" ||
        auth.principal.kind === "end_user" ||
        auth.principal.adminAccessToken !== undefined ||
        auth.tenant.tenant.kind !== "personal"
      ) {
        throw new ApiFailure("forbidden");
      }
      if (search === undefined) throw new ApiFailure("dependency_unavailable");

      const now = performance.now();
      if (now >= windowEndsAt) {
        counts.clear();
        windowEndsAt = now + windowMs;
      }
      const count = counts.get(auth.scope.userId);
      if ((count === undefined && counts.size >= 8_192) || (count ?? 0) >= 120) {
        reply.header("Retry-After", String(Math.ceil((windowEndsAt - now) / 1000)));
        throw new ApiFailure("rate_limited");
      }
      counts.set(auth.scope.userId, (count ?? 0) + 1);
      return success(
        request,
        await search.search(auth.scope, request.body.q.trim(), request.body.limit ?? 20),
      );
    },
  );
}
