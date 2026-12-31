import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { adminCliLogin } from "./admin-cli-login.js";
import {
  CliModelDraftRequestSchema,
  ModelProviderControlRevisionRequestSchema,
} from "./admin-control.js";
import {
  EvaluationBatchLaunchSchema,
  EvaluationImportCasesSchema,
  evaluationRedesignRoutes,
} from "./admin-evaluation-redesign.js";
import {
  AdminCreateHttpDraftSchema,
  AdminExternalToolGenerationSchema,
  AdminUpdateHttpDraftSchema,
  AdminUpdateMcpDraftSchema,
  CliCreateMcpDraftSchema,
} from "./admin-external-tool.js";
import { adminRunScreeningPath } from "./admin-run-screening.js";
import { evaluationCaseInputErrors } from "./evaluation-case-input.js";
import { IdSchema } from "./schemas.js";
import {
  CreateSkillSubmissionRequestSchema,
  PublishSkillSubmissionRequestSchema,
} from "./skill-admin.js";
import {
  CliUserAppBindingRequestSchema,
  SaveUserAppFeatureSettingsRequestSchema,
} from "./user-app.js";
import {
  allowedValuesMessage,
  declaredFields,
  type FieldWording,
  unknownFieldMessage,
  zhFieldWording,
} from "./validation-hints.js";

const control = "/v1/admin/control";
const agents = `${control}/agent-definitions`;
const agent = `${agents}/:definitionId`;
const revision = `${agent}/revisions/:revisionId`;
const run = `${control}/runs/:tenantId/:runId`;
const screeningTenant = `${adminRunScreeningPath}/:tenantId`;
const screeningBatch = `${screeningTenant}/batches/:batchId`;
const tools = `${control}/external-tools`;
const toolDraft = `${tools}/mcp-drafts/:draftId`;
const httpDrafts = `${tools}/http-drafts`;
const httpDraft = `${httpDrafts}/:draftId`;
const skillSubmissions = "/v1/admin/skill-submissions";

type OperationOptions = {
  readonly anonymous?: true;
  readonly owner?: "runtime";
  readonly idempotency?: "required" | "exceptDryRun";
  readonly responseType?: "application/yaml" | "application/octet-stream";
  readonly success?: readonly number[];
};

function operation(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  permission: string,
  options: OperationOptions = {},
) {
  return { method, path, permission, ...options } as const;
}

function evaluation(
  name: keyof typeof evaluationRedesignRoutes,
  permission: string,
  options?: OperationOptions,
) {
  const { method, path, status } = evaluationRedesignRoutes[name];
  return operation(method, path, permission, { success: [status], ...options });
}

const keyed = { idempotency: "required" } as const;
const importOptions = { idempotency: "exceptDryRun", success: [200, 201] } as const;
const created = { ...keyed, success: [201] } as const;

