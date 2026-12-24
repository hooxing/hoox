import { type Static, Type } from "@sinclair/typebox";
import { successEnvelopeSchema } from "./envelopes.js";
import { IdSchema, IsoTimestampSchema } from "./schemas.js";
import { maxThreadSearchTerms } from "./thread-search-terms.js";

const strict = { additionalProperties: false } as const;
const maxResults = 50;

// POST /v1/user-app/threads/search。搜索词放在 JSON 正文中，避免进入 URL 访问日志。
export const ThreadSearchRequestSchema = Type.Object(
  {
    q: Type.String({
      minLength: 1,
      maxLength: 120,
      pattern: "^[^\\u0000]*[^\\s\\u0000][^\\u0000]*$",
    }),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: maxResults, default: 20 })),
  },
  strict,
);
export type ThreadSearchRequest = Static<typeof ThreadSearchRequestSchema>;

// 起止位置采用 UTF-16 代码单元，左闭右开，可直接用于 String.slice。
const HighlightSchema = Type.Object(
  { start: Type.Integer({ minimum: 0 }), end: Type.Integer({ minimum: 1 }) },
  strict,
);

// 仅多词搜索返回：按位置排序、互不重叠，首项与对应的单个高亮字段相同。
const HighlightsSchema = Type.Array(HighlightSchema, {
  minItems: 1,
  maxItems: maxThreadSearchTerms,
});

const ThreadSearchResultSchema = Type.Object(
  {
    threadId: IdSchema,
    space: Type.Union([
      Type.Object({ kind: Type.Literal("personal") }, strict),
      Type.Object(
        {
          kind: Type.Literal("team"),
          teamId: IdSchema,
          displayName: Type.String({ minLength: 1, maxLength: 200 }),
        },
        strict,
      ),
    ]),
    title: Type.String({ minLength: 1, maxLength: 200 }),
    titleHighlight: Type.Optional(HighlightSchema),
    titleHighlights: Type.Optional(HighlightsSchema),
    updatedAt: IsoTimestampSchema,
    hasActiveRun: Type.Boolean(),
    // 标题单独命中时省略 message。已落入上下文的消息优先按 sequence 定位。
    message: Type.Optional(
      Type.Object(
        {
          excerpt: Type.String({ minLength: 1, maxLength: 240 }),
          highlight: HighlightSchema,
          highlights: Type.Optional(HighlightsSchema),
          anchor: Type.Object(
            {
              runId: IdSchema,
              sequence: Type.Optional(
                Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
              ),
              receiptId: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
            },
            strict,
          ),
        },
        strict,
      ),
    ),
  },
  strict,
);

const ThreadSearchResponseSchema = Type.Object(
  {
    items: Type.Array(ThreadSearchResultSchema, { maxItems: maxResults }),
    hasMore: Type.Boolean(),
  },
  strict,
);
export type ThreadSearchResult = Static<typeof ThreadSearchResultSchema>;
export type ThreadSearchResponse = Static<typeof ThreadSearchResponseSchema>;
export const ThreadSearchSuccessEnvelopeSchema = successEnvelopeSchema(ThreadSearchResponseSchema);
