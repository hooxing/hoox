import { modelApi, providers } from "../landing-preview/admin-data.js";
import { agentList, revision, revisionHistory } from "./sample/agents.js";
import {
  agentBatches,
  batches,
  cases,
  detailBatchId,
  evaluationApi,
  listSummary,
  matrixFor,
  reviewerModels,
  sampleCaseSetDigest,
  suite,
  suiteAgents,
  suiteId,
} from "./sample/evaluations.js";
import { sampleHttpTools } from "./sample/http-tools.js";
import { sourceId } from "./sample/ids.js";
import * as platform from "./sample/platform.js";
import * as runs from "./sample/runs.js";

export type SampleRequest = {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: Record<string, unknown> | undefined;
};

type Handler = (request: SampleRequest, ...params: string[]) => unknown;
export type Route = readonly [method: "GET" | "POST", pattern: RegExp, handle: Handler];

const control = "/v1/admin/control";
const get = (path: string, handle: Handler): Route => [
  "GET",
  new RegExp(`^${control}${path}$`, "u"),
  handle,
];
// 仅查询用途的 POST 才登记在这里；其余非 GET 请求一律视为写操作。
const query = (path: string, handle: Handler): Route => [
  "POST",
  new RegExp(`^${control}${path}$`, "u"),
  handle,
];
const segment = "([^/]+)";

const screenedAgent = (search: URLSearchParams) => sourceId(search.get("agentDefinitionId") ?? "");