// 路由上的 Fastify Schema 提供请求和响应约束，此目录提供稳定的操作名与委托权限。
export const adminOperations = {
  startCliLogin: operation("POST", `${adminCliLogin.base}/start`, "", { anonymous: true }),
  inspectCliLogin: operation("POST", `${adminCliLogin.base}/inspect`, "administrator:session"),
  approveCliLogin: operation("POST", `${adminCliLogin.base}/approve`, "administrator:session"),
  redeemCliLogin: operation("POST", `${adminCliLogin.base}/redeem`, "", { anonymous: true }),
  revokeCliLogin: operation("POST", `${adminCliLogin.base}/revoke`, "credential:self"),
  getAgentAccess: operation("GET", `${control}/agent-access`, "agent-config:read"),
  listAgentDefinitions: operation("GET", agents, "agent-config:read"),
  listAgentRevisions: operation("GET", `${agent}/revisions`, "agent-config:read"),
  getAgentRevision: operation("GET", revision, "agent-config:read"),
  exportAgentRevision: operation("GET", `${revision}/export`, "agent-config:read", {
    responseType: "application/yaml",
  }),
  importAgent: operation("POST", `${agents}/import`, "agent-config:write", importOptions),
  importAgentRevision: operation("POST", `${agent}/import`, "agent-config:write", importOptions),
  createAgent: operation("POST", agents, "agent-config:write", created),
  saveAgentRevision: operation("POST", `${agent}/revisions`, "agent-config:write", created),
  publishAgentRevision: evaluation("publishRevision", "agent:publish", keyed),
  declineAgentRevision: evaluation("declineRevision", "agent:publish", keyed),
  deactivateAgent: operation("POST", `${agent}/deactivate`, "agent:publish", keyed),
  restoreAgent: operation("POST", `${agent}/restore`, "agent:publish", keyed),
  listModelProviders: operation("GET", `${control}/model-providers`, "catalog:read"),
  createCliModelDraft: operation(
    "POST",
    `${control}/model-providers/cli-drafts`,
    "model-providers:write",
    created,
  ),
  probeModelProvider: operation(
    "POST",
    `${control}/model-providers/:providerKey/revisions/:revision/probe`,
    "model-providers:write",
    keyed,
  ),
  listExternalTools: operation("GET", tools, "catalog:read"),
  createMcpToolDraft: operation("POST", `${tools}/mcp-drafts`, "external-tools:write", created),
  updateMcpToolDraft: operation("PUT", toolDraft, "external-tools:write", keyed),
  probeMcpToolDraft: operation("POST", `${toolDraft}/probe`, "external-tools:write", keyed),
  publishMcpToolDraft: operation("POST", `${toolDraft}/publish`, "external-tools:write", created),
  listSkillSubmissions: operation("GET", skillSubmissions, "skill:publish"),
  createSkillSubmission: operation("POST", skillSubmissions, "skill:publish", keyed),
  publishSkillSubmission: operation(
    "POST",
    `${skillSubmissions}/:submissionId/publish`,
    "skill:publish",
    keyed,
  ),
  listWorkspaces: operation("GET", `${control}/integrations/tenants`, "workspace:read"),
  getUserAppSettings: operation("GET", `${control}/user-app`, "user-app:write"),
  previewUserAppBinding: operation(
    "POST",
    `${control}/user-app/cli-binding/:definitionId`,
    "user-app:write",
  ),
  getUserAppFeatures: operation("GET", `${control}/user-app/features`, "user-app:write"),
  saveUserAppFeatures: operation("PUT", `${control}/user-app/features`, "user-app:write"),
  startPlaygroundRun: operation("POST", "/v1/playground/runs", "playground:run", {
    owner: "runtime",
    ...keyed,
  }),
  listEvaluationSuites: evaluation("listSuites", "evaluations:read"),
  createEvaluationSuite: evaluation("createSuite", "evaluations:write"),
  getEvaluationSuite: evaluation("getSuite", "evaluations:read"),
  updateEvaluationSuite: evaluation("updateSuite", "evaluations:write"),
  listEvaluationCases: evaluation("listCases", "evaluations:read"),
  updateEvaluationCases: evaluation("updateCases", "evaluations:write"),
  listEvaluationReviewerModels: evaluation("listReviewerModels", "evaluations:read"),
  previewEvaluationBatch: evaluation("previewBatch", "evaluations:run"),
  launchEvaluationBatches: evaluation("launchBatches", "evaluations:run", keyed),
  getEvaluationBatch: evaluation("getBatch", "evaluations:read"),
  listEvaluationBatches: evaluation("listBatches", "evaluations:read"),
  listAgentEvaluationBatches: evaluation("listAgentBatches", "administrator:session"),
  listEvaluationSuiteAgents: evaluation("listSuiteAgents", "administrator:session"),
  cancelEvaluationBatch: evaluation("cancelBatch", "evaluations:run"),
  getEvaluationMatrix: evaluation("getMatrix", "evaluations:read"),
  getEvaluationBatchCase: evaluation("getBatchCase", "evaluations:read"),
  getEvaluationLocalGraderEvidence: evaluation("getLocalGraderEvidence", "evaluations:read"),
  getEvaluationCaseTrajectory: evaluation("getCaseTrajectory", "evaluations:read"),
  submitEvaluationLocalGraderVerdict: evaluation("submitLocalGraderVerdict", "evaluations:run"),
  listRuns: operation("POST", `${control}/runs`, "run:content"),
  getRun: operation("GET", run, "run:content"),
  getRunContent: operation("GET", `${run}/content`, "run:content"),
  getRunTrajectory: operation("GET", `${run}/trajectory`, "run:content"),
  listRunArtifacts: operation("GET", `${run}/artifacts`, "validation-artifacts:read"),
  downloadRunArtifact: operation(
    "GET",
    `${run}/artifacts/:artifactId/download`,
    "validation-artifacts:read",
    {
      responseType: "application/octet-stream",
    },
  ),
  listUserAppRuns: operation("POST", `${control}/user-app-runs`, "user-app-runs:read"),
  getUserAppRun: operation(
    "GET",
    `${control}/user-app-runs/:tenantId/:runId`,
    "user-app-runs:read",
  ),
  getUserAppRunContent: operation(
    "GET",
    `${control}/user-app-runs/:tenantId/:runId/content`,
    "user-app-runs:read",
  ),
  getUserAppRunTrajectory: operation(
    "GET",
    `${control}/user-app-runs/:tenantId/:runId/trajectory`,
    "user-app-runs:read",
  ),
  previewUserAppScreening: operation(
    "POST",
    `${control}/user-app-screenings/preview`,
    "user-app-runs:read",
  ),
  launchUserAppScreening: operation(
    "POST",
    `${control}/user-app-screenings`,
    "user-app-runs:read",
    { ...keyed, success: [202] },
  ),
  getUserAppScreening: operation(
    "GET",
    `${control}/user-app-screenings/:tenantId/batches/:batchId`,
    "user-app-runs:read",
  ),
  listUserAppScreeningResults: operation(
    "GET",
    `${control}/user-app-screenings/:tenantId/batches/:batchId/results`,
    "user-app-runs:read",
  ),
  draftEvaluationImportCases: evaluation("draftImportCases", "user-app-runs:read"),
  importEvaluationRunCases: evaluation("importSourceCases", "user-app-runs:read"),
  previewScreening: operation("POST", `${adminRunScreeningPath}/preview`, "screening:run"),
  launchScreening: operation("POST", adminRunScreeningPath, "screening:run", {
    ...keyed,
    success: [202],
  }),
  getScreeningBatch: operation("GET", screeningBatch, "screening:read"),
  listScreeningBatches: operation("GET", `${screeningTenant}/batches`, "administrator:session"),
  listScreeningGroups: operation("GET", `${adminRunScreeningPath}/groups`, "administrator:session"),
  listScreeningResults: operation("GET", `${screeningBatch}/results`, "screening:read"),
  cancelScreeningBatch: operation("POST", `${screeningBatch}/cancel`, "screening:run"),
  getScreeningTrends: operation("GET", `${screeningTenant}/trends`, "screening:read"),
  createHttpToolDraft: operation("POST", httpDrafts, "external-tools:write", created),
  updateHttpToolDraft: operation("PUT", httpDraft, "external-tools:write", keyed),
  publishHttpToolDraft: operation("POST", `${httpDraft}/publish`, "external-tools:write", created),
} as const;

