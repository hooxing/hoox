// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";
import {
  ADMIN_SESSION_STORAGE_KEY,
  readAdminAccessToken,
  storeAdminSession,
} from "../runtime-ts/apps/admin-web/src/admin-session.js";
import {
  ACCOUNT_SESSION_STORAGE_KEY,
  clearAccountSession,
  persistAccountSession,
  readAccountSession,
} from "../runtime-ts/apps/web/src/account-access.js";

const accountSession = {
  profile: { id: "user_demo", displayName: "演示用户", email: "demo@example.invalid" },
  accessToken: "hoox_session_web_fixture",
  expiresAt: "2099-01-01T00:00:00Z",
};
// 后台登录接口的响应可包含 profile；后台只持久化鉴权字段。
const adminLoginResponse = {
  profile: { id: "user_admin", displayName: "演示管理员", email: "admin@example.invalid" },
  accessToken: "hoox_session_admin_fixture",
  expiresAt: "2099-01-01T00:00:00Z",
};
const adminSession = {
  accessToken: adminLoginResponse.accessToken,
  expiresAt: adminLoginResponse.expiresAt,
};

beforeEach(() => localStorage.clear());

describe("用户端与后台的浏览器会话隔离", () => {
  it("两个应用使用不同的存储键", () => {
    expect(ADMIN_SESSION_STORAGE_KEY).toBe("hoox.admin-session.v1");
    expect(ACCOUNT_SESSION_STORAGE_KEY).toBe("hoox.auth-session.v2");
    expect(ADMIN_SESSION_STORAGE_KEY).not.toBe(ACCOUNT_SESSION_STORAGE_KEY);
  });

  it("后台登录不改变用户端会话，后台退出也不删除用户端会话", () => {
    persistAccountSession(localStorage, accountSession);
    storeAdminSession(adminLoginResponse);
    expect(readAccountSession(localStorage)).toEqual(accountSession);
    expect(readAdminAccessToken()).toBe(adminSession.accessToken);

    storeAdminSession(undefined);
    expect(readAdminAccessToken()).toBeUndefined();
    expect(readAccountSession(localStorage)).toEqual(accountSession);
  });

  it("用户端登录不改变已存在的后台会话", () => {
    storeAdminSession(adminLoginResponse);
    persistAccountSession(localStorage, accountSession);

    expect(readAdminAccessToken()).toBe(adminSession.accessToken);
    expect(JSON.parse(localStorage.getItem(ADMIN_SESSION_STORAGE_KEY) ?? "null")).toEqual(
      adminSession,
    );
    expect(readAccountSession(localStorage)).toEqual(accountSession);
  });

  it("用户端登出不删除后台会话", () => {
    persistAccountSession(localStorage, accountSession);
    storeAdminSession(adminLoginResponse);

    clearAccountSession(localStorage);
    expect(readAccountSession(localStorage)).toBeUndefined();
    expect(readAdminAccessToken()).toBe(adminSession.accessToken);
  });

  it("用户端会话不会被后台当作后台登录态读取", () => {
    persistAccountSession(localStorage, accountSession);
    expect(readAdminAccessToken()).toBeUndefined();
  });

  it("后台只写入鉴权字段，且不写入用户端键", () => {
    storeAdminSession(adminLoginResponse);
    expect(JSON.parse(localStorage.getItem(ADMIN_SESSION_STORAGE_KEY) ?? "null")).toEqual(
      adminSession,
    );
    expect(localStorage.getItem(ACCOUNT_SESSION_STORAGE_KEY)).toBeNull();
  });

  it("后台的鉴权字段不满足用户端的完整载荷要求", () => {
    localStorage.setItem(ACCOUNT_SESSION_STORAGE_KEY, JSON.stringify(adminSession));
    expect(readAccountSession(localStorage)).toBeUndefined();
  });
});
