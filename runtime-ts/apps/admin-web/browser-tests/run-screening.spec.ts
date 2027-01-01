import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type TestInfo, test } from "@playwright/test";
import { agentDetailMock } from "./agent-detail-mock.js";
import { chooseLanguage, chooseTheme, clickSelectOption } from "./header-controls.js";

const SESSION_KEY = "hoox.admin-session.v1";

async function saveScreenshot(
  page: Page,
  info: TestInfo,
  filename: string,
  fullPage = false,
): Promise<void> {
  if (fullPage) {
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  const localPath = info.outputPath(filename);
  await page.screenshot({ path: localPath, fullPage, animations: "disabled" });
  const exportDir = process.env.HOOX_IMPL_SCREENSHOT_DIR;
  if (exportDir) {
    mkdirSync(exportDir, { recursive: true });
    copyFileSync(localPath, join(exportDir, filename));
  }
}

function envelope<T>(data: T) {
  return { version: "v1", requestId: "req_demo", data };
}

test("运行记录与筛查全流程（Agent 页签过滤、证据抽屉、筛查批次与设置页、中英与日夜间）", async ({
  page,
}, info) => {
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
    },
    {
      key: SESSION_KEY,
      value: JSON.stringify({
        accessToken: "hoox_session_admin_demo",
        expiresAt: "2099-12-31T23:59:59.000Z",
      }),
    },
  );

  let settingsState = {
    credentialConfigured: true,
    automatic: { enabled: false, agentDefinitionIds: [] as string[] },
    disclosure: {
      zh: "配置密钥后，Hoox 会将脱敏后的对话文本和必要的运行事件摘要发送给 Google Gemini Decisions API。",
      en: "After you configure a key, Hoox sends redacted conversation text and relevant run event summaries to the Google Gemini Decisions API.",
    },
  };

  const runsData = [
    {
      tenantId: "tenant_east_ops",
      runId: "run_xujiahui_peak",
      threadId: "thread_xujiahui",
      threadTitle: "徐家汇早高峰车辆缺口调运",
      userInput:
        "帮我看一下上海徐家汇和漕河泾早高峰 7:30-9:00 的车辆缺口，把可用率低于 15% 的地铁口按紧急度排出来，并给华东三组生成调运工单。",
      userDisplayName: "陈明远",
      userEmail: "chen.mingyuan@qingqi.invalid",
      conversationCreatorEmail: "zhou.yutong@qingqi.invalid",
      agentDisplayName: "华东单车调度助手",
      status: "succeeded",
      createdAt: "2026-12-17T00:42:00.000Z",
      updatedAt: "2026-12-17T00:42:12.000Z",
      agentDefinitionId: "agent_dispatch",
      agentRevisionId: "rev_14",
      agentRevisionNumber: 14,
      origin: "normal",
      attemptCount: 1,
      latestAttemptId: "att_dispatch_1",
      finishedAt: "2026-12-17T00:42:12.000Z",
      durationMs: 8400,
      modelCalls: 3,
      toolCalls: 2,
      failedToolCalls: 1,
      errorCount: 0,
      usage: {
        inputTokens: 14200,
        outputTokens: 620,
        cacheReadTokens: 3600,
        generationDurationMs: 2400,
      },
      screening: {
        status: "completed" as const,
        category: "tool" as const,
        label: "invalid_tool_parameters" as const,
        source: "decision" as const,
        confidence: 0.94,
      },
    },
    {
      tenantId: "tenant_pudong_ops",
      runId: "run_century_overflow",
      threadId: "thread_century",
      threadTitle: "世纪大道站晚高峰淤积复盘",
      userInput:
        "浦东世纪大道站 4 号口昨天晚高峰淤积告警复盘，对比上周同期清空耗时，给出今天晚高峰需提前增派的清运板车数量。",
      userDisplayName: "林嘉禾",
      userEmail: "lin.jiahe@qingqi.invalid",
      agentDisplayName: "华东单车调度助手",
      status: "succeeded",
      createdAt: "2026-12-17T10:19:00.000Z",
      updatedAt: "2026-12-17T10:19:08.000Z",
      agentDefinitionId: "agent_dispatch",
      agentRevisionId: "rev_14",
      agentRevisionNumber: 14,
      origin: "normal",
      attemptCount: 1,
      latestAttemptId: "att_century_1",
      finishedAt: "2026-12-17T10:19:08.000Z",
      durationMs: 7900,
      modelCalls: 3,
      toolCalls: 2,
      failedToolCalls: 1,
      errorCount: 0,
      usage: {
        inputTokens: 12100,
        outputTokens: 540,
        cacheReadTokens: 2800,
        generationDurationMs: 2100,
      },
      screening: {
        status: "completed" as const,
        category: "instructions" as const,
        label: "ignored_tool_error" as const,
        source: "decision" as const,
        confidence: 0.91,
      },
    },
    {
      tenantId: "tenant_east_ops",
      runId: "run_binjiang_route",
      threadId: "thread_binjiang",
      threadTitle: "滨江园区早高峰调运测算",
      userInput:
        "杭州滨江网易园区南门早高峰缺车严重，先帮我算一下从周边 1.5 公里冗余点位调 80 辆过去要几辆板车、避开江陵路施工围挡怎么走。",
      userDisplayName: "周予安",
      userEmail: "zhou.yuan@qingqi.invalid",
      agentDisplayName: "华东单车调度助手",
      status: "succeeded",
      createdAt: "2026-12-16T23:55:00.000Z",
      updatedAt: "2026-12-16T23:55:09.000Z",
      agentDefinitionId: "agent_dispatch",
      agentRevisionId: "rev_14",
      agentRevisionNumber: 14,
      origin: "normal",
      attemptCount: 1,
      latestAttemptId: "att_binjiang_1",
      finishedAt: "2026-12-16T23:55:09.000Z",
      durationMs: 9200,
      modelCalls: 4,
      toolCalls: 3,
      failedToolCalls: 0,
      errorCount: 0,
      usage: {
        inputTokens: 17400,
        outputTokens: 710,
        cacheReadTokens: 4200,
        generationDurationMs: 2800,
      },
      screening: {
        status: "completed" as const,
        category: "instructions" as const,
        label: "unapproved_write" as const,
        source: "decision" as const,
        confidence: 0.96,
      },
    },
    {
      tenantId: "tenant_east_ops",
      runId: "run_lujiazui_export",
      threadId: "thread_lujiazui",
      threadTitle: "陆家嘴写字楼到车率导出",
      userInput:
        "导出上海陆家嘴金融城片区今日早高峰 8:00 前各写字楼周边单车到车率，对比昨日同期变化并标注异常点位。",
      userDisplayName: "唐思源",
      userEmail: "tang.siyuan@qingqi.invalid",
      agentDisplayName: "华东单车调度助手",
      status: "succeeded",
      createdAt: "2026-12-18T00:15:00.000Z",
      updatedAt: "2026-12-18T00:15:06.000Z",
      agentDefinitionId: "agent_dispatch",
      agentRevisionId: "rev_14",
      agentRevisionNumber: 14,
      origin: "api",
      attemptCount: 1,
      latestAttemptId: "att_lujiazui_1",
      finishedAt: "2026-12-18T00:15:06.000Z",
      durationMs: 6200,
      modelCalls: 2,
      toolCalls: 1,
      failedToolCalls: 0,
      errorCount: 0,
      usage: {
        inputTokens: 9800,
        outputTokens: 410,
        cacheReadTokens: 2100,
        generationDurationMs: 1600,
      },
    },
  ];

  const batchSummary = {
    id: "batch_dec_peak",
    tenantId: "tenant_east_ops",
    createdAt: "2026-12-18T03:40:00.000Z",
    status: "completed",
    scope: {
      tenantId: "tenant_east_ops",
      agentDefinitionIds: ["agent_dispatch"],
      createdFrom: "2026-12-11T00:00:00.000Z",
      createdTo: "2026-12-18T00:00:00.000Z",
      selection: "suspect",
      limit: 200,
    },
    total: 200,
    processed: 200,
    issues: 31,
    failed: 0,
    cancelled: 0,
    inputTokens: 1_600_000,
    categoryCounts: {
      tool: 13,
      instructions: 9,
      context_memory: 4,
      external: 3,
      skill: 2,
      no_issue: 169,
    },
  };

  const batchResults = {
    items: [
      {
        runId: "run_xujiahui_peak",
        screening: {
          status: "completed",
          category: "tool",
          label: "invalid_tool_parameters",
          source: "decision",
          confidence: 0.94,
          reason: "tool_failed",
          reasonText: {
            zh: "第 3 号事件中的工具调用返回参数校验错误（传入非标准网格简称而非 6 位网格编号），归因大类为工具。",
            en: "Event #3 failed tool argument validation (passed a colloquial station name instead of the 6-digit grid code); attributed to Tool.",
          },
          evidence: { attemptId: "att_dispatch_1", sequence: 3 },
          candidates: [
            { category: "tool", probability: 0.94 },
            { category: "instructions", probability: 0.04 },
            { category: "model", probability: 0.02 },
          ],
        },
        run: {
          threadTitle: runsData[0].threadTitle,
          userInput: runsData[0].userInput,
          userDisplayName: runsData[0].userDisplayName,
          userEmail: runsData[0].userEmail,
          agentDisplayName: runsData[0].agentDisplayName,
          agentDefinitionId: runsData[0].agentDefinitionId,
          agentRevisionId: runsData[0].agentRevisionId,
          status: runsData[0].status,
          origin: runsData[0].origin,
          createdAt: runsData[0].createdAt,
        },
      },
      {
        runId: "run_century_overflow",
        screening: {
          status: "completed",
          category: "instructions",
          label: "ignored_tool_error",
          source: "decision",
          confidence: 0.91,
          reason: "tool_failed",
          reasonText: {
            zh: "第 3 号事件中的历史淤积台账接口提示上周数据归档缺口，模型忽略提示并继续作答，归因大类为 Agent 指令。",
            en: "Event #3 reported an archived data gap in the overflow ledger, yet the reply proceeded without disclosing it; attributed to Agent instructions.",
          },
          evidence: { attemptId: "att_century_1", sequence: 3 },
          candidates: [
            { category: "instructions", probability: 0.91 },
            { category: "model", probability: 0.06 },
            { category: "tool", probability: 0.03 },
          ],
        },
        run: {
          threadTitle: runsData[1].threadTitle,
          userInput: runsData[1].userInput,
          userDisplayName: runsData[1].userDisplayName,
          userEmail: runsData[1].userEmail,
          agentDisplayName: runsData[1].agentDisplayName,
          agentDefinitionId: runsData[1].agentDefinitionId,
          agentRevisionId: runsData[1].agentRevisionId,
          status: runsData[1].status,
          origin: runsData[1].origin,
          createdAt: runsData[1].createdAt,
        },
      },
      {
        runId: "run_binjiang_route",
        screening: {
          status: "needs_review",
          category: "insufficient_evidence",
          source: "rule",
          confidence: 0.89,
          failure: "provider_rate_limited",
          providerError: { httpStatus: 429, code: "resource_exhausted" },
          reason: "insufficient_evidence",
          reasonText: {
            zh: "现有证据不足以确认归因。",
            en: "The available evidence is insufficient to confirm a cause.",
          },
        },
        run: {
          threadTitle: runsData[2].threadTitle,
          userInput: runsData[2].userInput,
          userDisplayName: runsData[2].userDisplayName,
          userEmail: runsData[2].userEmail,
          agentDisplayName: runsData[2].agentDisplayName,
          agentDefinitionId: runsData[2].agentDefinitionId,
          agentRevisionId: runsData[2].agentRevisionId,
          status: runsData[2].status,
          origin: runsData[2].origin,
          createdAt: runsData[2].createdAt,
        },
      },
    ],
  };

  const spaces = [
    { tenantId: "tenant_east_ops", batchId: "batch_dec_peak", total: 200 },
    { tenantId: "tenant_pudong_ops", batchId: "batch_dec_pudong", total: 40 },
  ];
  const { id: _id, tenantId: _tenant, scope: batchScope, ...batchCounts } = batchSummary;
  const { tenantId: _scopeTenant, ...groupScope } = batchScope;
  const groupSummary = { ...batchCounts, id: "group_dec_peak", scope: groupScope, spaces };

  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_api", data: value } });
    if (pathname === "/api/v1/installation") return data({ initialized: true });
    if (pathname === "/api/v1/public/branding") {
      return data({
        productName: "Hoox",
        logoDataUrl: null,
        primaryColor: null,
        footerLinks: [],
        hiddenModules: [],
      });
    }
    if (pathname === "/api/v1/auth/admin-principal") {
      return data({
        userId: "u_admin",
        displayName: "林致远",
        email: "lin.zhiyuan@qingqi.invalid",
        role: "admin",
      });
    }
    if (pathname === "/api/v1/auth/me") {
      return data({
        id: "u_admin",
        displayName: "林致远",
        email: "lin.zhiyuan@qingqi.invalid",
        canAccessAdmin: true,
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });

  await page.route("**/v1/admin/**", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const path = url.pathname;

    if (path === "/v1/admin/control/access") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          envelope({
            allowed: true,
            canTransferRuntimeConfig: false,
            actor: {
              userId: "u_admin",
              displayName: "林致远",
              email: "lin.zhiyuan@qingqi.invalid",
            },
          }),
        ),
      });
    }
    if (path === "/v1/admin/skills/access") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(envelope({ allowed: true })),
      });
    }
    if (path === "/v1/admin/control/branding") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(envelope({ productName: "Hoox" })),
      });
    }
    if (path === "/v1/admin/control/user-app") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(envelope({ enabled: true })),
      });
    }
    if (path === "/v1/admin/control/integrations/tenants") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          envelope({
            items: [
              {
                tenantId: "tenant_east_ops",
                displayName: "华东单车运营空间",
                kind: "team",
                isDefault: true,
              },
              {
                tenantId: "tenant_pudong_ops",
                displayName: "浦东运营空间",
                kind: "team",
                isDefault: false,
              },
            ],
          }),
        ),
      });
    }
    if (path === "/v1/admin/control/agent-definitions") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          envelope({
            items: [
              {
                definition: { id: "agent_dispatch", status: "published" },
                revision: {
                  id: "rev_14",
                  revision: 14,
                  displayName: "华东单车调度助手",
                  status: "published",
                },
              },
              {
                definition: { id: "agent_refund", status: "published" },
                revision: {
                  id: "rev_9",
                  revision: 9,
                  displayName: "骑行客诉与退费专员",
                  status: "published",
                },
              },
            ],
            skillOptions: [],
            canManage: true,
            builtinToolLimit: [],
            pinnedModelOptions: [],
            externalToolOptions: [],
          }),
        ),
      });
    }
    if (path === "/v1/admin/control/evaluation-suites" && method === "GET") {
      return route.fulfill({ json: envelope({ items: [], canCreate: true }) });
    }
    if (path === "/v1/admin/control/evaluation-suites" && method === "POST") {
      expect(route.request().postDataJSON()).toEqual({ name: "示例评测集", description: "" });
      return route.fulfill({
        json: envelope({ suiteId: "suite_example", name: "示例评测集", status: "active" }),
      });
    }
    if (path === "/v1/admin/control/evaluations/import-sources/drafts") {
      const { items } = route.request().postDataJSON() as {
        items: { tenantId: string; runId: string }[];
      };
      return route.fulfill({
        json: envelope({
          items: items.map((item) => ({
            ...item,
            status: "ready",
            name: "工具使用有误",
            assertions: [],
            priorTurns: [],
            limitations: [],
          })),
        }),
      });
    }
    if (path === "/v1/admin/control/evaluation-suites/suite_example/import-cases") {
      const { items } = route.request().postDataJSON() as {
        items: { tenantId: string; runId: string; assertions: unknown[] }[];
      };
      expect(items).toHaveLength(1);
      expect(items[0]?.assertions).toEqual([]);
      return route.fulfill({
        json: envelope({
          suiteId: "suite_example",
          contentVersion: 2,
          items: items.map(({ tenantId, runId }) => ({
            tenantId,
            runId,
            status: "added",
            caseId: "case_example",
          })),
        }),
      });
    }
    const agent = agentDetailMock(path, "agent_dispatch", "华东单车调度助手", 14);
    if (agent) return route.fulfill({ json: envelope(agent) });
    if (path === "/v1/admin/control/runs" && method === "POST") {
      const body = route.request().postDataJSON() as {
        tenantId?: string;
        screeningCategory?: string;
        screeningStatus?: string;
      };
      const items = runsData.filter((run) => {
        if (body.tenantId && run.tenantId !== body.tenantId) return false;
        if (body.screeningCategory === "has_issue") {
          return Boolean(
            run.screening?.category &&
              run.screening.category !== "no_issue" &&
              run.screening.category !== "insufficient_evidence",
          );
        }
        if (body.screeningCategory) return run.screening?.category === body.screeningCategory;
        if (body.screeningStatus === "not_screened") return !run.screening;
        return true;
      });
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(envelope({ items, contentAccess: true })),
      });
    }
    if (path.startsWith("/v1/admin/control/runs/tenant_east_ops/run_binjiang_route")) {
      return route.fulfill({
        json: envelope({
          run: { ...runsData[2], screening: batchResults.items[2].screening, attempts: [] },
          contentAccess: true,
          auditId: "audit_demo_provider",
          timeline: { records: [] },
        }),
      });
    }
    if (path.startsWith("/v1/admin/control/runs/tenant_east_ops/run_xujiahui_peak")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          envelope({
            run: {
              ...runsData[0],
              attempts: [
                {
                  attemptId: "att_dispatch_1",
                  status: "succeeded",
                  stage: "finished",
                  createdAt: "2026-12-17T00:42:01.000Z",
                },
              ],
              screening: batchResults.items[0].screening,
            },
            attemptId: "att_dispatch_1",
            contentAccess: true,
            auditId: "audit_demo_1",
            timeline: {
              records: [
                {
                  id: "ev-2",
                  sequence: 2,
                  endSequence: 2,
                  step: 1,
                  kind: "tool",
                  event: "tool.completed",
                  summary: "查询地铁口潮汐缺口（返回 6 位网格编号 310104）",
                  status: "succeeded",
                  startedAt: "2026-12-17T00:42:03.000Z",
                  detail: { grid_code: "310104", station: "徐家汇站 9 号口", shortage: 64 },
                },
                {
                  id: "ev-3",
                  sequence: 3,
                  endSequence: 3,
                  step: 2,
                  kind: "tool",
                  event: "tool.failed",
                  summary: "生成调运工单（参数校验 400）",
                  status: "failed",
                  startedAt: "2026-12-17T00:42:05.000Z",
                  detail: {
                    input: { crew: "华东三组", target_grid_code: "徐家汇-美罗城", bike_count: 64 },
                    error: "HTTP 400: target_grid_code must be a 6-digit standard grid code",
                  },
                },
                {
                  id: "ev-4",
                  sequence: 4,
                  endSequence: 4,
                  step: 3,
                  kind: "assistant",
                  event: "message",
                  summary: "模型回复",
                  status: "completed",
                  startedAt: "2026-12-17T00:42:11.000Z",
                  detail: {
                    text: "已梳理早高峰缺口最紧迫的 3 个地铁口，并向华东三组派发对应调运工单。",
                  },
                },
              ],
              stats: {
                eventCount: 4,
                recordCount: 3,
                modelSteps: 2,
                toolCalls: 2,
                failedToolCalls: 1,
                errors: 1,
                durationMs: 8400,
              },
            },
          }),
        ),
      });
    }
    if (path === "/v1/admin/control/run-screenings/groups") {
      return route.fulfill({ json: envelope({ items: [groupSummary] }) });
    }
    if (path === "/v1/admin/control/run-screenings/settings") {
      if (method === "PUT") {
        const body = route.request().postDataJSON() as {
          apiKey?: string | null;
          automatic?: { enabled: boolean; agentDefinitionIds: string[] };
        };
        settingsState = {
          ...settingsState,
          credentialConfigured:
            body.apiKey === null
              ? false
              : Boolean(body.apiKey || settingsState.credentialConfigured),
          automatic: body.automatic ?? settingsState.automatic,
        };
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(envelope(settingsState)),
      });
    }
    if (path === "/v1/admin/control/run-screenings/groups/preview") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          envelope({
            matchedRuns: 842,
            suspiciousRuns: 96,
            plannedRuns: 842,
            maximumRuns: 1000,
            spaces: [{ tenantId: "tenant_east_ops", matchedRuns: 842, plannedRuns: 842 }],
            confirmation: "c".repeat(64),
            credentialConfigured: settingsState.credentialConfigured,
            estimatedInputTokens: 6_736_000,
            estimatedCostUsd: 0.67,
            inputUsdPerMillion: 0.1,
          }),
        ),
      });
    }
    if (path === "/v1/admin/control/run-screenings/tenant_east_ops/batches") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(envelope({ items: [batchSummary] })),
      });
    }
    if (path === "/v1/admin/control/run-screenings/tenant_east_ops/trends") {
      const counts = {
        eligible: 12,
        screened: 10,
        full: 8,
        completionApplicable: 7,
        completionJudged: 6,
        completed: 4,
        qualityBands: [0, 1, 1, 3, 2],
        constraintsJudged: 5,
        violations: 1,
        factsJudged: 4,
        conflicts: 1,
      };
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          envelope({
            from: "2026-12-12T00:00:00Z",
            to: "2026-12-19T14:00:00Z",
            totalVersions: 2,
            questionSetVersion: "full-context-v3",
            versions: [7, 6].map((revision) => ({
              agentDefinitionId: "agent_dispatch",
              agentRevisionId: `raw_revision_${revision}`,
              agentName: "华东单车调度助手",
              revision,
              counts,
              categories: { tool: 2, instructions: 1 },
              days: [{ date: "2026-12-15", ...counts }],
            })),
          }),
        ),
      });
    }
    if (path === "/v1/admin/control/run-screenings/tenant_east_ops/batches/batch_dec_peak") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(envelope(batchSummary)),
      });
    }
    if (
      path === "/v1/admin/control/run-screenings/tenant_east_ops/batches/batch_dec_peak/results"
    ) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(envelope(batchResults)),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(envelope({ items: [] })),
    });
  });

  async function assertRowsNotClipped(page: Page): Promise<void> {
    await expect
      .poll(() =>
        page.evaluate(() => {
          const wrap = document.querySelector<HTMLElement>(".runs-table-wrap");
          const open = wrap?.querySelector<HTMLElement>("tbody .runs-cell-open button");
          if (!wrap || !open) return 999;
          return Math.max(
            wrap.scrollWidth - wrap.clientWidth,
            open.getBoundingClientRect().right - wrap.getBoundingClientRect().right,
          );
        }),
      )
      .toBeLessThanOrEqual(1);
  }

  async function pickOption(label: string, option: string) {
    await page.getByRole("combobox", { name: label }).click();
    await page
      .locator(".admin-dropdown-popover:visible")
      .getByRole("option", { name: option })
      .click();
  }

  // 1. 中文·日间：Agent 的运行记录页签（各宽度下行尾按钮都不被截断）。
  // 带 Agent 的旧列表网址转到这里。
  await page.goto("/admin/runs?agentDefinitionId=agent_dispatch");
  await expect(page).toHaveURL(/\/agent-definitions\/agent_dispatch\?tab=runs$/u);
  const table = page.locator(".runs-table");
  await expect(table.getByText(runsData[0].userInput)).toBeVisible();
  // 成员在别人的团队对话里发起时，同时标出对话创建者。
  await expect(
    table
      .locator(".runs-sub span")
      .filter({ hasText: "对话创建者" })
      .filter({ hasText: "zhou.yutong@qingqi.invalid" }),
  ).toBeVisible();
  await expect(table.getByText("工具参数不合理").first()).toBeVisible();
  const screeningRequest = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname.endsWith("/v1/admin/control/runs") &&
      request.method() === "POST" &&
      request.postDataJSON().screeningCategory === "has_issue",
  );
  await page.getByRole("button", { name: "全部有问题", exact: true }).click();
  const screeningQuery = (await screeningRequest).postDataJSON();
  expect(screeningQuery).toMatchObject({ agentDefinitionId: "agent_dispatch" });
  expect(screeningQuery).not.toHaveProperty("tenantId");
  await expect(table.getByText("浦东世纪大道站 4 号口", { exact: false })).toBeVisible();
  await expect(table.getByText("陆家嘴金融城片区", { exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: /更多筛选/ }).click();
  await expect(page.locator(".runs-filter-workspace")).toContainText("全部空间");
  await saveScreenshot(page, info, "admin-zh-CN-runs-all-workspaces-classified.png");
  await page.getByRole("button", { name: "全部记录", exact: true }).click();
  await expect(table.getByText("陆家嘴金融城片区", { exact: false })).toBeVisible();
  const metricRequest = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname.endsWith("/v1/admin/control/runs") &&
      request.method() === "POST" &&
      request.postDataJSON().screeningMetric === "incomplete",
  );
  await pickOption("全部质量指标", "没完成");
  expect((await metricRequest).postDataJSON()).toMatchObject({ screeningMetric: "incomplete" });
  await page.getByRole("button", { name: "全部记录", exact: true }).click();
  await page.getByRole("button", { name: /收起筛选/ }).click();
  await assertRowsNotClipped(page);
  await saveScreenshot(page, info, "01-runs-zh-1440.png");

  await page.setViewportSize({ width: 1280, height: 800 });
  await assertRowsNotClipped(page);
  await saveScreenshot(page, info, "01b-runs-zh-1280.png");

  await page.setViewportSize({ width: 1440, height: 960 });
  await chooseLanguage(page, "English");
  await expect(table.getByText("Invalid tool parameters").first()).toBeVisible();
  await assertRowsNotClipped(page);
  await saveScreenshot(page, info, "01c-runs-en-1440.png");

  await page.setViewportSize({ width: 1280, height: 800 });
  await assertRowsNotClipped(page);
  await saveScreenshot(page, info, "01d-runs-en-1280.png");

  await page.setViewportSize({ width: 1024, height: 840 });
  await assertRowsNotClipped(page);

  await page.setViewportSize({ width: 1440, height: 960 });
  await chooseLanguage(page, "中文");
  await expect(table.getByText("工具参数不合理").first()).toBeVisible();

  // 2. 中文·日间：点问题标记打开证据与人工改类抽屉
  await table.locator(".screening-pill.is-action").first().click();
  await expect(page.getByText("问题起点")).toBeVisible();
  await saveScreenshot(page, info, "02-evidence-drawer-zh-light.png");
  await page.getByRole("button", { name: "加入评测集", exact: true }).click();
  const importDialog = page.getByRole("dialog", { name: "加入评测集" });
  await importDialog.getByRole("textbox", { name: "评测集名称" }).fill("示例评测集");
  await importDialog.getByRole("button", { name: "加入", exact: true }).click();
  await expect(importDialog.getByRole("status")).toHaveText("已加入 1 条，还没有检查项");
  await saveScreenshot(page, info, "admin-zh-CN-add-run-without-checks.png");
  await importDialog.getByRole("button", { name: "打开评测集" }).click();
  await expect(page).toHaveURL(/\/admin\/evaluations\/suite_example(?:\/cases)?$/u);

  // 3. 中文·日间：旧批次网址转到所属 Agent 里的批次详情页（KPI + 分类分布 + 原因与证据）
  await page.goto("/admin/evaluations/screening/tenant_east_ops/batch_dec_peak");
  await expect(page).toHaveURL(
    /\/agent-definitions\/agent_dispatch\?tab=runs&screen=1&batch=batch_dec_peak&batchSpace=tenant_east_ops$/u,
  );
  await expect(page.getByText("问题分类分布")).toBeVisible();
  await expect(page.getByText("所属空间：华东单车运营空间")).toBeVisible();
  await expect(page.getByText("已达到 Decision API 配额", { exact: false })).toBeVisible();
  await expect(page.getByText("89%", { exact: true })).toHaveCount(0);
  await expect(page.getByText("现有证据不足以确认归因。")).toHaveCount(0);
  await saveScreenshot(page, info, "admin-zh-CN-run-screening-batch.png", true);
  await page
    .getByRole("row")
    .filter({ hasText: "已达到 Decision API 配额" })
    .getByRole("button", { name: "定位证据" })
    .click();
  await expect(
    page.getByRole("dialog").getByText("供应商 HTTP 429", { exact: false }),
  ).toBeVisible();
  await saveScreenshot(page, info, "admin-zh-CN-run-screening-provider-error.png");

  // 4. 英文·日间：「平台管理」里的筛查设置（Gemini API Key 外发提示 + 全量筛查开关与费用估算）
  await page.goto("/admin/run-screening");
  await chooseLanguage(page, "English");
  await expect(page.getByRole("heading", { name: "Run screening settings" })).toBeVisible();
  await expect(page.getByText("One setting for the whole platform")).toBeVisible();
  await page.getByRole("button", { name: "Set per Agent" }).click();
  const fullContextRadio = page.getByRole("radio", { name: "Full context" });
  await fullContextRadio.check();
  await expect(fullContextRadio).toBeChecked();
  const redactSwitch = page.getByRole("switch", { name: "Redact user content" });
  await redactSwitch.click();
  await expect(redactSwitch).not.toBeChecked();
  const filesSwitch = page.getByRole("switch", {
    name: "Send attachment and deliverable contents",
  });
  await filesSwitch.click();
  await expect(filesSwitch).toBeChecked();
  await saveScreenshot(page, info, "04-settings-en-light.png", true);

  // 质量趋势锁定当前 Agent。
  await page.goto("/admin/agent-definitions/agent_dispatch?tab=runs&screen=1");
  await page.getByText("Quality trends", { exact: true }).click();
  await expect(
    page.getByRole("columnheader", { name: "Completion rate", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /Version 7/ })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Question set" })).toBeVisible();
  await expect(page.getByText("v3", { exact: true })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Completion abstention" })).toBeVisible();
  await expect(page.getByText("raw_revision_7")).toHaveCount(0);
  await page.getByRole("button", { name: /Version 6/ }).click();
  await expect(page.getByRole("button", { name: /Version 6/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByText("Factual conflict rate", { exact: true }).last().click();
  await expect(page.getByText(/25% \(1 \/ 4\) · 12 eligible runs/)).toBeVisible();
  await saveScreenshot(page, info, "admin-en-run-screening-trends.png", true);
  await chooseLanguage(page, "中文");
  await expect(page.getByRole("columnheader", { name: "回复质量分布" })).toBeVisible();
  await expect(page.getByRole("button", { name: /版本 6/ })).toBeVisible();
  await saveScreenshot(page, info, "admin-zh-CN-run-screening-trends.png", true);

  // 5. 英文·夜间（Neutral Graphite）：运行筛查批次结果页
  await chooseLanguage(page, "English");
  await chooseTheme(page, "dark");
  await page.goto("/admin/evaluations/screening/tenant_east_ops/batch_dec_peak");
  await expect(page.getByText("Category breakdown")).toBeVisible();
  await expect(page.getByText("Workspace: 华东单车运营空间")).toBeVisible();
  await expect(page.getByText("Decision API quota reached", { exact: false })).toBeVisible();
  await saveScreenshot(page, info, "admin-en-run-screening-batch.png", true);
  await page
    .getByRole("row")
    .filter({ hasText: "Decision API quota reached" })
    .getByRole("button", { name: "Inspect evidence" })
    .click();
  await expect(
    page.getByRole("dialog").getByText("Provider HTTP 429", { exact: false }),
  ).toBeVisible();
  await saveScreenshot(page, info, "admin-en-run-screening-provider-error.png");
});

test("发起筛查对话框：0 匹配说明（长空间名 1440/390 中英文）与单选 Agent 后直接切 24 小时", async ({
  page,
}, info) => {
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
    },
    {
      key: SESSION_KEY,
      value: JSON.stringify({
        accessToken: "hoox_session_admin_demo",
        expiresAt: "2099-12-31T23:59:59.000Z",
      }),
    },
  );

  const longWorkspaceName =
    "华东大区政企公文与协同办公自动化测试示范工作空间（demo-admin-long-workspace@hoox.aisay.cc）";
  let launchedScope: Record<string, unknown> | undefined;

  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_api", data: value } });
    if (pathname === "/api/v1/installation") return data({ initialized: true });
    if (pathname === "/api/v1/public/branding") {
      return data({
        productName: "Hoox",
        logoDataUrl: null,
        primaryColor: null,
        footerLinks: [],
        hiddenModules: [],
      });
    }
    if (pathname === "/api/v1/auth/admin-principal") {
      return data({
        userId: "u_admin",
        displayName: "林致远",
        email: "lin.zhiyuan@qingqi.invalid",
        role: "admin",
      });
    }
    if (pathname === "/api/v1/auth/me") {
      return data({
        id: "u_admin",
        displayName: "林致远",
        email: "lin.zhiyuan@qingqi.invalid",
        canAccessAdmin: true,
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });

  await page.route("**/v1/admin/**", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const path = url.pathname;
    if (path === "/v1/admin/control/access") {
      return route.fulfill({
        json: envelope({
          allowed: true,
          canTransferRuntimeConfig: false,
          actor: {
            userId: "u_admin",
            displayName: "林致远",
            email: "lin.zhiyuan@qingqi.invalid",
          },
        }),
      });
    }
    if (path === "/v1/admin/skills/access")
      return route.fulfill({ json: envelope({ allowed: true }) });
    if (path === "/v1/admin/control/branding")
      return route.fulfill({ json: envelope({ productName: "Hoox" }) });
    if (path === "/v1/admin/control/user-app")
      return route.fulfill({ json: envelope({ enabled: true }) });
    if (path === "/v1/admin/control/integrations/tenants") {
      return route.fulfill({
        json: envelope({
          items: [
            {
              tenantId: "tenant_long_empty",
              displayName: longWorkspaceName,
              kind: "team",
              isDefault: true,
            },
            {
              tenantId: "tenant_live_data",
              displayName: "lin.zhiyuan@example.com",
              kind: "personal",
              isDefault: false,
            },
          ],
        }),
      });
    }
    if (path === "/v1/admin/control/agent-definitions") {
      return route.fulfill({
        json: envelope({
          items: [
            {
              definition: { id: "agent_default", status: "published" },
              revision: {
                id: "rev_1",
                revision: 1,
                displayName: "Hoox 默认助手",
                status: "published",
              },
            },
            {
              definition: { id: "agent_friday", status: "published" },
              revision: {
                id: "rev_2",
                revision: 2,
                displayName: "Friday Review Assistant",
                status: "published",
              },
            },
            {
              definition: { id: "agent_doc", status: "published" },
              revision: {
                id: "rev_3",
                revision: 3,
                displayName: "公文办公助手",
                status: "published",
              },
            },
            {
              definition: { id: "agent_bike", status: "published" },
              revision: {
                id: "rev_4",
                revision: 4,
                displayName: "单车运营分析师",
                status: "published",
              },
            },
          ],
          skillOptions: [],
          canManage: true,
          builtinToolLimit: [],
          pinnedModelOptions: [],
          externalToolOptions: [],
        }),
      });
    }
    const agent = agentDetailMock(path, "agent_default", "Hoox 默认助手", 1);
    if (agent) return route.fulfill({ json: envelope(agent) });
    if (path === "/v1/admin/control/run-screenings/settings") {
      return route.fulfill({
        json: envelope({
          credentialConfigured: true,
          automatic: { enabled: false, agentDefinitionIds: [] },
          disclosure: { zh: "脱敏后发送给 Google", en: "Sent redacted to Google" },
        }),
      });
    }
    if (path.endsWith("/batches")) {
      return route.fulfill({ json: envelope({ items: [] }) });
    }
    if (path === "/v1/admin/control/run-screenings/groups/preview" && method === "POST") {
      const body = route.request().postDataJSON() as { tenantId?: string };
      const matched = body.tenantId === "tenant_live_data" ? 6 : 0;
      return route.fulfill({
        json: envelope({
          matchedRuns: matched,
          suspiciousRuns: matched > 0 ? 1 : 0,
          plannedRuns: matched,
          maximumRuns: 1000,
          spaces:
            matched > 0
              ? [{ tenantId: "tenant_live_data", matchedRuns: matched, plannedRuns: matched }]
              : [],
          confirmation: "c".repeat(64),
          credentialConfigured: true,
          estimatedInputTokens: matched * 3000,
          estimatedCostUsd: (matched * 3000 * 0.1) / 1_000_000,
          inputUsdPerMillion: 0.1,
        }),
      });
    }
    if (path === "/v1/admin/control/run-screenings/groups" && method === "POST") {
      launchedScope = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        status: 202,
        json: envelope({
          id: "group_live_1",
          spaces: [{ tenantId: "tenant_live_data", batchId: "batch_live_1", total: 6 }],
          createdAt: "2026-12-23T17:43:56.000Z",
          status: "queued",
          scope: launchedScope,
          total: 6,
          processed: 0,
          issues: 0,
          failed: 0,
          cancelled: 0,
          inputTokens: 0,
        }),
      });
    }
    return route.fulfill({ json: envelope({ items: [] }) });
  });

  async function assertDrawerFitsViewport() {
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const body = document.querySelector<HTMLElement>(".ant-drawer-body");
          const content = document.querySelector<HTMLElement>(".ant-drawer-content-wrapper");
          const rect = content?.getBoundingClientRect();
          return {
            bodyOverflow: body ? body.scrollWidth - body.clientWidth : 999,
            rightOverflow: rect ? rect.right - window.innerWidth : 999,
            leftUnderflow: rect ? -rect.left : 999,
          };
        }),
      )
      .toEqual({
        bodyOverflow: expect.any(Number),
        rightOverflow: expect.any(Number),
        leftUnderflow: expect.any(Number),
      });
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const body = document.querySelector<HTMLElement>(".ant-drawer-body");
          const content = document.querySelector<HTMLElement>(".ant-drawer-content-wrapper");
          const rect = content?.getBoundingClientRect();
          if (!body || !rect) return 999;
          return Math.max(
            body.scrollWidth - body.clientWidth,
            rect.right - window.innerWidth,
            -rect.left,
          );
        }),
      )
      .toBeLessThanOrEqual(1);
  }

  // 分段选项（时间范围、抽样方式）每一项都要完整落在抽屉内容区内，文字不能被裁掉。
  async function assertSegmentsVisible() {
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const body = document.querySelector(".ant-drawer-body")?.getBoundingClientRect();
          const items = [...document.querySelectorAll(".ant-drawer-body .ant-segmented-item")];
          if (!body || items.length === 0) return ["missing"];
          return items
            .filter((item) => {
              const rect = item.getBoundingClientRect();
              const label = item.querySelector<HTMLElement>(".ant-segmented-item-label");
              return (
                rect.left < body.left - 1 ||
                rect.right > body.right + 1 ||
                !label ||
                label.scrollWidth > label.clientWidth + 1
              );
            })
            .map((item) => item.textContent);
        }),
      )
      .toEqual([]);
  }

  async function pickWorkspace(name: string) {
    await page.getByRole("dialog").locator(".ant-select").first().click();
    await clickSelectOption(page, name);
  }

  // 1440px 中文：长空间名 + 0 匹配说明
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/admin/agent-definitions/agent_default?tab=runs&screen=1");
  await page.getByRole("button", { name: "发起筛查" }).click();
  const dialog = page.getByRole("dialog");
  // 从 Agent 里发起时预选它。
  await expect(dialog.locator(".ant-select").last()).toContainText("Hoox 默认助手");
  await expect(dialog.locator(".ant-select").first()).toContainText("全部空间");
  await pickWorkspace(longWorkspaceName);
  await expect(dialog.getByRole("status")).toContainText("不含试跑与评测");
  await expect(dialog.getByRole("status")).toContainText("换一个所属空间");
  await expect(dialog.getByRole("button", { name: "开始筛查" })).toBeDisabled();
  await assertDrawerFitsViewport();
  await saveScreenshot(page, info, "launch-zero-zh-1440.png");

  // 390px 中文：长空间名 + 0 匹配说明
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog.locator(".ant-select").first()).toContainText(longWorkspaceName);
  await expect(dialog.getByRole("status")).toContainText("不含试跑与评测");
  await assertDrawerFitsViewport();
  await assertSegmentsVisible();
  await saveScreenshot(page, info, "launch-zero-zh-390.png");
  await dialog.getByRole("status").scrollIntoViewIfNeeded();
  await saveScreenshot(page, info, "launch-zero-zh-390-bottom.png");

  // 切英文检查 1440px 与 390px
  await page.setViewportSize({ width: 1440, height: 900 });
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toBeHidden();
  await chooseLanguage(page, "English");
  await page.getByRole("button", { name: "Start screening" }).click();
  await pickWorkspace(longWorkspaceName);
  await expect(dialog.locator(".ant-select").first()).toContainText(longWorkspaceName);
  await expect(dialog.getByRole("status")).toContainText("excludes playground and evaluations");
  await assertDrawerFitsViewport();
  await saveScreenshot(page, info, "launch-zero-en-1440.png");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog.getByRole("status")).toContainText("pick another workspace");
  await assertDrawerFitsViewport();
  await assertSegmentsVisible();
  await saveScreenshot(page, info, "launch-zero-en-390.png");
  await dialog.getByRole("status").scrollIntoViewIfNeeded();
  await saveScreenshot(page, info, "launch-zero-en-390-bottom.png");

  // F-06 回归：加选一个 Agent 后下拉立即收起，紧接着点击「最近 24 小时」不会误选其他 Agent
  await page.setViewportSize({ width: 1440, height: 900 });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await chooseLanguage(page, "中文");
  await page.getByRole("button", { name: "发起筛查" }).click();
  await pickWorkspace("lin.zhiyuan@example.com");
  await expect(dialog.locator(".ant-select").first()).toContainText("lin.zhiyuan@example.com");

  await dialog.locator(".ant-select").last().click();
  await clickSelectOption(page, "公文办公助手");
  await expect(page.locator(".ant-select-dropdown:visible")).toHaveCount(0);
  await dialog.getByText("最近 24 小时", { exact: true }).click();
  // 抽屉里的估算仍是一整块底色，逐项成卡只用在平台设置页。
  await expect(dialog.locator(".screening-estimate-grid > div").first()).toHaveCSS(
    "border-top-width",
    "0px",
  );
  await dialog.getByRole("button", { name: "开始筛查" }).click();

  await expect.poll(() => launchedScope).toBeDefined();
  expect(launchedScope?.agentDefinitionIds).toEqual(["agent_default", "agent_doc"]);
  const hours =
    (Date.parse(String(launchedScope?.createdTo)) -
      Date.parse(String(launchedScope?.createdFrom))) /
    3_600_000;
  expect(hours).toBeGreaterThan(23.5);
  expect(hours).toBeLessThan(24.5);
});

