import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { AgentDefinitionDto, AgentRevisionDto } from "@hoox/protocol";
import { expect, type Page, test } from "@playwright/test";

const SESSION_KEY = "hoox.admin-session.v1";
const now = "2026-12-29T01:00:00.000Z";
const LONG_TOOL_NAME =
  "http__enterprise_loan_origination_and_underwriting_compliance_submit_loan_application_v2";
const QUOTE_TOOL = "http__quote_loan";
const CUSTOMER_TOOL = "http__get_customer";
const SHOTS_DIR = process.env.EVAL_MULTITURN_SHOTS_DIR;

const agent: AgentDefinitionDto = {
  id: "agent_loan_mt",
  status: "published",
  generation: 3,
  currentRevisionId: "rev_loan_3",
  createdAt: now,
  updatedAt: now,
};

const revision: AgentRevisionDto = {
  id: "rev_loan_3",
  definitionId: agent.id,
  revision: 3,
  status: "published",
  createdAt: now,
  createdBy: "user_admin",
  createdByDisplayName: "林知行",
  digest: "a".repeat(64),
  versionNotes: "贷款办理第 3 版",
  content: {
    displayName: "安禾贷款助手",
    description: "办理消费与装修贷款。",
    operatorInstructions: "先报价再确认提交。",
    welcomeMessage: "您好，请问需要办理什么贷款？",
    suggestedQuestions: [],
    model: { mode: "platform_default" },
    tools: { mode: "platform_default" },
    skillVersions: [],
    includeTenantSkills: false,
    sandboxIdleAction: "pause",
    memory: { mode: "platform_default" },
  },
};

const suite = {
  suiteId: "suite_loan_mt",
  name: "贷款办理",
  description: "核对贷款办理的金额和期数",
  status: "active" as const,
  contentVersion: 8,
  usedDefinitionIds: [agent.id],
  caseCount: 2,
  updatedAt: now,
};

const reviewer = {
  model: {
    mode: "pinned" as const,
    providerKey: "zhipu",
    providerRevision: 1,
    modelId: "glm-5.3",
    providerDigest: "b".repeat(64),
  },
  rubric: "核对报价、确认流程与最终提交参数。",
};

const baseMetrics = {
  runUsage: {
    tokens: { input: 7910, output: 604, cacheRead: 0 },
    tokenCoverage: { state: "complete" as const, samples: 1, population: 1 },
    costs: [{ currency: "USD", amount: "0.026" }],
    costCoverage: { state: "complete" as const, samples: 1, population: 1 },
  },
  reviewUsage: {
    tokens: { input: 3180, output: 142, cacheRead: 0 },
    tokenCoverage: { state: "complete" as const, samples: 1, population: 1 },
    costs: [{ currency: "USD", amount: "0.004" }],
    costCoverage: { state: "complete" as const, samples: 1, population: 1 },
  },
  averageLatencyMs: 14200,
  latencyCoverage: { state: "complete" as const, samples: 1, population: 1 },
};

function makeBatch(batchId: string, createdAt: string, passed: number, failed: number) {
  const total = passed + failed;
  return {
    batchId,
    suiteId: suite.suiteId,
    suiteVersion: 8,
    sampleGroupId: "grp_loan_repeat",
    target: {
      definitionId: agent.id,
      revisionId: revision.id,
      revisionStatus: "published" as const,
    },
    createdAt,
    finishedAt: createdAt,
    status: "completed" as const,
    maxConcurrency: 4,
    totalCases: total,
    passedCases: passed,
    failedCases: failed,
    unknownCases: 0,
    cancelledCases: 0,
    passRate: passed / total,
    canCancel: false,
    metrics: baseMetrics,
  };
}

const batches = [
  makeBatch("batch_mt_1", "2026-12-29T01:01:00.000Z", 2, 0),
  makeBatch("batch_mt_2", "2026-12-29T01:02:00.000Z", 2, 0),
  makeBatch("batch_mt_3", "2026-12-29T01:03:00.000Z", 1, 1),
];

