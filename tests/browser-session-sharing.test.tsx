// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import {
  readAdminAccessToken,
  storeAdminSession,
} from "../runtime-ts/apps/admin-web/src/admin-session.js";
import {
  clearAccountSession,
  persistAccountSession,
  readAccountSession,
} from "../runtime-ts/apps/web/src/account-access.js";

const webSession = {
  profile: { id: "user_demo", displayName: "演示管理员", email: "demo@example.invalid" },
  accessToken: "hoox_session_web_fixture",
  expiresAt: "2099-01-01T00:00:00Z",
};
const adminSession = { ...webSession, accessToken: "hoox_session_admin_fixture" };

beforeEach(() => localStorage.clear());

describe("同源工作台与后台的浏览器会话", () => {
  it("后台读取工作台保存的令牌，工作台清理后两端均无持久会话", () => {
    persistAccountSession(localStorage, webSession);
    expect(readAccountSession(localStorage)).toEqual(webSession);
    expect(readAdminAccessToken()).toBe(webSession.accessToken);

    clearAccountSession(localStorage);
    expect(readAccountSession(localStorage)).toBeUndefined();
    expect(readAdminAccessToken()).toBeUndefined();
  });

  it("后台写入完整登录响应会替换共享记录但保留工作台需要的 profile", () => {
    persistAccountSession(localStorage, webSession);
    storeAdminSession(adminSession);
    expect(readAccountSession(localStorage)).toEqual(adminSession);
    expect(readAdminAccessToken()).toBe(adminSession.accessToken);
  });

  it("后台仅写入令牌与过期时间会覆盖工作台可读的持久会话", () => {
    persistAccountSession(localStorage, webSession);
    expect(readAccountSession(localStorage)).toEqual(webSession);
    storeAdminSession({ accessToken: adminSession.accessToken, expiresAt: adminSession.expiresAt });
    expect(readAdminAccessToken()).toBe(adminSession.accessToken);
    expect(readAccountSession(localStorage)).toBeUndefined();
  });
});
