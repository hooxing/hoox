import {
  authorizationHeader,
  headerValues,
  InvalidRequestHeaderError,
  requireIdempotencyKey as requireSharedIdempotencyKey,
} from "./http-headers.js";

interface RequestHeaders {
  readonly raw: { readonly rawHeaders?: readonly string[] };
  readonly headers: Readonly<Record<string, unknown>>;
}

export interface RequestHeaderGuardOptions {
  readonly badRequest: (headerName: string) => never;
  readonly unsupportedMediaType: () => never;
  readonly authorizationSpecialCase?: boolean;
  // API 旧实现先确认值为字符串；其他调用方保留直接 split 的失败语义。
  readonly strictJsonContentType?: boolean;
}

export function createRequestHeaderGuards({
  badRequest,
  unsupportedMediaType,
  authorizationSpecialCase = false,
  strictJsonContentType = false,
}: RequestHeaderGuardOptions) {
  return {
    singleHeader(request: RequestHeaders, name: string): string | undefined {
      if (authorizationSpecialCase && name === "authorization") {
        try {
          return authorizationHeader(request);
        } catch (error) {
          if (error instanceof InvalidRequestHeaderError) return badRequest(name);
          throw error;
        }
      }
      const values = headerValues(request, name.toLowerCase());
      if (values.length > 1) return badRequest(name);
      return values[0];
    },
    requireIdempotencyKey(request: RequestHeaders): string {
      try {
        return requireSharedIdempotencyKey(request);
      } catch (error) {
        if (error instanceof InvalidRequestHeaderError) return badRequest("Idempotency-Key");
        throw error;
      }
    },
    requireJson(request: RequestHeaders): void {
      const value = request.headers["content-type"];
      const type = strictJsonContentType
        ? typeof value === "string"
          ? value.split(";", 1)[0]?.trim().toLowerCase()
          : undefined
        : value === undefined
          ? undefined
          : (value as string).split(";", 1)[0]?.trim().toLowerCase();
      if (type !== "application/json") unsupportedMediaType();
    },
  };
}