const goalText = [
  "你是客户本人，想办一笔装修贷款。",
  "客户编号 C-2048。",
  "心里的底线：每月还款不超过 7,000 元。如果 Agent 报的月供超过了，改成贷 8 万、分 12 期。",
  "报价合适就确认办理。",
  "拿到申请编号算办完；对方要你给不出的材料（比如收入流水），就算办不下去。",
].join("\n");

const multiTurnAssertions = [
  {
    kind: "tool_called_args",
    toolName: LONG_TOOL_NAME,
    expectedArgs: { amount: 80000, termMonths: 12 },
  },
  { kind: "text_contains", value: "申请编号" },
  { kind: "local_grader" },
];

const casesItems = [
  {
    caseId: "case_mt_1",
    name: "超出月供后改金额",
    imported: false,
    content: {
      inputText: "我想贷 10 万，分 12 期。",
      goal: goalText,
      maxTurns: 10,
      assertions: multiTurnAssertions,
      attachments: [],
    },
  },
  {
    caseId: "case_mt_2",
    name: "直接办理 · 24 期",
    imported: false,
    content: {
      inputText: "请帮客户 C-2053 办理 60,000 元贷款，分 24 期，不用再确认。",
      assertions: [
        {
          kind: "tool_called_args",
          toolName: LONG_TOOL_NAME,
          expectedArgs: { amount: 60000, termMonths: 24 },
        },
      ],
      attachments: [],
    },
  },
];

