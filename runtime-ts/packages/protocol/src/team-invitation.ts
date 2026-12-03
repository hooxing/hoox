import { type Static, Type } from "@sinclair/typebox";
import { successEnvelopeSchema } from "./envelopes.js";
import { IdSchema, IsoTimestampSchema } from "./schemas.js";
import { TeamInviteRoleSchema, TeamMemberDtoSchema, TeamSummaryDtoSchema } from "./team.js";

const strict = { additionalProperties: false } as const;
export const teamInvitationLifetimeHours = 168;
export const TeamInvitationTokenSchema = Type.String({
  pattern: "^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$",
});

export const TeamInvitationPathSchema = Type.Object(
  { teamId: IdSchema, inviteId: IdSchema },
  strict,
);
export type TeamInvitationPath = Static<typeof TeamInvitationPathSchema>;
export const CreateTeamLinkInvitationRequestSchema = Type.Object(
  { role: TeamInviteRoleSchema },
  strict,
);
export type CreateTeamLinkInvitationRequest = Static<typeof CreateTeamLinkInvitationRequestSchema>;

export const CreateTeamEmailInvitationRequestSchema = Type.Object(
  { email: Type.String({ minLength: 3, maxLength: 254 }), role: TeamInviteRoleSchema },
  strict,
);
export type CreateTeamEmailInvitationRequest = Static<
  typeof CreateTeamEmailInvitationRequestSchema
>;

const invitationProperties = {
  id: IdSchema,
  role: TeamInviteRoleSchema,
  createdAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
};
const unconsumedStatuses = [
  Type.Literal("active"),
  Type.Literal("expired"),
  Type.Literal("revoked"),
];

export const TeamLinkInvitationDtoSchema = Type.Object(
  {
    ...invitationProperties,
    kind: Type.Literal("link"),
    status: Type.Union(unconsumedStatuses),
  },
  strict,
);
export const TeamEmailInvitationDtoSchema = Type.Object(
  {
    ...invitationProperties,
    kind: Type.Literal("email"),
    status: Type.Union([...unconsumedStatuses, Type.Literal("accepted"), Type.Literal("ignored")]),
    maskedEmail: Type.String({ minLength: 1, maxLength: 254 }),
    deliveryStatus: Type.Union([
      Type.Literal("queued"),
      Type.Literal("sending"),
      Type.Literal("sent"),
      Type.Literal("failed"),
      Type.Literal("unknown"),
    ]),
  },
  strict,
);
export const TeamInvitationDtoSchema = Type.Union([
  TeamLinkInvitationDtoSchema,
  TeamEmailInvitationDtoSchema,
]);
export type TeamInvitationDto = Static<typeof TeamInvitationDtoSchema>;

export const CreateTeamLinkInvitationResultSchema = Type.Object(
  {
    invitation: TeamLinkInvitationDtoSchema,
    token: Type.Union([TeamInvitationTokenSchema, Type.Null()]),
  },
  strict,
);
export type CreateTeamLinkInvitationResult = Static<typeof CreateTeamLinkInvitationResultSchema>;
export const CreateTeamLinkInvitationSuccessEnvelopeSchema = successEnvelopeSchema(
  CreateTeamLinkInvitationResultSchema,
);
export const TeamEmailInvitationSuccessEnvelopeSchema = successEnvelopeSchema(
  TeamEmailInvitationDtoSchema,
);

const CursorSchema = Type.String({ minLength: 1, maxLength: 1024 });
export const TeamInvitationListQuerySchema = Type.Object(
  {
    cursor: Type.Optional(CursorSchema),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  },
  strict,
);
export type TeamInvitationListQuery = Static<typeof TeamInvitationListQuerySchema>;
export const TeamInvitationListSuccessEnvelopeSchema = successEnvelopeSchema(
  Type.Object(
    {
      items: Type.Array(TeamInvitationDtoSchema, { maxItems: 100 }),
      nextCursor: Type.Union([CursorSchema, Type.Null()]),
    },
    strict,
  ),
);
export const TeamInvitationRevokeSuccessEnvelopeSchema = successEnvelopeSchema(
  Type.Object({ revoked: Type.Literal(true) }, strict),
);

export const TeamInvitationProofSchema = Type.Union([
  Type.Object({ token: TeamInvitationTokenSchema }, strict),
  Type.Object({ inviteId: IdSchema }, strict),
]);
export type TeamInvitationProof = Static<typeof TeamInvitationProofSchema>;
export const IgnoreTeamEmailInvitationRequestSchema = Type.Object({ inviteId: IdSchema }, strict);
export type IgnoreTeamEmailInvitationRequest = Static<
  typeof IgnoreTeamEmailInvitationRequestSchema
>;
export const IgnoreTeamEmailInvitationSuccessEnvelopeSchema = successEnvelopeSchema(
  Type.Object({ ignored: Type.Literal(true) }, strict),
);

export const TeamInvitationPreviewDtoSchema = Type.Object(
  {
    teamDisplayName: TeamSummaryDtoSchema.properties.displayName,
    inviterDisplayName: Type.Union([Type.String({ minLength: 1, maxLength: 200 }), Type.Null()]),
    role: TeamInviteRoleSchema,
    expiresAt: IsoTimestampSchema,
    status: Type.Union([
      Type.Literal("can_accept"),
      Type.Literal("already_member"),
      Type.Literal("team_full"),
    ]),
  },
  strict,
);
export type TeamInvitationPreviewDto = Static<typeof TeamInvitationPreviewDtoSchema>;
export const TeamInvitationPreviewSuccessEnvelopeSchema = successEnvelopeSchema(
  TeamInvitationPreviewDtoSchema,
);
export const PendingTeamEmailInvitationDtoSchema = Type.Object(
  {
    ...TeamInvitationPreviewDtoSchema.properties,
    id: IdSchema,
  },
  strict,
);
export type PendingTeamEmailInvitationDto = Static<typeof PendingTeamEmailInvitationDtoSchema>;
export const PendingTeamEmailInvitationListSuccessEnvelopeSchema = successEnvelopeSchema(
  Type.Object(
    {
      items: Type.Array(PendingTeamEmailInvitationDtoSchema, { maxItems: 100 }),
      nextCursor: Type.Union([CursorSchema, Type.Null()]),
    },
    strict,
  ),
);

export const AcceptTeamInvitationResultSchema = Type.Object(
  {
    team: TeamSummaryDtoSchema,
    membership: TeamMemberDtoSchema,
  },
  strict,
);
export type AcceptTeamInvitationResult = Static<typeof AcceptTeamInvitationResultSchema>;
export const AcceptTeamInvitationSuccessEnvelopeSchema = successEnvelopeSchema(
  AcceptTeamInvitationResultSchema,
);