export const routes: readonly Route[] = [
  ["GET", /^\/api\/v1\/public\/branding$/u, () => platform.branding.configuration],
  get("/access", () => platform.access),
  get("/agent-access", () => ({ canRead: true, canWrite: true, canPublish: true })),
  get("/overview", () => platform.controlOverview),
  get("/user-app", () => platform.userApp),
  get("/user-app/features", () => platform.userAppFeatures),
  get("/user-app/features/team-creators", () => ({ items: [] })),
  get("/branding", () => platform.branding),
  get("/identity", () => platform.identity),
  get("/audits", () => platform.audits),
  get("/external-tools/http", () => sampleHttpTools),
  get("/web-tools", () => platform.webTools),
  get("/model-providers", () => platform.modelProviders),
  get("/model-catalog/providers", () => ({ items: providers })),
  get("/model-catalog/models", async (request) => ({
    items: await modelApi.findPiModelCatalogModels({
      providerId: request.query.get("providerId") ?? "deepseek",
    }),
  })),
  get("/model-usage", (request) => ({
    ...platform.usage,
    ...(request.query.has("modelId") ? { modelId: request.query.get("modelId") } : {}),
  })),
  get("/agent-metrics", () => platform.agentMetrics()),
  get("/sandbox", () => platform.sandbox),

  get("/agent-definitions", () => agentList),
  get(`/agent-definitions/${segment}/revisions`, (_, id) => revisionHistory(id!)),
  get(`/agent-definitions/${segment}/revisions/${segment}`, (_, id, revisionId) =>
    revision(id!, revisionId!),
  ),
  get(`/agent-definitions/${segment}/cli-ownership`, () => ({ access: "unassigned" })),

  get("/evaluations/batches", (request) => {
    // 查询参数里的标识是对外标识，路径参数之外需要自己换回。
    const definition = sourceId(request.query.get("definitionId") ?? "");
    const suite = sourceId(request.query.get("suiteId") ?? "");
    const revision = sourceId(request.query.get("revisionId") ?? "");
    const latestPerSuite = request.query.get("latestPerSuite") === "true";
    const filtered = agentBatches
      .filter(
        (batch) =>
          (!definition || batch.target.definitionId === definition) &&
          (!suite || batch.suiteId === suite) &&
          (!revision || batch.target.revisionId === revision),
      )
      .sort(
        (left, right) =>
          right.createdAt.localeCompare(left.createdAt) ||
          right.batchId.localeCompare(left.batchId),
      );
    if (!latestPerSuite) return { items: filtered };
    const seen = new Set<string>();
    return {
      items: filtered
        .filter((batch) => {
          if (seen.has(batch.suiteId)) return false;
          seen.add(batch.suiteId);
          return true;
        })
        .map((batch) => ({ ...batch, caseSetDigest: sampleCaseSetDigest })),
    };
  }),
  get(`/evaluation-suites/${segment}/agents`, (_, id) => ({
    items: id === suiteId ? suiteAgents : [],
  })),
  get("/evaluation-suites", (request) => {
    const definition = sourceId(request.query.get("definitionId") ?? "");
    return {
      canCreate: true,
      items: !definition || listSummary.usedDefinitionIds.includes(definition) ? [listSummary] : [],
    };
  }),
  get(`/evaluation-suites/${segment}`, (_, id) => (id === suiteId ? suite : undefined)),
  get(`/evaluation-suites/${segment}/cases`, () => ({
    contentAccess: true,
    contentVersion: suite.contentVersion,
    items: cases,
  })),
  get(`/evaluation-suites/${segment}/batches`, () => ({ items: batches })),
  get(`/evaluation-suites/${segment}/batches/${segment}`, (_, _suite, batchId) =>
    batches.find((batch) => batch.batchId === batchId),
  ),
  get(`/evaluation-suites/${segment}/matrix`, (request) => matrixFor(request.query)),
  get(`/evaluation-suites/${segment}/batches/${segment}/cases/${segment}`, (_, id, batch, item) =>
    evaluationApi.getBatchCase(id!, detailBatchId(batch!), item!),
  ),
  get(`/evaluation-suites/${segment}/batches/${segment}/cases/${segment}/trajectory`, () =>
    evaluationApi.getCaseTrajectory(suiteId, "", ""),
  ),
  query(`/evaluation-suites/${segment}/batch-preview`, async (request) => {
    const preview = await evaluationApi.previewBatch(suiteId, {} as never);
    const { targets, repeats = 1 } = request.body as { targets: unknown[]; repeats?: number };
    return { ...preview, totalRuns: preview.totalRuns * targets.length * repeats };
  }),
  get("/evaluations/reviewer-models", () => reviewerModels),
  get("/evaluations/import-sources/access", () => ({ contentAccess: false })),

  query("/runs", (request) => runs.listRuns(request.body ?? {})),
  get(`/runs/${segment}/${segment}`, (_, _tenant, runId) => runs.runDetail(runId!)),
  get(`/runs/${segment}/${segment}/content`, (_, _tenant, runId) => runs.runDetail(runId!)),
  get(`/runs/${segment}/${segment}/trajectory`, (_, _tenant, runId) => runs.runTrajectory(runId!)),
  get(`/runs/${segment}/${segment}/artifacts`, (_, _tenant, runId) =>
    runs.runDetail(runId!) ? { items: [] } : undefined,
  ),

  query("/run-screenings/groups/preview", () => runs.screeningEstimate),
  get("/run-screenings/settings", () => runs.screeningSettings),
  get("/run-screenings/groups", (request) => runs.screeningGroups(screenedAgent(request.query))),
  get(`/run-screenings/groups/${segment}`, (_, id) => runs.screeningGroup(id!)),
  get(`/run-screenings/groups/${segment}/results`, () => runs.screeningGroupResults),
  get(`/run-screenings/${segment}/trends`, (request) =>
    runs.screeningTrend(screenedAgent(request.query)),
  ),
  get(`/run-screenings/${segment}/batches`, (request) =>
    runs.screeningBatches(screenedAgent(request.query)),
  ),
  get(`/run-screenings/${segment}/batches/${segment}`, (_, _tenant, id) =>
    runs.screeningBatch(id!),
  ),
  get(`/run-screenings/${segment}/batches/${segment}/results`, () => runs.screeningResults),

  get("/integrations/tenants", () => platform.tenants),
  get(`/integrations/${segment}/api-keys`, () => platform.apiKeys),
  get(`/integrations/${segment}/webhooks`, () => platform.webhooks),
];
