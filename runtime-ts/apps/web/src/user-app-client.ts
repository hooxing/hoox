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

/**
 * 功能开关尚未确认（首次读取前，或接口不存在、不可用）时的保守状态：团队默认关闭，
 * 避免把缺失的响应当作团队已启用；其余开关与既有默认一致。
 */
export const CONSERVATIVE_USER_APP_FEATURES: UserAppFeatures = Object.freeze({
  teams: false,
  personalization: true,
  cloudDrive: true,
  scheduledTasks: true,
  skillCenter: true,
});

/**
 * 功能开关在首次读取前的初始状态：存在功能接口时采用保守值（团队关闭），
 * 无该接口的旧运行时沿用全开默认值。
 */
export function initialUserAppFeatures(hasFeaturesEndpoint: boolean): UserAppFeatures {
  return hasFeaturesEndpoint ? CONSERVATIVE_USER_APP_FEATURES : DEFAULT_USER_APP_FEATURES;
}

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
    };
