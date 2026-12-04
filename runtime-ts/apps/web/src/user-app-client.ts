import type { UserAppFeatures } from "@hoox/protocol";
import type { AvailableAgent } from "./api.js";

/**
 * 终端用户端（/app）读取唯一绑定 Agent 与功能开关的适配层。
 *
 * 公开接口约定：
 * - GET /v1/public/user-app：读取唯一绑定 Agent 的展示信息与总开关。
 * - GET /v1/public/user-app/features：读取五项用户端功能开关；404 不得当作团队已启用。
 */
export const PUBLIC_USER_APP_PATH = "/v1/public/user-app";
export const PUBLIC_USER_APP_FEATURES_PATH = "/v1/public/user-app/features";

export const DEFAULT_USER_APP_FEATURES: UserAppFeatures = Object.freeze({
  teams: true,
  personalization: true,
  cloudDrive: true,
  scheduledTasks: true,
  skillCenter: true,
});

export type PublicUserAppFeaturesResult =
  | {
      readonly status: "ready";
      readonly features: UserAppFeatures;
    }
  | {
      readonly status: "unavailable";
    };

export type PublicUserAppResult =
  | {
      readonly status: "enabled";
      readonly agent: AvailableAgent;
    }
  | {
      readonly status: "disabled";
    }
  | {
      readonly status: "unavailable";
    };

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readSuggestedQuestions(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim());
}

function normalizeBoundAgent(raw: unknown): AvailableAgent | undefined {
  const record = asRecord(raw);
  if (record === undefined) return undefined;
  const id = readNonEmptyString(record.id) ?? readNonEmptyString(record.agentDefinitionId);
  const displayName = readNonEmptyString(record.displayName) ?? id;
  if (id === undefined || displayName === undefined) return undefined;
  const description = readNonEmptyString(record.description) ?? "";
  const avatarRef = readNonEmptyString(record.avatarRef);
  const welcomeMessage = readNonEmptyString(record.welcomeMessage);
  const suggestedQuestions = readSuggestedQuestions(record.suggestedQuestions);
  return {
    id,
    displayName,
    description,
    ...(avatarRef === undefined ? {} : { avatarRef }),
    ...(welcomeMessage === undefined ? {} : { welcomeMessage }),
    suggestedQuestions,
  };
}

export function normalizePublicUserAppResponse(raw: unknown): PublicUserAppResult {
  const record = asRecord(raw);
  if (record === undefined) return { status: "unavailable" };
  if (record.enabled === false) return { status: "disabled" };
  const nested = normalizeBoundAgent(record.agent);
  if (nested !== undefined) return { status: "enabled", agent: nested };
  const flat = normalizeBoundAgent(record);
  if (flat !== undefined) return { status: "enabled", agent: flat };
  return { status: "unavailable" };
}

export function normalizePublicUserAppFeaturesResponse(raw: unknown): PublicUserAppFeaturesResult {
  const record = asRecord(raw);
  if (
    record === undefined ||
    typeof record.teams !== "boolean" ||
    typeof record.personalization !== "boolean" ||
    typeof record.cloudDrive !== "boolean" ||
    typeof record.scheduledTasks !== "boolean" ||
    typeof record.skillCenter !== "boolean"
  ) {
    return { status: "unavailable" };
  }
  return {
    status: "ready",
    features: {
      teams: record.teams,
      personalization: record.personalization,
      cloudDrive: record.cloudDrive,
      scheduledTasks: record.scheduledTasks,
      skillCenter: record.skillCenter,
    },
  };
}
