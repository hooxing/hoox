import { type Static, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  ModelProviderConfigurationDtoSchema,
  MemoryProviderConfigurationDtoSchema,
  RuntimeSettingsConfigurationDtoSchema,
} from "./admin-control.js";
import { SandboxRoutingDtoSchema, SandboxProfileDtoSchema } from "./sandbox-control.js";
import { SaveWebToolsConfigurationSchema } from "./web-tools.js";
import { successEnvelopeSchema } from "./envelopes.js";

const strict = { additionalProperties: false } as const;
export const RUNTIME_CONFIG_MAX_BYTES = 4 * 1024 * 1024;
const file = Type.String({ minLength: 1, maxLength: RUNTIME_CONFIG_MAX_BYTES });
const token = Type.String({ pattern: "^[a-f0-9]{64}$" });
export const RuntimeConfigFileSchema = Type.Object({ file }, strict);
export const RuntimeConfigImportSchema = Type.Object({ file, token }, strict);
export type RuntimeConfigImport = Static<typeof RuntimeConfigImportSchema>;
export const RuntimeConfigExportEnvelope = successEnvelopeSchema(RuntimeConfigFileSchema);

export const RUNTIME_CREDENTIAL_KINDS = [
  "model",
  "title",
  "memory",
  "cube",
  "e2b",
  "tencent-ags",
  "aliyun",
  "deepseek",
  "baidu",
  "tavily",
] as const;
const entry = Type.Object(
  {
    kind: Type.Union([
      ...RUNTIME_CREDENTIAL_KINDS.map((kind) => Type.Literal(kind)),
      Type.Literal("settings"),
      Type.Literal("routing"),
      Type.Literal("web"),
    ]),
    change: Type.Union([
      Type.Literal("add"),
      Type.Literal("modify"),
      Type.Literal("same"),
      Type.Literal("credential"),
    ]),
    name: Type.Optional(Type.String()),
    models: Type.Optional(Type.Integer()),
    concurrency: Type.Optional(
      Type.Object({ worker: Type.Integer(), user: Type.Integer() }, strict),
    ),
    weighted: Type.Optional(Type.Boolean()),
    weight: Type.Optional(Type.Integer()),
    web: Type.Optional(
      Type.Pick(
        SaveWebToolsConfigurationSchema,
        ["enabled", "searchProvider", "fetchProvider"],
        strict,
      ),
    ),
  },
  strict,
);
const result = Type.Object(
  {
    status: Type.Union([
      Type.Literal("ready"),
      Type.Literal("applied"),
      Type.Literal("keyMismatch"),
      Type.Literal("invalid"),
      Type.Literal("version"),
    ]),
    items: Type.Array(entry),
    token: Type.Optional(token),
  },
  strict,
);
export type RuntimeConfigPreview = Static<typeof result>;
export const RuntimeConfigPreviewEnvelope = successEnvelopeSchema(result);

const managedKey = Type.String({ minLength: 1, maxLength: 8192 });
const model = Type.Object(
  { configuration: ModelProviderConfigurationDtoSchema, apiKey: managedKey },
  strict,
);
const runtimeConfig = Type.Object(
  {
    model: Type.Optional(model),
    title: Type.Optional(model),
    memory: Type.Optional(
      Type.Object(
        { configuration: MemoryProviderConfigurationDtoSchema, apiKey: Type.Optional(managedKey) },
        strict,
      ),
    ),
    settings: Type.Optional(RuntimeSettingsConfigurationDtoSchema),
    profiles: Type.Array(
      Type.Object(
        {
          configuration: SandboxProfileDtoSchema,
          apiKey: Type.Optional(Type.String({ minLength: 1, maxLength: 16384 })),
        },
        strict,
      ),
      { maxItems: 4 },
    ),
    routing: Type.Optional(SandboxRoutingDtoSchema),
    web: Type.Optional(SaveWebToolsConfigurationSchema),
  },
  strict,
);

export function isRuntimeConfigContent(value: unknown): value is Static<typeof runtimeConfig> {
  return Value.Check(runtimeConfig, value);
}
