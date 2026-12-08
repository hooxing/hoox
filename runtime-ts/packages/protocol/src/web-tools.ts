import { type Static, Type } from "@sinclair/typebox";
import { successEnvelopeSchema } from "./envelopes.js";

export const WEB_TOOL_NAMES = ["web_search", "web_fetch"] as const;
export const WEB_PROVIDERS = ["deepseek", "baidu", "tavily"] as const;
export const WEB_DEFAULT_RESULT_COUNT = 5;
export const WEB_MAX_RESULT_COUNT = 10;

const strict = { additionalProperties: false } as const;
const fetchProvider = Type.Union([Type.Literal("deepseek"), Type.Literal("tavily")]);
const searchProvider = Type.Union([fetchProvider, Type.Literal("baidu")]);
export type WebFetchProvider = Static<typeof fetchProvider>;
export type WebProvider = Static<typeof searchProvider>;
const apiKey = Type.String({ pattern: "^[!-~]{1,4096}$", maxLength: 4096 });
const resultCount = Type.Integer({ minimum: 1, maximum: WEB_MAX_RESULT_COUNT });
const configuration = {
  enabled: Type.Boolean(),
  searchProvider: Type.Union([searchProvider, Type.Null()]),
  fetchProvider: Type.Union([fetchProvider, Type.Null()]),
};
const webToolsConfiguration = Type.Object(
  {
    ...configuration,
    defaultResultCount: resultCount,
    configuredProviders: Type.Object(
      { deepseek: Type.Boolean(), baidu: Type.Boolean(), tavily: Type.Boolean() },
      strict,
    ),
  },
  strict,
);
export type WebToolsConfiguration = Static<typeof webToolsConfiguration>;
export const WebToolsConfigurationEnvelopeSchema = successEnvelopeSchema(webToolsConfiguration);

const keyUpdate = Type.Optional(Type.Union([apiKey, Type.Null()]));
export const SaveWebToolsConfigurationSchema = Type.Object(
  {
    ...configuration,
    defaultResultCount: Type.Optional(resultCount),
    apiKeys: Type.Optional(
      Type.Object({ deepseek: keyUpdate, baidu: keyUpdate, tavily: keyUpdate }, strict),
    ),
  },
  strict,
);
export type SaveWebToolsConfiguration = Static<typeof SaveWebToolsConfigurationSchema>;

export const TestWebProviderSchema = Type.Union([
  Type.Object(
    { operation: Type.Literal("search"), provider: searchProvider, apiKey: Type.Optional(apiKey) },
    strict,
  ),
  Type.Object(
    { operation: Type.Literal("fetch"), provider: fetchProvider, apiKey: Type.Optional(apiKey) },
    strict,
  ),
]);
export type TestWebProvider = Static<typeof TestWebProviderSchema>;

export const TestWebProviderEnvelopeSchema = successEnvelopeSchema(
  Type.Union([
    Type.Object({ ok: Type.Literal(true) }, strict),
    Type.Object(
      {
        ok: Type.Literal(false),
        code: Type.Union([
          Type.Literal("KEY_MISSING"),
          Type.Literal("UPSTREAM_HTTP"),
          Type.Literal("UPSTREAM_NETWORK"),
          Type.Literal("UPSTREAM_TIMEOUT"),
          Type.Literal("INVALID_RESPONSE"),
        ]),
        upstreamStatus: Type.Optional(Type.Integer()),
        message: Type.String(),
      },
      strict,
    ),
  ]),
);
