import { createSuccessEnvelope } from "@hoox/protocol";
import { createRequestHeaderGuards } from "@hoox/process-runtime";
import type { FastifyRequest } from "fastify";
import { ApiFailure } from "./service.js";

const requestHeaderGuards = createRequestHeaderGuards({
  badRequest: () => {
    throw new ApiFailure("bad_request");
  },
  unsupportedMediaType: () => {
    throw new ApiFailure("unsupported_media_type");
  },
  strictJsonContentType: true,
});
export function singleHeader(request: FastifyRequest, name: string): string | undefined {
  return requestHeaderGuards.singleHeader(request, name);
}

export function requireIdempotencyKey(request: FastifyRequest): string {
  return requestHeaderGuards.requireIdempotencyKey(request);
}

export function requestId(request: FastifyRequest): string {
  return String(request.id);
}

export function requireJsonContentType(request: FastifyRequest): void {
  requestHeaderGuards.requireJson(request);
}

export function success<T>(request: FastifyRequest, data: T) {
  return createSuccessEnvelope(requestId(request), data);
}
