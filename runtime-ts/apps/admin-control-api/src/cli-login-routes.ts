import {
  AdminAccessTokenQuotaError,
  isAdminAccessToken,
  type PgAdminAccessTokenRepository,
} from "@hoox/persistence/admin";
import {
  adminCliLogin,
  CLI_DELEGATED_SCOPES,
  createSuccessEnvelope,
  ErrorEnvelopeSchema,
} from "@hoox/protocol";
import type { Static } from "@sinclair/typebox";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { AdminControlApiFailure } from "./admin-control-api-failure.js";

export function registerCliLoginRoutes(
  app: FastifyInstance,
  repository: Pick<
    PgAdminAccessTokenRepository,
    | "startCliLogin"
    | "readCliLogin"
    | "approveCliLogin"
    | "redeemCliLogin"
    | "revokeSelf"
    | "personalWorkspace"
  >,
  requireAdministrator: (request: FastifyRequest) => Promise<string>,
  requireJson: (request: FastifyRequest) => void,
  adminWebUrl = "/admin/",
) {
  const { base, start, started, inspect, inspected, approve, approved, redeem, redeemed, revoked } =
    adminCliLogin;
  const wrap = (request: FastifyRequest, data: unknown) =>
    createSuccessEnvelope(String(request.id), data);
  const json = async (request: FastifyRequest) => requireJson(request);

  app.post<{ Body: Static<typeof start> }>(
    `${base}/start`,
    {
      preValidation: json,
      bodyLimit: 1024,
      schema: { body: start, response: { 200: started, 409: ErrorEnvelopeSchema } },
    },
    async (request) => {
      if (!request.body.name.trim()) throw new AdminControlApiFailure("bad_request");
      try {
        const data = await repository.startCliLogin(request.body.proofHash, request.body.name);
        return wrap(request, {
          ...data,
          authorizationUrl: `${adminWebUrl}access-tokens?cli-code=${data.code}`,
        });
      } catch (error) {
        if (error instanceof AdminAccessTokenQuotaError)
          throw new AdminControlApiFailure("conflict");
        throw error;
      }
    },
  );
  app.post<{ Body: Static<typeof inspect> }>(
    `${base}/inspect`,
    {
      preValidation: json,
      bodyLimit: 1024,
      schema: { body: inspect, response: { 200: inspected } },
    },
    async (request) => {
      const actor = await requireAdministrator(request);
      const data = await repository.readCliLogin(request.body.code);
      if (!data) throw new AdminControlApiFailure("not_found");
      const workspaceId = await repository.personalWorkspace(actor);
      return wrap(request, {
        ...data,
        ...(workspaceId === undefined
          ? {}
          : { workspaceId, delegatedScopes: CLI_DELEGATED_SCOPES }),
      });
    },
  );
  app.post<{ Body: Static<typeof approve> }>(
    `${base}/approve`,
    {
      preValidation: json,
      bodyLimit: 1024,
      schema: { body: approve, response: { 200: approved } },
    },
    async (request) => {
      const actor = await requireAdministrator(request);
      if (
        !(await repository.approveCliLogin(
          actor,
          request.body.code,
          request.body.writeAccess,
          request.body.workspaceId,
          request.body.delegatedScopes,
        ))
      )
        throw new AdminControlApiFailure("not_found");
      return wrap(request, { authorized: true });
    },
  );
  app.post<{ Body: Static<typeof redeem> }>(
    `${base}/redeem`,
    {
      preValidation: json,
      bodyLimit: 1024,
      schema: { body: redeem, response: { 200: redeemed, 409: ErrorEnvelopeSchema } },
    },
    async (request) => {
      return wrap(request, await repository.redeemCliLogin(request.body.token));
    },
  );
  app.post(
    `${base}/revoke`,
    {
      bodyLimit: 1024,
      schema: { response: { 200: revoked, 401: ErrorEnvelopeSchema } },
    },
    async (request) => {
      const token = /^Bearer (\S+)$/u.exec(request.headers.authorization ?? "")?.[1];
      if (token === undefined || !isAdminAccessToken(token))
        throw new AdminControlApiFailure("unauthorized");
      return wrap(request, {
        status: await repository.revokeSelf(token, `POST ${base}/revoke`),
      });
    },
  );
}
