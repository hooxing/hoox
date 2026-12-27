import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
import {
  type AdminControlApiDependencies,
  createAdminControlApiApp,
} from "../runtime-ts/apps/admin-control-api/src/app.js";
import {
  type ApiAppOptions,
  type ApiDependencies,
  createApiApp,
} from "../runtime-ts/apps/api/src/app.js";
import { createApiCreateCapability } from "../runtime-ts/apps/api/src/capabilities.js";

const port = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error("路由注册不应执行服务请求");
    },
  },
) as never;
const api: Required<ApiDependencies> = {
  publicUserApp: port,
  readUserAppFeaturePolicy: port,
  publicBranding: port,
  auth: port,
  clientToolResults: port,
  evaluationCommand: port,
  evaluationAttachmentCommand: port,
  runFeedback: port,
  playground: port,
  apiKeys: port,
  localAccounts: port,
  localAccountPasswordRoutes: true,
  embeddedIdentity: port,
  demoAdminUserId: "fixture_user",
  installation: port,
  repositories: port,
  agentDefinitions: port,
  createCapability: createApiCreateCapability({
    threadCreation: port,
    enqueueOutbox: port,
    threadInputs: port,
  }),
  archiveThread: port,
  renamePersonalThread: port,
  cursorCodec: port,
  readiness: port,
  clock: port,
  ids: port,
  experience: port,
  modelWireTraces: port,
  blobs: port,
  downloadBlobsByHost: port,
  threadContext: port,
  threadSearch: port,
  threadContinuity: port,
  teamCollaboration: port,
  teamInvitations: port,
  teamEmailInvitations: port,
  teamRuntimeAccess: port,
  personalizations: port,
  displayPreferences: port,
  scheduledTasks: port,
  threadForks: port,
  resourceUploads: port,
  resourceAttachments: port,
  historyFiles: port,
  resourceFilesystem: port,
  skillCenter: port,
};
const admin: Required<AdminControlApiDependencies> = {
  userApp: port,
  userAppFeatures: port,
  teamCreatorDirectory: port,
  branding: port,
  integrations: port,
  sandbox: port,
  runtimeConfig: port,
  runs: port,
  runScreening: port,
  externalTools: port,
  httpTools: port,
  agents: port,
  independentEvaluations: port,
  auth: port,
  control: port,
  controlAccess: port,
  webTools: { repository: port, client: port },
  demoReleaseId: "fixture",
  adminWebUrl: "http://localhost",
  accessTokens: port,
  identity: port,
  modelCatalog: port,
  skills: { publications: port },
  skillNamespaces: port,
  readiness: port,
  now: port,
};

interface Registry {
  tests: Record<string, Record<string, string[]>>;
  exceptions: Record<string, string[]>;
}

function testTitles(file: string) {
  const source = ts.createSourceFile(
    file,
    readFileSync(new URL(`../${file}`, import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
  );
  const titles = new Set<string>();
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const callee = ts.isCallExpression(node.expression)
        ? node.expression.expression
        : node.expression;
      const title = node.arguments[0];
      if (
        title &&
        ts.isStringLiteral(title) &&
        /^(?:(?:it|test)(?:\.each)?|itWithSqlStateDiagnostic)$/u.test(callee.getText(source))
      ) {
        titles.add(title.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return titles;
}

function registeredTests() {
  const registry: Registry = JSON.parse(
    readFileSync(new URL("./http-route-contract.json", import.meta.url), "utf8"),
  );
  const entries: string[] = [];
  for (const [file, cases] of Object.entries(registry.tests)) {
    expect(file).toMatch(/\.test\.ts$/u);
    const titles = testTitles(file);
    for (const [title, routes] of Object.entries(cases)) {
      expect(title.trim()).not.toBe("");
      expect(titles.has(title), `${file} 缺少用例「${title}」`).toBe(true);
      entries.push(...routes);
    }
  }
  for (const [reason, routes] of Object.entries(registry.exceptions)) {
    expect(reason.trim()).not.toBe("");
    entries.push(...routes);
  }
  return entries.flatMap((entry) =>
    entry.includes(" GET /") ? [entry, entry.replace(" GET /", " HEAD /")] : [entry],
  );
}

it("HTTP 各方法和路径均登记回归用例或例外理由，GET 同时登记 HEAD", async () => {
  const actual: string[] = [];
  function options(service: string): ApiAppOptions {
    return {
      logger: false,
      onRoute(route) {
        for (const method of [route.method].flat())
          actual.push(`${service} ${method} ${route.url}`);
      },
    };
  }
  for (const build of [
    () => createApiApp(api, options("API")),
    () => createAdminControlApiApp(admin, options("Admin")),
  ]) {
    const app = build();
    try {
      await app.ready();
    } finally {
      await app.close();
    }
  }
  const trajectory = readFileSync(
    new URL("../runtime-ts/apps/trajectory-web/src/server.ts", import.meta.url),
    "utf8",
  );
  const methods = [...trajectory.matchAll(/request\.method !== "(\w+)"/gu)].map(
    (match) => match[1],
  );
  for (const match of trajectory.matchAll(
    /url\.pathname === "([^" ]+)"|url\.pathname\.startsWith\("([^" ]+)"\)/gu,
  )) {
    const path = match[1] ?? `${match[2]}*`;
    for (const method of methods) actual.push(`Trajectory ${method} ${path}`);
  }
  const expected = registeredTests();
  expect(new Set(expected).size).toBe(expected.length);
  expect(actual.sort()).toEqual(expected.sort());
});
