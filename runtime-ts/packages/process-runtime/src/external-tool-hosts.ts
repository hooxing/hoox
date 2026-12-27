import { EnvironmentConfigurationError } from "./environment.js";

const platformEndpoints = [
  "DATABASE_URL",
  "DATABASE_WORKER_COORDINATOR_URL",
  "ADMIN_CONTROL_DATABASE_URL",
  "SKILL_PUBLISHER_DATABASE_URL",
  "S3_ENDPOINT",
  "SKILL_PUBLISHER_S3_ENDPOINT",
  "ADMIN_CONTROL_IDENTITY_API_URL",
  "ADMIN_WEB_URL",
  "CUBESANDBOX_API_URL",
  "MODEL_BASE_URL",
] as const;

export function externalToolPlatformHosts(
  source: Readonly<Record<string, string | undefined>>,
  additionalHosts: readonly string[] = [],
): readonly string[] {
  const hosts = new Set(additionalHosts);
  for (const key of platformEndpoints) {
    const value = source[key];
    if (!value) continue;
    try {
      const host = new URL(value).hostname;
      if (!host) throw new TypeError();
      hosts.add(host);
    } catch {
      throw new EnvironmentConfigurationError([{ code: "INVALID", key }]);
    }
  }
  hosts.add("127.0.0.1");
  if (source.CUBESANDBOX_PROXY_NODE_IP) hosts.add(source.CUBESANDBOX_PROXY_NODE_IP);
  return Object.freeze([...hosts]);
}
