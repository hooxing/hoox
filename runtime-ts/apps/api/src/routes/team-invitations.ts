import type { TeamInvitationPort, TeamInvitationResult } from "@hoox/persistence/postgres";
import {
  AcceptTeamInvitationSuccessEnvelopeSchema,
  type CreateTeamEmailInvitationRequest,
  CreateTeamEmailInvitationRequestSchema,
  type CreateTeamLinkInvitationRequest,
  CreateTeamLinkInvitationRequestSchema,
  CreateTeamLinkInvitationSuccessEnvelopeSchema,
  ErrorEnvelopeSchema,
  type IgnoreTeamEmailInvitationRequest,
  IgnoreTeamEmailInvitationRequestSchema,
  IgnoreTeamEmailInvitationSuccessEnvelopeSchema,
  PendingTeamEmailInvitationListSuccessEnvelopeSchema,
  TeamEmailInvitationSuccessEnvelopeSchema,
  type TeamInvitationListQuery,
  TeamInvitationListQuerySchema,
  TeamInvitationListSuccessEnvelopeSchema,
  type TeamInvitationPath,
  TeamInvitationPathSchema,
  TeamInvitationPreviewSuccessEnvelopeSchema,
  type TeamInvitationProof,
  TeamInvitationProofSchema,
  TeamInvitationRevokeSuccessEnvelopeSchema,
  type TeamPath,
  TeamPathSchema,
} from "@hoox/protocol";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ApiDependencies } from "../dependencies.js";
import { requireIdempotencyKey, requireJsonContentType, success } from "../http.js";
import {
  type AuthenticateSelectedTenant,
  type IdentifyHumanRequest,
  requireTeamScope,
} from "../request-auth.js";
import { ApiFailure } from "../service.js";

const errors = {
  400: ErrorEnvelopeSchema,
  401: ErrorEnvelopeSchema,
  403: ErrorEnvelopeSchema,
  404: ErrorEnvelopeSchema,
  409: ErrorEnvelopeSchema,
  410: ErrorEnvelopeSchema,
  415: ErrorEnvelopeSchema,
  429: ErrorEnvelopeSchema,
  500: ErrorEnvelopeSchema,
  503: ErrorEnvelopeSchema,
};

function invitationValue<T>(result: TeamInvitationResult<T>): T {
  if (result.outcome === "succeeded") return result.value;
  throw new ApiFailure(result.outcome);
}

function privateResponse(reply: FastifyReply) {
  reply.header("cache-control", "no-store");
  reply.header("referrer-policy", "no-referrer");
}

function limitSource() {
  let window = 0;
  const counts = new Map<string, number>();
  return (source: string) => {
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== window) {
      counts.clear();
      window = minute;
    }
    const count = counts.get(source);
    if (count === undefined && counts.size >= 8192) throw new ApiFailure("rate_limited");
    if ((count ?? 0) >= 180) throw new ApiFailure("rate_limited");
    counts.set(source, (count ?? 0) + 1);
  };
}

