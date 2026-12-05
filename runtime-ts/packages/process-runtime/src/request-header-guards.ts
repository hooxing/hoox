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
  readonly badRequest: () => never;
  readonly unsupportedMediaType: () => never;
  readonly authorizationSpecialCase?: boolean;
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
          if (error instanceof InvalidRequestHeaderError) return badRequest();
          throw error;
        }
      }
      const values = headerValues(request, name);
      if (values.length > 1) return badRequest();
      return values[0];
    },
    requireIdempotencyKey(request: RequestHeaders): string {
      try {
        return requireSharedIdempotencyKey(request);
      } catch (error) {
        if (error instanceof InvalidRequestHeaderError) return badRequest();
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
