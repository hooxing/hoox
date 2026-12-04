import { EnvironmentConfigurationError } from "./environment.js";

const developmentIdentityEnvironmentKeys = Object.freeze([
  "DEV_AUTH_ENABLED",
  "DEV_AUTH_USER_A_ID",
  "DEV_AUTH_USER_A_TENANT_ID",
  "DEV_AUTH_USER_B_ID",
  "DEV_AUTH_USER_B_TENANT_ID",
] as const);

export function assertProductionHasNoDevelopmentIdentity(
  source: Readonly<Record<string, string | undefined>>,
  additionalKeys: readonly string[] = [],
): void {
  const configured = [...additionalKeys, ...developmentIdentityEnvironmentKeys].filter(
    (key) => source[key] !== undefined,
  );
  if (configured.length > 0) {
    throw new EnvironmentConfigurationError(
      configured.map((key) => ({ code: "FORBIDDEN_IN_PRODUCTION" as const, key })),
    );
  }
}
