import {
  InvalidRequestHeaderError,
  requireIdempotencyKey as requireSharedIdempotencyKey,
} from "@hoox/process-runtime";
import type { FastifyRequest } from "fastify";
import { ApiFailure } from "./service.js";

export function requestId(request: FastifyRequest): string {
  return String(request.id);
}

export function requireIdempotencyKey(request: FastifyRequest): string {
  try {
    return requireSharedIdempotencyKey(request);
  } catch (error) {
    if (error instanceof InvalidRequestHeaderError) throw new ApiFailure("bad_request");
    throw error;
  }
}

export function requireJsonContentType(request: FastifyRequest): void {
  const value = request.headers["content-type"];
  if (
    typeof value !== "string" ||
    value.split(";", 1)[0]?.trim().toLowerCase() !== "application/json"
  ) {
    throw new ApiFailure("unsupported_media_type");
  }
}

export function success<T>(request: FastifyRequest, data: T) {
  return { version: "v1" as const, requestId: requestId(request), data };
}