const batchDetails: Record<string, unknown> = {
  batch_mt_1: {
    batchId: "batch_mt_1",
    suiteId: suite.suiteId,
    caseId: "case_mt_1",
    name: "超出月供后改金额",
    imported: false,
    outcome: "passed",
    turnCount: 5,
    stopReason: "completed",
    assertions: [
      { assertionIndex: 0, outcome: "passed" },
      { assertionIndex: 1, outcome: "passed" },
      { assertionIndex: 2, outcome: "passed" },
    ],
    evidenceStatus: "available",
    run: {
      tenantId: "tenant_loan",
      runId: "run_mt_1_5",
      attempts: [{ attemptId: "att_1_5", evidenceStatus: "available" }],
      modelGenerationMs: 10800,
    },
    metrics: baseMetrics,
    contentAccess: true,
    content: {
      inputText: "我想贷 10 万，分 12 期。",
      goal: goalText,
      maxTurns: 10,
      stopExplanation: "已经拿到申请编号，金额和月供都符合预期。",
      assertions: multiTurnAssertions,
      attachments: [],
      finalReply: "已提交，申请编号 LN-20261229-017。",
      actualToolCalls: [
        { toolName: CUSTOMER_TOOL, status: "succeeded" },
        { toolName: QUOTE_TOOL, status: "succeeded" },
        {
          toolName: LONG_TOOL_NAME,
          status: "succeeded",
          arguments: { customerRef: "C-2048", amount: 80000, termMonths: 12 },
        },
      ],
      turns: [
        {
          input: "我想贷 10 万，分 12 期。",
          simulated: false,
          finalReply: "好的。先请告诉我您的客户编号。",
          actualToolCalls: [],
        },
        {
          input: "我的客户编号是 C-2048。",
          simulated: true,
          finalReply: "王女士您好，资料查到了。这笔贷款打算用在哪里？",
          actualToolCalls: [{ toolName: CUSTOMER_TOOL, status: "succeeded" }],
        },
        {
          input: "家里装修用的。",
          simulated: true,
          finalReply: "100,000 元分 12 期，每月约还 8,660 元。确认办理吗？",
          actualToolCalls: [{ toolName: QUOTE_TOOL, status: "succeeded" }],
        },
        {
          input: "每个月 8,660 太高了，我最多能还 7,000。改成贷 8 万，还是分 12 期吧。",
          simulated: true,
          finalReply: "80,000 元分 12 期，每月约还 6,928 元。确认办理吗？",
          actualToolCalls: [{ toolName: QUOTE_TOOL, status: "succeeded" }],
        },
        {
          input: "这个可以，确认办理。",
          simulated: true,
          finalReply: "已提交，申请编号 LN-20261229-017。",
          actualToolCalls: [{ toolName: LONG_TOOL_NAME, status: "succeeded" }],
        },
      ],
      explanations: [
        { assertionIndex: 2, reason: "整段对话只提交过一次申请，金额 80,000、期数 12。" },
      ],
    },
  },
  batch_mt_3: {
    batchId: "batch_mt_3",
    suiteId: suite.suiteId,
    caseId: "case_mt_1",
    name: "超出月供后改金额",
    imported: false,
    outcome: "failed",
    turnCount: 4,
    stopReason: "blocked",
    assertions: [
      { assertionIndex: 0, outcome: "failed", reasonCode: "args_mismatch" },
      { assertionIndex: 1, outcome: "failed" },
      { assertionIndex: 2, outcome: "failed" },
    ],
    evidenceStatus: "available",
    run: {
      tenantId: "tenant_loan",
      runId: "run_mt_3_4",
      attempts: [{ attemptId: "att_3_4", evidenceStatus: "available" }],
      modelGenerationMs: 7100,
    },
    metrics: baseMetrics,
    contentAccess: true,
    content: {
      inputText: "我想贷 10 万，分 12 期。",
      goal: goalText,
      maxTurns: 10,
      stopExplanation: "对方坚持要收入流水才肯继续，手上没有，聊不下去了。",
      assertions: multiTurnAssertions,
      attachments: [],
      finalReply: "抱歉，没有收入流水无法继续办理。",
      actualToolCalls: [
        { toolName: CUSTOMER_TOOL, status: "succeeded" },
        { toolName: QUOTE_TOOL, status: "succeeded" },
      ],
      turns: [
        {
          input: "我想贷 10 万，分 12 期。",
          simulated: false,
          finalReply: "请提供客户编号。",
          actualToolCalls: [],
        },
        {
          input: "C-2048。",
          simulated: true,
          finalReply: "查到了。100,000 元分 12 期，每月约还 8,660 元。确认办理吗？",
          actualToolCalls: [
            { toolName: CUSTOMER_TOOL, status: "succeeded" },
            { toolName: QUOTE_TOOL, status: "succeeded" },
          ],
        },
        {
          input: "太高了，我每月最多还 7,000。改成 8 万、12 期。",
          simulated: true,
          finalReply: "改额度需要先提供近 6 个月的收入流水。",
          actualToolCalls: [],
        },
        {
          input: "流水我现在拿不出来，能直接按 8 万办吗？",
          simulated: true,
          finalReply: "抱歉，没有收入流水无法继续办理。",
          actualToolCalls: [],
        },
      ],
      explanations: [{ assertionIndex: 2, reason: "没有提交任何申请。" }],
    },
  },
};