export function registerTeamInvitationRoutes(
  app: FastifyInstance,
  repository: TeamInvitationPort | undefined,
  authenticateTeam: AuthenticateSelectedTenant,
  identifyHuman: IdentifyHumanRequest,
  mail: ApiDependencies["teamEmailInvitations"] = undefined,
) {
  if (repository === undefined) return;
  const limit = limitSource();
  const onRequest = async (_request: unknown, reply: FastifyReply) => privateResponse(reply);
  app.post<{ Params: TeamPath; Body: CreateTeamLinkInvitationRequest }>(
    "/v1/teams/:teamId/invitations",
    {
      onRequest,
      preValidation: async (request) => requireJsonContentType(request),
      schema: {
        params: TeamPathSchema,
        body: CreateTeamLinkInvitationRequestSchema,
        response: {
          ...errors,
          200: CreateTeamLinkInvitationSuccessEnvelopeSchema,
          201: CreateTeamLinkInvitationSuccessEnvelopeSchema,
        },
      },
    },
    async (request, reply) => {
      limit(request.ip);
      const auth = await authenticateTeam(request, request.params.teamId);
      requireTeamScope(auth, request.params.teamId);
      const result = await repository.createLink({
        scope: auth.scope,
        role: request.body.role,
        commandId: requireIdempotencyKey(request),
      });
      if (result.outcome === "replayed") return success(request, result.value);
      const value = invitationValue(result);
      reply.code(201);
      return success(request, value);
    },
  );
  app.get<{ Params: TeamPath; Querystring: TeamInvitationListQuery }>(
    "/v1/teams/:teamId/invitations",
    {
      onRequest,
      schema: {
        params: TeamPathSchema,
        querystring: TeamInvitationListQuerySchema,
        response: { ...errors, 200: TeamInvitationListSuccessEnvelopeSchema },
      },
    },
    async (request) => {
      const auth = await authenticateTeam(request, request.params.teamId);
      requireTeamScope(auth, request.params.teamId);
      return success(
        request,
        invitationValue(await repository.list({ scope: auth.scope, query: request.query })),
      );
    },
  );
  app.delete<{ Params: TeamInvitationPath }>(
    "/v1/teams/:teamId/invitations/:inviteId",
    {
      onRequest,
      schema: {
        params: TeamInvitationPathSchema,
        response: { ...errors, 200: TeamInvitationRevokeSuccessEnvelopeSchema },
      },
    },
    async (request) => {
      const auth = await authenticateTeam(request, request.params.teamId);
      requireTeamScope(auth, request.params.teamId);
      return success(
        request,
        invitationValue(
          await repository.revoke({ scope: auth.scope, invitationId: request.params.inviteId }),
        ),
      );
    },
  );
  app.post<{ Body: TeamInvitationProof }>(
    "/v1/team-invitations/preview",
    {
      onRequest,
      preValidation: async (request) => requireJsonContentType(request),
      schema: {
        body: TeamInvitationProofSchema,
        response: { ...errors, 200: TeamInvitationPreviewSuccessEnvelopeSchema },
      },
    },
    async (request) => {
      limit(request.ip);
      const actorUserId = await identifyHuman(request);
      return success(
        request,
        invitationValue(await repository.preview({ actorUserId, proof: request.body })),
      );
    },
  );
  app.post<{ Body: TeamInvitationProof }>(
    "/v1/team-invitations/accept",
    {
      onRequest,
      preValidation: async (request) => requireJsonContentType(request),
      schema: {
        body: TeamInvitationProofSchema,
        response: { ...errors, 200: AcceptTeamInvitationSuccessEnvelopeSchema },
      },
    },
    async (request) => {
      limit(request.ip);
      const actorUserId = await identifyHuman(request);
      return success(
        request,
        invitationValue(await repository.accept({ actorUserId, proof: request.body })),
      );
    },
  );
  if (mail === undefined) return;
  app.post<{ Params: TeamPath; Body: CreateTeamEmailInvitationRequest }>(
    "/v1/teams/:teamId/email-invitations",
    {
      onRequest,
      preValidation: async (request) => requireJsonContentType(request),
      schema: {
        params: TeamPathSchema,
        body: CreateTeamEmailInvitationRequestSchema,
        response: { ...errors, 202: TeamEmailInvitationSuccessEnvelopeSchema },
      },
    },
    async (request, reply) => {
      limit(request.ip);
      const auth = await authenticateTeam(request, request.params.teamId);
      requireTeamScope(auth, request.params.teamId);
      const commandId = requireIdempotencyKey(request);
      if (!(await mail.configured())) throw new ApiFailure("team_email_invites_unavailable");
      const invitation = invitationValue(
        await mail.repository.createEmail({ scope: auth.scope, commandId, ...request.body }),
      );
      return reply.code(202).send(success(request, invitation));
    },
  );
  app.post<{ Params: TeamInvitationPath }>(
    "/v1/teams/:teamId/email-invitations/:inviteId/resend",
    {
      onRequest,
      schema: {
        params: TeamInvitationPathSchema,
        response: { ...errors, 202: TeamEmailInvitationSuccessEnvelopeSchema },
      },
    },
    async (request, reply) => {
      limit(request.ip);
      const auth = await authenticateTeam(request, request.params.teamId);
      requireTeamScope(auth, request.params.teamId);
      const commandId = requireIdempotencyKey(request);
      if (request.body !== undefined) throw new ApiFailure("bad_request");
      if (!(await mail.configured())) throw new ApiFailure("team_email_invites_unavailable");
      const invitation = invitationValue(
        await mail.repository.resendEmail({
          scope: auth.scope,
          commandId,
          invitationId: request.params.inviteId,
        }),
      );
      return reply.code(202).send(success(request, invitation));
    },
  );
  app.get<{ Querystring: TeamInvitationListQuery }>(
    "/v1/me/team-invitations",
    {
      onRequest,
      schema: {
        querystring: TeamInvitationListQuerySchema,
        response: { ...errors, 200: PendingTeamEmailInvitationListSuccessEnvelopeSchema },
      },
    },
    async (request) => {
      limit(request.ip);
      const actorUserId = await identifyHuman(request);
      return success(
        request,
        invitationValue(
          await mail.repository.listPendingEmail({ actorUserId, query: request.query }),
        ),
      );
    },
  );
  app.post<{ Body: IgnoreTeamEmailInvitationRequest }>(
    "/v1/team-invitations/ignore",
    {
      onRequest,
      preValidation: async (request) => requireJsonContentType(request),
      schema: {
        body: IgnoreTeamEmailInvitationRequestSchema,
        response: { ...errors, 200: IgnoreTeamEmailInvitationSuccessEnvelopeSchema },
      },
    },
    async (request) => {
      limit(request.ip);
      const actorUserId = await identifyHuman(request);
      return success(
        request,
        invitationValue(
          await mail.repository.ignoreEmail({ actorUserId, invitationId: request.body.inviteId }),
        ),
      );
    },
  );
}
