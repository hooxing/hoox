import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createAdminControlApiApp } from "../../runtime-ts/apps/admin-control-api/src/app.js";
import { adminOperations } from "../../runtime-ts/packages/protocol/src/index.js";
import { routes } from "../../runtime-ts/packages/sdk/src/admin-openapi.generated.js";

const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const site = source("deploy/demo/nginx.conf.template");
const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
type Route = { readonly method: string; readonly path: string };

function mapBody(header: string): string {
  const body = site.split(`${header} {`)[1]?.split("\n}")[0];
  if (body === undefined) throw new Error(`缺少 nginx map：${header}`);
  return body;
}

const uriEntries = [
  ...mapBody("map $request_uri $hoox_demo_cli_uri").matchAll(/^\s*"([^"]+)" ([A-Z_]+);$/gmu),
].map(([, pattern = "", kind = ""]) => ({ pattern, kind }));
const allowed = new Set(
  [...site.matchAll(/^\s*"1:([A-Z]+):([A-Z_]+)" 1;$/gmu)].map(
    ([, method, kind]) => `${method}:${kind}`,
  ),
);

// nginx map 先匹配精确字符串，再按声明顺序匹配正则。
function entryFor(uri: string) {
  return (
    uriEntries.find((entry) => entry.pattern === uri) ??
    uriEntries.find(
      (entry) => entry.pattern.startsWith("~") && new RegExp(entry.pattern.slice(1), "u").test(uri),
    )
  );
}

function passes(method: string, uri: string) {
  const entry = entryFor(uri);
  return entry !== undefined && allowed.has(`${method}:${entry.kind}`);
}

// 按协议参数的实际形状取样，避免占位值绕过白名单里更窄的字符集。
function sample(path: string) {
  return path.replace(/[:{]([A-Za-z]+)\}?/gu, (_, name: string) =>
    name === "providerKey" ? "provider_a" : name === "revision" ? "3" : `${name}_example`,
  );
}

// 匿名登录走独立 location，浏览器授权只接受后台会话，试跑走用户 API 的 /api/。
const cliOperations = Object.entries(adminOperations).filter(
  ([, operation]) =>
    !("anonymous" in operation) &&
    !("owner" in operation) &&
    operation.permission !== "administrator:session",
);

async function registeredRoutes(): Promise<Route[]> {
  const found: Route[] = [];
  const port: object = new Proxy({}, { get: () => port });
  const app = createAdminControlApiApp(
    new Proxy({}, { get: (_, name) => (name === "now" ? undefined : port) }) as Parameters<
      typeof createAdminControlApiApp
    >[0],
    {
      onRoute: ({ method, url }) => {
        for (const verb of Array.isArray(method) ? method : [method])
          found.push({ method: verb, path: url });
      },
    },
  );
  await app.ready();
  await app.close();
  return found;
}

describe("Demo 命令行入口白名单", () => {
  it.each(cliOperations)("放行命令行操作 %s", (name, { method, path }) => {
    const uri = sample(path);
    expect(passes(method, uri), `${method} ${uri}`).toBe(true);
    if (routes[name as keyof typeof routes].queryFields.length > 0)
      expect(passes(method, `${uri}?limit=1`), `${method} ${uri}?limit=1`).toBe(true);
  });

  it("不放行命令行操作之外的任何后台方法和路径", async () => {
    const cli = new Set(cliOperations.map(([, { method, path }]) => `${method} ${sample(path)}`));
    const all = await registeredRoutes();
    expect(all.length).toBeGreaterThan(cli.size);
    const paths = new Set(all.map(({ path }) => sample(path)));
    const extra = [...paths].flatMap((path) =>
      methods
        .filter((method) => passes(method, path) && !cli.has(`${method} ${path}`))
        .map((method) => `${method} ${path}`),
    );
    expect(extra).toEqual([]);
  });

  it("每条白名单规则都对应命令行操作", () => {
    const used = new Set(cliOperations.map(([, { path }]) => entryFor(sample(path))));
    expect(uriEntries.filter((entry) => !used.has(entry))).toEqual([]);
  });
});
