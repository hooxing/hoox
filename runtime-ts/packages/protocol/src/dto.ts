import { type Static, Type } from "@sinclair/typebox";
import { IdSchema, IsoTimestampSchema, RunStatusSchema } from "./schemas.js";

const strict = { additionalProperties: false } as const;

export const ThreadDtoSchema = Type.Object(
  {
    id: IdSchema,
    tenantId: IdSchema,
    createdByUserId: IdSchema,
    agentDefinitionId: Type.Optional(IdSchema),
    title: Type.String({ minLength: 1, maxLength: 200 }),
    status: Type.Union([Type.Literal("active"), Type.Literal("archived")]),
    hasActiveRun: Type.Optional(Type.Boolean()),
    createdAt: IsoTimestampSchema,
    updatedAt: IsoTimestampSchema,
  },
  { ...strict, $id: "v1.ThreadDto" },
);
export type ThreadDto = Static<typeof ThreadDtoSchema>;

export const RunDtoSchema = Type.Object(
  {
    id: IdSchema,
    tenantId: IdSchema,
    threadId: IdSchema,
    status: RunStatusSchema,
    createdAt: IsoTimestampSchema,
    updatedAt: IsoTimestampSchema,
  },
  { ...strict, $id: "v1.RunDto" },
);
export type RunDto = Static<typeof RunDtoSchema>;

export const ArtifactDtoSchema = Type.Object(
  {
    id: IdSchema,
    tenantId: IdSchema,
    threadId: IdSchema,
    runId: IdSchema,
    resourceVersionId: IdSchema,
    replacesArtifactId: Type.Optional(IdSchema),
    name: Type.String({ minLength: 1, maxLength: 255 }),
    mediaType: Type.Optional(Type.String({ minLength: 1, maxLength: 255 })),
    sizeBytes: Type.Optional(Type.Integer({ minimum: 0 })),
    status: Type.Union([
      Type.Literal("publishing"),
      Type.Literal("published"),
      Type.Literal("failed"),
    ]),
    createdAt: IsoTimestampSchema,
    updatedAt: IsoTimestampSchema,
  },
  { ...strict, $id: "v1.ArtifactDto" },
);
