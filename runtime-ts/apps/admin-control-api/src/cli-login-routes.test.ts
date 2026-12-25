import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerCliLoginRoutes } from "./cli-login-routes.js";

it.each([
  [undefined, "/admin/access-tokens"],
  ["https://admin.example.invalid:9443/", "https://admin.example.invalid:9443/access-tokens"],
  ["http://127.0.0.1:4174/admin/", "http://127.0.0.1:4174/admin/access-tokens"],
])("从部署配置生成登录链接 %s", async (adminWebUrl, expected) => {
  const code = "ABCDEFGH";
  const app = Fastify();
  registerCliLoginRoutes(
    app,
    {
      startCliLogin: async () => ({
        code,
        expiresAt: "2026-12-22T09:20:00.000Z",
        intervalSeconds: 2,
      }),
      readCliLogin: async () => undefined,
      approveCliLogin: async () => false,
      redeemCliLogin: async () => ({ status: "pending" }),
      revokeSelf: async () => "inactive",
      personalWorkspace: async () => undefined,
    },
    async () => "user_admin",
    () => undefined,
    adminWebUrl,
  );
  try {
    const response = await app.inject({
      method: "POST",
      url: "/v1/admin/control/cli-login/start",
      headers: {
        host: "control.example.invalid",
        "x-forwarded-host": "untrusted.example.invalid",
      },
      payload: { name: "本地终端", proofHash: "0".repeat(64) },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.authorizationUrl).toBe(`${expected}?cli-code=${code}`);
  } finally {
    await app.close();
  }
});