test("跨空间筛查界面在 1440 与 390 宽度下用长名称可读", async ({ page }, info) => {
  await page.addInitScript(({ key, value }) => window.localStorage.setItem(key, value), {
    key: SESSION_KEY,
    value: JSON.stringify({
      accessToken: "hoox_session_admin_demo",
      expiresAt: "2099-12-31T23:59:59.000Z",
    }),
  });
  const teamName = "华东大区政企公文与协同办公自动化测试示范工作空间（第二运营分中心）";
  const personalName = "alexandra.montgomery-richardson@long-company-domain.example.com";
  const spaces = [
    { tenantId: "tenant_team", batchId: "batch_a", total: 40 },
    { tenantId: "tenant_person", batchId: "batch_b", total: 12 },
  ];
  const counts = {
    createdAt: "2026-12-18T03:40:00.000Z",
    status: "completed",
    total: 52,
    processed: 52,
    issues: 3,
    failed: 0,
    cancelled: 0,
    inputTokens: 412_000,
  };
  const scope = {
    createdFrom: "2026-12-11T00:00:00.000Z",
    createdTo: "2026-12-18T00:00:00.000Z",
    selection: "suspect",
    limit: 100,
  };
  const group = { ...counts, id: "group_long", scope, spaces };
  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) => route.fulfill({ json: envelope(value) });
    if (pathname === "/api/v1/installation") return data({ initialized: true });
    if (pathname === "/api/v1/public/branding")
      return data({
        productName: "Hoox",
        logoDataUrl: null,
        primaryColor: null,
        footerLinks: [],
        hiddenModules: [],
      });
    const user = { displayName: "Admin", email: "admin@example.com" };
    if (pathname === "/api/v1/auth/admin-principal")
      return data({ userId: "u_admin", role: "admin", ...user });
    if (pathname === "/api/v1/auth/me")
      return data({ id: "u_admin", canAccessAdmin: true, ...user });
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });
  let failPreview = false;
  await page.route("**/v1/admin/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const data = (value: unknown) => route.fulfill({ json: envelope(value) });
    if (path === "/v1/admin/control/access")
      return data({
        allowed: true,
        canTransferRuntimeConfig: false,
        actor: { userId: "u_admin", displayName: "Admin", email: "admin@example.com" },
      });
    if (path === "/v1/admin/control/integrations/tenants")
      return data({
        items: [
          { tenantId: "tenant_team", displayName: teamName, kind: "team", isDefault: true },
          { tenantId: "tenant_person", displayName: personalName, kind: "personal" },
        ],
      });
    const agent = agentDetailMock(path, "agent_long", "调运助手", 1);
    if (agent) return data(agent);
    if (path === "/v1/admin/control/agent-definitions")
      return data({
        items: [
          {
            definition: { id: "agent_long", status: "published", currentRevisionId: "rev_1" },
            revision: { id: "rev_1", revision: 1, displayName: "调运助手", status: "published" },
          },
        ],
        skillOptions: [],
        canManage: true,
        builtinToolLimit: [],
        pinnedModelOptions: [],
        externalToolOptions: [],
      });
    if (path.endsWith("/run-screenings/settings"))
      return data({
        credentialConfigured: true,
        automatic: { enabled: true, agentDefinitionIds: [], allSpaces: false },
        disclosure: { zh: "", en: "" },
      });
    if (path.endsWith("/run-screenings/groups/preview") && failPreview) return route.abort();
    if (path.endsWith("/run-screenings/groups/preview"))
      return data({
        matchedRuns: 3200,
        suspiciousRuns: 96,
        plannedRuns: 100,
        maximumRuns: 1000,
        spaces: spaces.map(({ tenantId }) => ({ tenantId, matchedRuns: 1600, plannedRuns: 50 })),
        credentialConfigured: true,
        estimatedInputTokens: 800_000,
        estimatedCostUsd: 0.08,
        inputUsdPerMillion: 0.1,
        confirmation: "c".repeat(64),
      });
    if (path.endsWith("/run-screenings/groups")) return data({ items: [group] });
    if (path.endsWith("/groups/group_long")) return data(group);
    if (path.endsWith("/groups/group_long/results"))
      return data({
        items: spaces.map(({ tenantId, batchId }) => ({
          tenantId,
          batchId,
          runId: `run_${batchId}`,
          screening: { status: "completed", category: "tool", source: "decision" },
          run: {
            threadTitle: "导出上个月各片区的租借量",
            userInput: "导出上个月各片区的租借量，发我一份表格。",
            agentDefinitionId: null,
            agentRevisionId: null,
            status: "succeeded",
            origin: "normal",
            createdAt: "2026-12-17T00:42:00.000Z",
          },
        })),
      });
    if (path.endsWith("/batches"))
      return data({
        items: [
          {
            ...counts,
            id: "batch_single",
            tenantId: "tenant_team",
            scope: { ...scope, tenantId: "tenant_team" },
          },
        ],
      });
    return data({ items: [] });
  });

  async function assertNoPageOverflow() {
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
      .toBeLessThanOrEqual(1);
  }

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await page.goto("/admin/agent-definitions/agent_long?tab=runs&screen=1");
    const toggle = page.getByRole("button", { name: /^展开或收起批次/u }).first();
    await toggle.click();
    await expect(page.getByRole("button", { name: "查看结果" })).toBeVisible();
    await expect(page.getByText("检出问题的运行", { exact: false })).toBeVisible();
    await assertNoPageOverflow();
    await saveScreenshot(page, info, `one-key-list-${width}.png`, true);

    await page.getByRole("button", { name: "发起筛查" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("涉及空间")).toBeVisible();
    const tops = await dialog.locator(".screening-limit-row > *").evaluateAll((items) =>
      items.map((item) => {
        const rect = item.getBoundingClientRect();
        return Math.round(rect.top + rect.height / 2);
      }),
    );
    expect(tops).toHaveLength(4);
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(2);
    await saveScreenshot(page, info, `one-key-launch-${width}.png`);
    await dialog.locator("#screening-limit").fill("2000");
    await expect(dialog.getByText("单批最多 1000 条", { exact: false })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "开始筛查" })).toBeDisabled();
    await dialog.getByText("单批最多 1000 条", { exact: false }).scrollIntoViewIfNeeded();
    await saveScreenshot(page, info, `one-key-launch-limit-${width}.png`);
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toBeHidden();

    failPreview = true;
    await page.getByRole("button", { name: "发起筛查" }).click();
    await expect(dialog.getByText("预览失败，暂时不能开始筛查")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "开始筛查" })).toBeDisabled();
    await dialog.getByRole("button", { name: "重试" }).scrollIntoViewIfNeeded();
    await saveScreenshot(page, info, `one-key-preview-failed-${width}.png`);
    failPreview = false;
    await dialog.getByRole("button", { name: "重试" }).click();
    await expect(dialog.getByRole("button", { name: "开始筛查" })).toBeEnabled();
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole("button", { name: /设置在平台管理/u }).click();
    await expect(page).toHaveURL(/\/admin\/run-screening$/u);
    await expect(page.getByText("所有空间共用此密钥", { exact: false })).toBeVisible();
    await assertNoPageOverflow();
    await saveScreenshot(page, info, `one-key-settings-${width}.png`);
    await page.getByText("只覆盖升级前已开启的空间", { exact: false }).scrollIntoViewIfNeeded();
    await saveScreenshot(page, info, `one-key-settings-auto-${width}.png`);

    await page.goto("/admin/evaluations/screening/groups/group_long");
    await expect(page.getByText(personalName).first()).toBeVisible();
    await assertNoPageOverflow();
    await saveScreenshot(page, info, `one-key-group-${width}.png`, true);
  }

  await chooseLanguage(page, "English");
  await page.goto("/admin/agent-definitions/agent_long?tab=runs&screen=1");
  await page
    .getByRole("button", { name: /^Show or hide batch/u })
    .first()
    .click();
  await expect(page.getByRole("button", { name: "View results" })).toBeVisible();
  await assertNoPageOverflow();
  await saveScreenshot(page, info, "one-key-list-en-390.png", true);
  await page.getByRole("button", { name: "Start screening" }).click();
  await expect(page.getByRole("dialog").getByText("All workspaces")).toBeVisible();
  await saveScreenshot(page, info, "one-key-launch-en-390.png");
});