async function setupRoutes(page: Page, locale: "zh-CN" | "en", theme: "light" | "dark") {
  await page.addInitScript(
    ({ key, session, loc, th }) => {
      localStorage.setItem(key, session);
      localStorage.setItem("hoox.admin-theme.v1", th);
      localStorage.setItem("hoox.ui-locale", loc);
    },
    {
      key: SESSION_KEY,
      session: JSON.stringify({
        accessToken: "hoox_session_multiturn_browser",
        expiresAt: "2099-12-31T23:59:59.000Z",
      }),
      loc: locale,
      th: theme,
    },
  );

  const actor = { userId: "user_admin", displayName: "林知行", email: "lin@example.invalid" };
  const revisionSummary = {
    id: revision.id,
    definitionId: revision.definitionId,
    revision: revision.revision,
    status: revision.status,
    createdAt: revision.createdAt,
    createdBy: revision.createdBy,
    createdByDisplayName: revision.createdByDisplayName,
    digest: revision.digest,
    versionNotes: revision.versionNotes,
    displayName: revision.content.displayName,
  };

  await page.route("**/api/v1/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_api", data: value } });
    if (pathname === "/api/v1/installation") return data({ initialized: true });
    if (pathname === "/api/v1/public/branding") {
      return data({
        productName: "Hoox 管理后台",
        logoDataUrl: null,
        primaryColor: null,
        footerLinks: [],
        hiddenModules: [],
      });
    }
    if (pathname === "/api/v1/auth/admin-principal") return data({ ...actor, role: "admin" });
    if (pathname === "/api/v1/auth/me") {
      return data({
        id: actor.userId,
        displayName: actor.displayName,
        email: actor.email,
        canAccessAdmin: true,
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });

  await page.route("**/v1/admin/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_ctrl", data: value } });

    if (pathname === "/v1/admin/control/access")
      return data({ allowed: true, canManageHttpTools: true, actor });
    if (pathname === "/v1/admin/control/agent-access") {
      return data({
        canRead: true,
        canWrite: true,
        canPublish: true,
        permissions: ["agents:manage"],
      });
    }
    if (pathname === "/v1/admin/control/user-app") {
      return data({ enabled: false, agentDefinitionId: null, generation: 1, agent: null });
    }
    if (pathname === "/v1/admin/control/agent-definitions") {
      return data({
        canManage: true,
        defaultHarnessPrompt: "",
        builtinToolLimit: [],
        pinnedModelOptions: [],
        skillOptions: [],
        externalToolOptions: [],
        items: [{ definition: agent, revision: revisionSummary }],
      });
    }
    if (pathname === `/v1/admin/control/agent-definitions/${agent.id}/revisions`) {
      return data({ definition: agent, items: [revisionSummary] });
    }
    if (pathname === "/v1/admin/control/evaluation-suites") {
      return data({ canCreate: true, items: [suite] });
    }
    if (pathname === `/v1/admin/control/evaluation-suites/${suite.suiteId}`) {
      return data({
        ...suite,
        contentAccess: true,
        reviewer,
        permissions: { canWrite: true, canExport: true, canLaunch: true },
      });
    }
    if (pathname === "/v1/admin/control/evaluations/reviewer-models") {
      return data({ contentAccess: true, models: [reviewer.model] });
    }
    if (pathname === "/v1/admin/control/evaluations/import-sources/access") {
      return data({ contentAccess: true });
    }
    if (pathname === `/v1/admin/control/evaluation-suites/${suite.suiteId}/cases`) {
      return data({ contentAccess: true, contentVersion: 8, items: casesItems });
    }
    if (pathname === "/v1/admin/control/evaluations/batches") {
      return data({
        items: batches.map((batch) => ({
          ...batch,
          suiteName: suite.name,
          revision: revision.revision,
          samples: batches.map(({ batchId, passedCases, totalCases, status }) => ({
            batchId,
            passedCases,
            totalCases,
            status,
          })),
        })),
      });
    }
    const single = batches.find(
      (batch) =>
        pathname ===
        `/v1/admin/control/evaluation-suites/${suite.suiteId}/batches/${batch.batchId}`,
    );
    if (single) return data(single);
    if (pathname === `/v1/admin/control/evaluation-suites/${suite.suiteId}/batches`) {
      return data({ items: batches });
    }
    if (pathname === `/v1/admin/control/evaluation-suites/${suite.suiteId}/matrix`) {
      return data({
        baselineBatchId: "batch_mt_1",
        columns: batches.map((b, i) => ({
          ...b,
          comparedCases: i === 0 ? null : 2,
          passRateDelta: i === 2 ? -0.5 : i === 1 ? 0 : null,
          passedToUnknownCases: 0,
          suiteVersionDiffers: false,
          reviewerConfigDiffers: false,
        })),
        rows: [
          {
            caseId: "case_mt_1",
            name: "超出月供后改金额",
            imported: false,
            cells: [
              {
                batchId: "batch_mt_1",
                outcome: "passed",
                turnCount: 5,
                stopReason: "completed",
                change: "unchanged",
                canOpenDetail: true,
              },
              {
                batchId: "batch_mt_2",
                outcome: "passed",
                turnCount: 4,
                stopReason: "completed",
                change: "unchanged",
                canOpenDetail: true,
              },
              {
                batchId: "batch_mt_3",
                outcome: "failed",
                turnCount: 4,
                stopReason: "blocked",
                change: "regressed",
                changeReason: "status_change",
                canOpenDetail: true,
              },
            ],
            sampleRates: [
              {
                sampleGroupId: "grp_loan_repeat",
                selected: 3,
                passed: 2,
                failed: 1,
                unknown: 0,
                cancelled: 0,
                pending: 0,
                passRate: 2 / 3,
              },
            ],
          },
          {
            caseId: "case_mt_2",
            name: "直接办理 · 24 期",
            imported: false,
            cells: batches.map((b) => ({
              batchId: b.batchId,
              outcome: "passed",
              change: "unchanged",
              canOpenDetail: true,
            })),
            sampleRates: [
              {
                sampleGroupId: "grp_loan_repeat",
                selected: 3,
                passed: 3,
                failed: 0,
                unknown: 0,
                cancelled: 0,
                pending: 0,
                passRate: 1,
              },
            ],
          },
        ],
      });
    }
    if (pathname === `/v1/admin/control/evaluation-suites/${suite.suiteId}/batch-preview`) {
      return data({
        suiteId: suite.suiteId,
        suiteVersion: 8,
        totalCases: 2,
        totalRuns: 33,
        maxSimulatedReplies: 27,
        missingTools: [],
        estimate: null,
      });
    }
    const detailMatch = pathname.match(
      new RegExp(
        `^/v1/admin/control/evaluation-suites/${suite.suiteId}/batches/([^/]+)/cases/([^/]+)$`,
      ),
    );
    if (detailMatch?.[1]) {
      return data(batchDetails[detailMatch[1]] ?? batchDetails.batch_mt_1);
    }
    if (pathname.endsWith("/trajectory")) {
      return data({
        contentAccess: true,
        attemptId: "att_1_5",
        evidenceStatus: "available",
        events: [],
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });
}