// 试跑走运行时 API，它的 400 不带字段路径，命令行在发送前按同样的字段约束检查。
const cliPlaygroundRunSchema = Type.Object(
  {
    definitionId: Type.String({ minLength: 1 }),
    revisionId: Type.String({ minLength: 1 }),
    threadId: Type.Optional(IdSchema),
    message: Type.String({ minLength: 1 }),
    mocks: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  },
  { additionalProperties: false },
);

const cliInputSchemas = {
  startPlaygroundRun: cliPlaygroundRunSchema,
  createCliModelDraft: CliModelDraftRequestSchema,
  probeModelProvider: ModelProviderControlRevisionRequestSchema,
  previewUserAppBinding: CliUserAppBindingRequestSchema,
  saveUserAppFeatures: SaveUserAppFeatureSettingsRequestSchema,
  createMcpToolDraft: CliCreateMcpDraftSchema,
  updateMcpToolDraft: AdminUpdateMcpDraftSchema,
  probeMcpToolDraft: AdminExternalToolGenerationSchema,
  publishMcpToolDraft: AdminExternalToolGenerationSchema,
  createHttpToolDraft: AdminCreateHttpDraftSchema,
  updateHttpToolDraft: AdminUpdateHttpDraftSchema,
  publishHttpToolDraft: AdminExternalToolGenerationSchema,
  createSkillSubmission: CreateSkillSubmissionRequestSchema,
  publishSkillSubmission: PublishSkillSubmissionRequestSchema,
  draftEvaluationImportCases: evaluationRedesignRoutes.draftImportCases.body,
  importEvaluationRunCases: EvaluationImportCasesSchema,
  previewEvaluationBatch: EvaluationBatchLaunchSchema,
  launchEvaluationBatches: EvaluationBatchLaunchSchema,
};

// 取值仍由服务端校验。服务端每次只报第一个缺项，这里只在缺字段时拦下并一次列全。
const missingFieldsOnly: ReadonlySet<string> = new Set([
  "previewEvaluationBatch",
  "launchEvaluationBatches",
]);

export function validateAdminCliInput(operationId: keyof typeof adminOperations, input: unknown) {
  if (!Object.hasOwn(cliInputSchemas, operationId)) return true;
  return Value.Check(cliInputSchemas[operationId as keyof typeof cliInputSchemas], input);
}

/** 本地校验失败时给出字段路径和原因，不回显字段值。 */
export function adminCliInputErrors(
  operationId: keyof typeof adminOperations,
  input: unknown,
  wording: FieldWording = zhFieldWording,
) {
  if (operationId === "updateEvaluationCases") return evaluationCaseInputErrors(input, wording);
  if (validateAdminCliInput(operationId, input)) return [];
  const schema = cliInputSchemas[operationId as keyof typeof cliInputSchemas];
  const fields = new Map<string, { path: string; code: string; message: string }>();
  for (const error of Value.Errors(schema, input)) {
    if (fields.has(error.path)) continue;
    const slash = error.path.lastIndexOf("/");
    const unknown = error.message === "Unexpected property";
    const missing = error.message === "Expected required property";
    fields.set(error.path, {
      path: error.path,
      code: unknown ? "UNKNOWN_FIELD" : missing ? "REQUIRED" : "INVALID_VALUE",
      message: unknown
        ? unknownFieldMessage(
            error.path.slice(slash + 1),
            declaredFields(schema, error.path.slice(0, slash)),
            wording,
          )
        : missing
          ? wording.missing
          : (allowedValuesMessage(schema, error.path, wording) ?? wording.invalidValue),
    });
    if (fields.size === 30) break;
  }
  const errors = [...fields.values()];
  return missingFieldsOnly.has(operationId) && !errors.some((error) => error.code === "REQUIRED")
    ? []
    : errors;
}
