import { createHash, randomBytes } from "node:crypto";
import type { ApiKeyScope, TenantId, UserId } from "@hoox/domain";

export type AuthPrincipalKind = "human" | "integration" | "end_user";

export const API_KEY_PREFIX = "hoox_sk_";
const secretBytes = 32;
const bearerPattern = /^hoox_sk_[A-Za-z0-9_-]{43}$/u;

export interface ApiKeyPrincipal {
  readonly userId: UserId;
  readonly tenantId: TenantId;
  readonly apiKeyId: string;
  readonly scopes: readonly ApiKeyScope[];
}

export interface ApiKeyAuthenticationPort {
  authenticateKey(input: {
    readonly token: string;
    readonly now: string;
  }): Promise<ApiKeyPrincipal | undefined>;
  authenticateExistingEndUser?(input: {
    readonly token: string;
    readonly externalId: string;
    readonly requiredScope: ApiKeyScope;
    readonly selectedTenantId?: string;
  }): Promise<Readonly<{ userId: UserId; tenantId: TenantId }> | undefined>;
  mapEndUser?(input: {
    readonly principal: ApiKeyPrincipal;
    readonly externalId: string;
    readonly now: string;
  }): Promise<Readonly<{ userId: UserId; tenantId: TenantId }> | "disabled" | undefined>;
}

export function isExternalEndUserId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}(?![\s\S])/u.test(value);
}

export function createApiKeyToken(): string {
  return `${API_KEY_PREFIX}${randomBytes(secretBytes).toString("base64url")}`;
}

export function isApiKeyToken(value: string): boolean {
  return bearerPattern.test(value);
}

export function hashApiKey(token: string): Buffer {
  if (!isApiKeyToken(token)) throw new TypeError("API Key 格式无效");
  return createHash("sha256").update(token, "utf8").digest();
}