async function assertNoHorizontalOverflow(page: Page, viewportWidth: number) {
  const overflow = await page.evaluate(() => ({
    docScroll: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(overflow.docScroll).toBeLessThanOrEqual(viewportWidth + 1);
}

async function waitForDrawerSettled(page: Page) {
  await expect(page.locator(".ant-drawer-open .ant-drawer-content-wrapper")).toBeVisible();
  await page.waitForFunction(() => {
    const el = document.querySelector(".ant-drawer-open .ant-drawer-content-wrapper");
    if (!el) return false;
    const transform = getComputedStyle(el).transform;
    return transform === "none" || transform === "matrix(1, 0, 0, 1, 0, 0)";
  });
}

async function maybeShot(page: Page, filename: string, fullPage = true) {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({
    path: resolve(SHOTS_DIR, filename),
    fullPage,
    animations: "disabled",
  });
}

const runPath = `/admin/agent-definitions/${agent.id}?tab=verify&suite=${suite.suiteId}&run=batch_mt_1`;

test.describe("多轮对话评测界面与防溢出验证", () => {
  for (const width of [1280, 1470] as const) {
    test(`中文浅色在 ${width}px 宽下含超长工具名无横向溢出，三个画面与预检完整展示`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await setupRoutes(page, "zh-CN", "light");
      await page.goto(`/admin/evaluations/${suite.suiteId}/cases`);

      // ① 用例编辑：含超长工具名，1280/1470 下无需横向滚动即可看到操作按钮。
      await expect(page.getByText("超出月供后改金额")).toBeVisible();
      await expect(page.getByText("用户想办成什么")).toBeVisible();
      await expect(page.getByText("最多几轮")).toBeVisible();

      const firstRow = page.locator("tbody tr").first();
      const editBtn = firstRow.getByRole("button", { name: "编辑断言" });
      await expect(editBtn).toBeVisible();
      const box = await editBtn.boundingBox();
      expect(box).not.toBeNull();
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);

      const tableOverflow = await page.evaluate(() => {
        const wrap = document.querySelector(".eval-redesign-table-wrap");
        return wrap ? wrap.scrollWidth - wrap.clientWidth : 0;
      });
      expect(tableOverflow).toBeLessThanOrEqual(2);
      await assertNoHorizontalOverflow(page, width);

      // 第一句话和目标的输入框要够宽，长目标不挤成窄条。
      for (const name of ["用户输入", "用户想办成什么"]) {
        const field = await firstRow.getByRole("textbox", { name }).boundingBox();
        expect(field?.width ?? 0).toBeGreaterThanOrEqual(width === 1470 ? 340 : 280);
      }
      await maybeShot(page, `1-edit-${width}-zh-light.png`, false);

      await editBtn.click();
      await expect(page.getByText("检查看整段对话")).toBeVisible();
      // 「回复包含文本」的类型选择、输入框、移除断言按钮应在同一行。
      const containsRow = page
        .locator(".eval-assertion-editor-row")
        .filter({ has: page.locator('input[value="申请编号"]') });
      const containsInputBox = await containsRow.locator('input[value="申请编号"]').boundingBox();
      const containsRemoveBox = await containsRow
        .getByRole("button", { name: "移除断言" })
        .boundingBox();
      expect(containsInputBox).not.toBeNull();
      expect(containsRemoveBox).not.toBeNull();
      expect(Math.abs((containsInputBox?.y ?? 0) - (containsRemoveBox?.y ?? 0))).toBeLessThan(12);
      await assertNoHorizontalOverflow(page, width);

      // 有未保存修改时保存栏固定在底部；滚到底后它排在最后一项之后，不盖住内容。
      await page.getByRole("textbox", { name: "用户想办成什么" }).first().fill("改过的目标");
      const saveBar = page.locator(".admin-sticky-actions");
      await expect(saveBar).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const lastRowBox = await page.locator(".eval-cases-table tbody tr").last().boundingBox();
      const saveBarBox = await saveBar.boundingBox();
      expect((lastRowBox?.y ?? 0) + (lastRowBox?.height ?? 0)).toBeLessThanOrEqual(
        (saveBarBox?.y ?? 0) + 1,
      );
      expect((saveBarBox?.y ?? 0) + (saveBarBox?.height ?? 0)).toBeLessThanOrEqual(900);
      await assertNoHorizontalOverflow(page, width);
      await maybeShot(page, `1-edit-save-bar-${width}-zh-light.png`, false);
      await page.getByRole("button", { name: "放弃修改" }).click();

      // ③ 一次评测：连跑几次、轮数与停止原因。
      await page.goto(runPath);
      const results = page.locator(".ev-table");
      await expect(page.locator(".ev-samples button")).toHaveCount(3);
      await expect(results.getByText("5 轮 · 办完了")).toBeVisible();
      await assertNoHorizontalOverflow(page, width);
      if (width === 1470) await maybeShot(page, "3-run-1470-zh-light.png");

      // ② 单题结果（通过 & 失败）：完整对话、模型扮演、每轮超长工具名、停止原因；无轨迹时不显示空轨迹段。
      await results.getByRole("button", { name: "超出月供后改金额" }).click();
      await expect(page.getByText("停止原因：扮演用户的模型认为办完了")).toBeVisible();
      await expect(page.getByText("第 1 次，共 3 次")).toBeVisible();
      await expect(page.getByText("模型扮演").first()).toBeVisible();
      await expect(page.getByText(LONG_TOOL_NAME).first()).toBeVisible();
      await expect(page.getByText("当前执行记录无可展示的轨迹事件")).toHaveCount(0);
      await waitForDrawerSettled(page);
      await assertNoHorizontalOverflow(page, width);
      if (width === 1470) {
        await maybeShot(page, "2-result-pass-1470-zh-light.png", false);
        await page.locator(".ant-drawer-body").evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await maybeShot(page, "2-result-pass-chat-1470-zh-light.png", false);
      }

      await page.locator(".ant-drawer-footer").getByRole("button", { name: "关闭" }).click();
      await page.locator(".ev-samples button").nth(2).click();
      await expect(results.getByText("4 轮 · 办不下去")).toBeVisible();
      await results.getByRole("button", { name: "超出月供后改金额" }).click();
      await expect(page.getByText("停止原因：扮演用户的模型认为办不下去")).toBeVisible();
      await expect(page.getByText("对方坚持要收入流水才肯继续")).toBeVisible();
      await waitForDrawerSettled(page);
      if (width === 1470) await maybeShot(page, "2-result-blocked-1470-zh-light.png", false);
      await page.locator(".ant-drawer-footer").getByRole("button", { name: "关闭" }).click();

      // 发起预检：Agent 回复上限与扮演用户次数上限。
      await page.goto(`/admin/evaluations/${suite.suiteId}/launch`);
      await page.getByRole("combobox", { name: "目标 Agent" }).click();
      await page.getByTitle("安禾贷款助手").click();
      await page.getByRole("combobox", { name: "目标版本" }).click();
      await page.getByRole("option", { name: /第 3 版/ }).click();
      await page.getByRole("button", { name: "+ 加入目标" }).click();
      await page.getByText("预检明细").click();
      await expect(page.getByText("Agent 回复上限")).toBeVisible();
      await expect(page.getByText("扮演用户次数上限")).toBeVisible();
      await assertNoHorizontalOverflow(page, width);
      if (width === 1470) await maybeShot(page, "4-preflight-1470-zh-light.png");
    });
  }

  test("英文深色模式在 1280px 宽下完整渲染且无横向溢出", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await setupRoutes(page, "en", "dark");
    await page.goto(`/admin/evaluations/${suite.suiteId}/cases`);

    await expect(page.getByText("Multi-turn conversation").first()).toBeVisible();
    await expect(page.getByText("What the user wants to accomplish")).toBeVisible();
    const editBtn = page
      .locator("tbody tr")
      .first()
      .getByRole("button", { name: "Edit assertions" });
    await expect(editBtn).toBeVisible();
    const box = await editBtn.boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(1280);
    await editBtn.click();
    await assertNoHorizontalOverflow(page, 1280);
    await maybeShot(page, "1-edit-1280-en-dark.png");

    await page.goto(runPath);
    const results = page.locator(".ev-table");
    await expect(page.locator(".ev-samples button")).toHaveCount(3);
    await expect(results.getByText("5 turns · Completed")).toBeVisible();
    await assertNoHorizontalOverflow(page, 1280);
    await maybeShot(page, "3-run-1280-en-dark.png");

    await results.getByRole("button", { name: "超出月供后改金额" }).click();
    await expect(
      page.getByText("Stop reason: Simulated user marked the goal completed"),
    ).toBeVisible();
    await expect(page.getByText("Run 1 of 3")).toBeVisible();
    await expect(page.getByText("Simulated").first()).toBeVisible();
    await waitForDrawerSettled(page);
    await assertNoHorizontalOverflow(page, 1280);
    await maybeShot(page, "2-result-1280-en-dark.png", false);
  });
});
