import type { ApiKeyScope, UserId } from "@hoox/domain";
import { isExternalEndUserId } from "@hoox/identity";
import type { TenantScope } from "@hoox/persistence/postgres";
import {
  authorizationHeader,
  headerValues,
  InvalidRequestHeaderError,
} from "@hoox/process-runtime";
import type { FastifyRequest } from "fastify";
import { requestId } from "./http.js";
import type { TenantSelector } from "./ports.js";
import { ApiFailure, type ApiService, type AuthContext } from "./service.js";

export type AuthenticateRequest = (
  request: FastifyRequest,
  requiredScope?: ApiKeyScope,
) => Promise<AuthContext>;
export type AuthenticateSelectedTenant = (
  request: FastifyRequest,
  selectedTenantId: string,
  requiredScope?: ApiKeyScope,
) => Promise<AuthContext>;

export type AuthenticateRunEventPage = (request: FastifyRequest) => Promise<TenantScope>;
export type TryAuthenticateExistingRunEventEndUser = (
  request: FastifyRequest,
) => Promise<TenantScope | undefined>;

export type IdentifyHumanRequest = (request: FastifyRequest) => Promise<UserId>;

export function createRequestAuthentication(
  service: Pick<
    ApiService,
    | "authenticate"
    | "authenticateRunEventPage"
    | "tryAuthenticateExistingRunEventEndUser"
    | "identifyHuman"
  >,
): {
  authenticate: AuthenticateRequest;
  authenticateDefaultTenant: AuthenticateRequest;
  identifyHuman: IdentifyHumanRequest;
  authenticateSelectedTenant: AuthenticateSelectedTenant;
  authenticateRunEventPage: AuthenticateRunEventPage;
  tryAuthenticateExistingRunEventEndUser: TryAuthenticateExistingRunEventEndUser;
} {
  const enforceCredentialBoundary = (
    auth: AuthContext,
    requiredScope?: ApiKeyScope,
  ): AuthContext => {
    if (
      auth.apiKey !== undefined &&
      (requiredScope === undefined || !auth.apiKey.scopes.includes(requiredScope))
    ) {
      throw requiredScope === undefined
        ? new ApiFailure("forbidden")
        : ApiFailure.missingScope(requiredScope);
    }
    return auth;
  };
  const authenticateInTenant = async (
    request: FastifyRequest,
    tenant: TenantSelector | undefined,
    requiredScope?: ApiKeyScope,
  ) =>
    enforceCredentialBoundary(
      await service.authenticate(authorization(request), requestId(request), tenant, {
        endUserId: endUserId(request),
        requiredScope,
      }),
      requiredScope,
    );
  const authenticate: AuthenticateRequest = (request, requiredScope) =>
    authenticateInTenant(request, tenantSelector(request), requiredScope);
  const authenticateDefaultTenant: AuthenticateRequest = (request, requiredScope) =>
    authenticateInTenant(request, undefined, requiredScope);
  const authenticateSelectedTenant: AuthenticateSelectedTenant = (
    request,
    selectedTenantId,
    requiredScope,
  ) => authenticateInTenant(request, { kind: "selected", value: selectedTenantId }, requiredScope);
  const identifyHuman: IdentifyHumanRequest = (request) =>
    service.identifyHuman(authorization(request), requestId(request));
  const authenticateRunEventPage: AuthenticateRunEventPage = (request) =>
    service.authenticateRunEventPage(
      authorization(request),
      requestId(request),
      tenantSelector(request),
      endUserId(request),
    );
  const tryAuthenticateExistingRunEventEndUser: TryAuthenticateExistingRunEventEndUser = (
    request,
  ) =>
    service.tryAuthenticateExistingRunEventEndUser(
      authorization(request),
      tenantSelector(request),
      endUserId(request),
    );
  return {
    authenticate,
    authenticateDefaultTenant,
    authenticateSelectedTenant,
    authenticateRunEventPage,
    tryAuthenticateExistingRunEventEndUser,
    identifyHuman,
  };
}

function endUserId(request: FastifyRequest): string | undefined {
  const values = headerValues(request, "hoox-end-user");
  const [value] = values;
  if (values.length > 1 || (value !== undefined && !isExternalEndUserId(value))) {
    throw new ApiFailure("bad_request", "请提供有效且唯一的 Hoox-End-User 请求头");
  }
  return value;
}

export function authorization(request: FastifyRequest): string | undefined {
  try {
    return authorizationHeader(request);
  } catch (error) {
    if (error instanceof InvalidRequestHeaderError) {
      throw new ApiFailure("bad_request", "请提供唯一的 Authorization 请求头");
    }
    throw error;
  }
}

function tenantSelector(request: FastifyRequest): TenantSelector {
  const values = headerValues(request, "x-tenant-id");
  if (values.length === 0) return Object.freeze({ kind: "absent" });
  if (values.length !== 1 || values[0] === undefined) return Object.freeze({ kind: "invalid" });
  return Object.freeze({ kind: "selected", value: values[0] });
}

export function requireTeamScope(
  auth: Readonly<{
    scope: Readonly<{ tenantId: string }>;
    tenant: Readonly<{ tenant: Readonly<{ kind: "personal" | "team" }> }>;
  }>,
  teamId: string,
): void {
  if (auth.tenant.tenant.kind !== "team" || auth.scope.tenantId !== teamId) {
    throw new ApiFailure("not_found");
  }
}
