import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type TestInfo, test } from "@playwright/test";

// 用户端夜间模式（中性石墨）端到端回归：
// 覆盖跟随系统与首屏无闪白、登录页与账号菜单合一胶囊、全部主要弹窗与时间轴、
// Word/PDF/图片/表格白纸不反色、自定义品牌色暗色提亮与默认/自定义 Logo、日间不变对照。

const SHOTS_DIR = process.env.USER_APP_DARK_SHOTS_DIR;
const NOW = "2026-12-23T06:20:00.000Z";
const ACCOUNT = {
  id: "user_dark_1",
  displayName: "林知行",
  email: "lin.zhixing@office.gov.example",
  canAccessAdmin: true,
};
const TEAM = {
  id: "team_gov_1",
  displayName: "政务督查专班",
  role: "owner" as const,
  joinedAt: NOW,
};
const PENDING_INVITE = {
  id: "invite_gov_1",
  teamId: "team_gov_2",
  teamDisplayName: "综合文稿审核组",
  role: "member" as const,
  inviterDisplayName: "陈明远",
  createdAt: NOW,
  expiresAt: "2026-12-30T06:20:00.000Z",
  status: "pending" as const,
};
const THREAD_LONG = {
  id: "thread_long_1",
  title: "汇总各区“高效办成一件事”年度推进进展与督查整改台账",
  status: "active" as const,
  createdAt: NOW,
  updatedAt: NOW,
};
const THREAD_RUN = {
  id: "thread_run_1",
  title: "起草2026年度政务服务推进工作座谈会通知并导出 Word",
  status: "active" as const,
  hasActiveRun: true,
  createdAt: NOW,
  updatedAt: NOW,
};
const RUN_LONG = {
  id: "run_long_1",
  threadId: THREAD_LONG.id,
  status: "succeeded" as const,
  createdAt: NOW,
  updatedAt: NOW,
};
const RUN_ACTIVE = {
  id: "run_active_1",
  threadId: THREAD_RUN.id,
  status: "running" as const,
  createdAt: new Date(Date.now() - 125_000).toISOString(),
  updatedAt: new Date().toISOString(),
};

const LONG_ZH_REPLY = [
  "已结合各区第四季度上报台账与窗口现场核查截图，整理形成**《2026年度政务服务“高效办成一件事”重点事项推进情况与督查整改报告》**（供市政府常务会议审阅）。",
  "",
  "## 一、总体推进成效",
  "",
  "> 截至2026年12月20日，全市列入年度清单的 **13 项**重点事项已全部上线运行；平均办理时限由改革前的 **9.4 个工作日**压减至 **3.1 个工作日**（压减率 67.0%），全流程网办率达到 **92.4%**。",
  "",
  "## 二、各区办理指标对比与督查整改台账",
  "",
  "| 区县名称 | 重点事项上线 | 平均办理时限 | 全流程网办率 | 逾期未办结 | 督查评定 |",
  "| --- | --- | --- | --- | --- | --- |",
  "| 东城区 | 13 / 13 项 | 2.4 工作日 | 96.1% | 0 件 | 优秀 |",
  "| 西城区 | 13 / 13 项 | 2.6 工作日 | 95.4% | 0 件 | 优秀 |",
  "| 朝阳区 | 13 / 13 项 | 2.9 工作日 | 93.8% | 1 件 | 良好 |",
  "| 丰台区 | 12 / 13 项 | 4.1 工作日 | 87.2% | 3 件 | 限期整改 |",
  "",
  "### 三、台账逾期项自动核查脚本",
  "",
  "会前复核 `q4_district_ledger.csv` 时可执行下方脚本：",
  "",
  "```python",
  "import csv",
  "from pathlib import Path",
  "",
  "def scan_overdue_cases(csv_path: Path, limit_days: float = 5.0) -> list[dict]:",
  '    with csv_path.open(encoding="utf-8-sig") as fh:',
  '        return [r for r in csv.DictReader(fh) if float(r["elapsed_workdays"]) > limit_days]',
  "```",
].join("\n");

const LONG_EN_REPLY = [
  "The consolidated briefing for the **2026 One-Stop Public Service Initiative** has been compiled from all district Q4 filings.",
  "",
  "## 1. Overall Delivery Progress",
  "",
  "> Across all **13** flagship municipal bundles, average turnaround dropped from **9.4 working days** to **3.1 working days** (-67.0%), reaching **92.4%** online completion.",
  "",
  "## 2. District SLA Comparison",
  "",
  "| District | Bundles Live | Avg. Turnaround | Online Rate | Overdue | Status |",
  "| --- | --- | --- | --- | --- | --- |",
  "| Dongcheng | 13 / 13 | 2.4 days | 96.1% | 0 | On track |",
  "| Xicheng | 13 / 13 | 2.6 days | 95.4% | 0 | On track |",
  "| Fengtai | 12 / 13 | 4.1 days | 87.2% | 3 | Action needed |",
  "",
  "### 3. Overdue Audit Snippet",
  "",
  "Run against `q4_district_ledger.csv` before the weekly briefing:",
  "",
  "```python",
  "def find_overdue(rows, limit=5.0):",
  '    return [row for row in rows if float(row["turnaround_days"]) > limit]',
  "```",
].join("\n");

const ARTIFACTS = [
  {
    id: "artifact_docx",
    name: "sample.docx",
    mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    resourceVersionId: "version_docx",
    status: "published" as const,
    sizeBytes: 38_400,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "artifact_csv",
    name: "sample.csv",
    mediaType: "text/csv",
    resourceVersionId: "version_csv",
    status: "published" as const,
    sizeBytes: 1_050,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "artifact_pdf",
    name: "sample.pdf",
    mediaType: "application/pdf",
    resourceVersionId: "version_pdf",
    status: "published" as const,
    sizeBytes: 24_800,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "artifact_png",
    name: "sample.png",
    mediaType: "image/png",
    resourceVersionId: "version_png",
    status: "published" as const,
    sizeBytes: 5_991,
    createdAt: NOW,
    updatedAt: NOW,
  },
];

const CUSTOM_LOGO_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=";

async function saveShot(page: Page, info: TestInfo, filename: string) {
  const out = info.outputPath(filename);
  await page.screenshot({ path: out, animations: "disabled" });
  if (SHOTS_DIR) {
    mkdirSync(SHOTS_DIR, { recursive: true });
    copyFileSync(out, join(SHOTS_DIR, filename));
  }
}

async function setupWorkspaceMocks(
  page: Page,
  options: {
    signedIn?: boolean;
    locale?: "zh-CN" | "en";
    branding?: {
      productName: string;
      logoDataUrl: string | null;
      primaryColor: string | null;
    };
    themePref?: "system" | "light" | "dark";
  } = {},
) {
  const {
    signedIn = true,
    locale = "zh-CN",
    branding = { productName: "Hoox", logoDataUrl: null, primaryColor: null },
    themePref,
  } = options;

  await page.addInitScript(
    ({ shouldSignIn, profile, pref, uiLocale, seedKey }) => {
      if (window.location.protocol !== "http:" && window.location.protocol !== "https:") return;
      if (sessionStorage.getItem("__dark_mode_seed__") === seedKey) return;
      sessionStorage.setItem("__dark_mode_seed__", seedKey);
      if (pref !== undefined) localStorage.setItem("hoox.web-theme.v1", pref);
      else localStorage.removeItem("hoox.web-theme.v1");
      if (uiLocale !== undefined) localStorage.setItem("hoox.ui-locale", uiLocale);
      if (shouldSignIn) {
        localStorage.setItem(
          "hoox.auth-session.v2",
          JSON.stringify({
            accessToken: "fixture-token",
            expiresAt: "2099-12-31T23:59:59.000Z",
            profile,
          }),
        );
      } else {
        localStorage.removeItem("hoox.auth-session.v2");
      }
    },
    {
      shouldSignIn: signedIn,
      profile: ACCOUNT,
      pref: themePref,
      uiLocale: locale,
      seedKey: `${signedIn}:${locale}:${themePref ?? ""}:${branding.productName}`,
    },
  );

  const fixtureBytes = (name: string) =>
    readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

  await page.route("**/__mock_files__/**", async (route) => {
    const url = new URL(route.request().url());
    const name = url.pathname.split("/").pop() ?? "sample.docx";
    const target = ARTIFACTS.find((a) => a.name === name) ?? ARTIFACTS[0]!;
    return route.fulfill({
      status: 200,
      contentType: target.mediaType,
      body: fixtureBytes(target.name),
    });
  });

  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === "/api/v1/installation") {
      return route.fulfill({ status: 200, json: { data: { initialized: true } } });
    }
    if (path === "/api/v1/public/branding") {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            ...branding,
            hiddenModules: [],
            footerLinks: [
              {
                text: locale === "en" ? "Documentation" : "使用手册",
                url: "https://example.invalid/docs",
              },
            ],
          },
        },
      });
    }
    if (path === "/api/v1/public/user-app") {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            enabled: true,
            agent: {
              id: "bound_default",
              displayName: "",
              description: "",
              suggestedQuestions:
                locale === "en"
                  ? [
                      "Draft a formal municipal coordination notice and export a formatted Word file",
                      "Compile Q4 cross-district service turnaround metrics into an executive table",
                    ]
                  : [
                      "按党政机关公文格式起草全市政务服务推进会通知并导出 Word",
                      "汇总各区第四季度“高效办成一件事”办理时限对比表",
                    ],
            },
          },
        },
      });
    }
    if (path === "/api/v1/public/user-app/features") {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            teams: true,
            personalization: true,
            cloudDrive: true,
            scheduledTasks: true,
            skillCenter: true,
          },
        },
      });
    }
    if (path === "/api/v1/auth/config") {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            emailPasswordEnabled: true,
            emailVerificationEnabled: false,
            registrationEnabled: true,
            phoneEnabled: false,
            providers: [{ key: "github", enabled: true }],
          },
        },
      });
    }
    if (path === "/api/v1/auth/exchange") {
      if (!signedIn) {
        return route.fulfill({
          status: 401,
          json: { error: { code: "UNAUTHORIZED", message: "Unauthorized" } },
        });
      }
      return route.fulfill({
        status: 200,
        json: {
          data: {
            accessToken: "fixture-token",
            expiresAt: "2099-12-31T23:59:59.000Z",
            profile: ACCOUNT,
          },
        },
      });
    }
    if (path === "/api/v1/auth/me") {
      if (!signedIn) {
        return route.fulfill({
          status: 401,
          json: { error: { code: "UNAUTHORIZED", message: "Unauthorized" } },
        });
      }
      return route.fulfill({ status: 200, json: { data: ACCOUNT } });
    }
    if (path === "/api/v1/me/team-capabilities") {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            creation: { canCreate: true },
            limits: { maxTeamsPerCreator: 5, maxMembersPerTeam: 20 },
            emailInvitesAvailable: true,
          },
        },
      });
    }
    if (path === "/api/v1/me/teams") {
      return route.fulfill({ status: 200, json: { data: { items: [TEAM] } } });
    }
    if (path === "/api/v1/me/team-invitations") {
      return route.fulfill({
        status: 200,
        json: { data: { items: [PENDING_INVITE], nextCursor: null } },
      });
    }
    if (path === `/api/v1/teams/${TEAM.id}/members`) {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            items: [
              {
                membershipId: "mem_1",
                userId: ACCOUNT.id,
                role: "owner",
                joinedAt: NOW,
                displayName: ACCOUNT.displayName,
                email: ACCOUNT.email,
              },
              {
                membershipId: "mem_2",
                userId: "user_dark_2",
                role: "member",
                joinedAt: NOW,
                displayName: "周文清",
                email: "zhou.wenqing@office.gov.example",
              },
            ],
          },
        },
      });
    }
    if (path === `/api/v1/teams/${TEAM.id}/invitations`) {
      return route.fulfill({ status: 200, json: { data: { items: [], nextCursor: null } } });
    }
    if (path === `/api/v1/teams/${TEAM.id}/personalization`) {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            teamId: TEAM.id,
            content: "团队对外行文统一附带数据核验来源清单。",
            version: 1,
            canEdit: true,
            updatedAt: NOW,
          },
        },
      });
    }
    if (path === "/api/v1/me/personalization") {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            content:
              "1. 起草公文时严格遵循 GB/T 9704-2012 格式规范，落款统一写机关全称。\n2. 汇报类材料优先给出量化对比表，正文力求简明平实。",
            applyToTeamTasks: true,
            version: 1,
            updatedAt: NOW,
          },
        },
      });
    }
    if (path === "/api/v1/me/display-preferences") {
      return route.fulfill({ status: 200, json: { data: { displayDetail: "milestones" } } });
    }
    if (path === "/api/v1/threads") {
      return route.fulfill({
        status: 200,
        json: { data: { items: [THREAD_LONG, THREAD_RUN] } },
      });
    }
    if (path === `/api/v1/threads/${THREAD_LONG.id}`) {
      return route.fulfill({ status: 200, json: { data: THREAD_LONG } });
    }
    if (path === `/api/v1/threads/${THREAD_RUN.id}`) {
      return route.fulfill({ status: 200, json: { data: THREAD_RUN } });
    }
    if (path === `/api/v1/threads/${THREAD_LONG.id}/runs`) {
      return route.fulfill({ status: 200, json: { data: { items: [RUN_LONG] } } });
    }
    if (path === `/api/v1/threads/${THREAD_RUN.id}/runs`) {
      return route.fulfill({ status: 200, json: { data: { items: [RUN_ACTIVE] } } });
    }
    if (path === `/api/v1/threads/${THREAD_LONG.id}/runs/${RUN_LONG.id}`) {
      return route.fulfill({ status: 200, json: { data: RUN_LONG } });
    }
    if (path === `/api/v1/threads/${THREAD_RUN.id}/runs/${RUN_ACTIVE.id}`) {
      return route.fulfill({ status: 200, json: { data: RUN_ACTIVE } });
    }
    if (path.endsWith("/continuity")) {
      return route.fulfill({
        status: 200,
        json: { data: { queueDepth: 0, contextSequence: 2, compactionWindow: 0 } },
      });
    }
    if (path.endsWith("/feedback")) {
      return route.fulfill({ status: 200, json: { data: { feedback: null } } });
    }
    if (path === `/api/v1/threads/${THREAD_LONG.id}/context`) {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            hasMore: false,
            items: [
              {
                role: "user",
                sequence: 1,
                text:
                  locale === "en"
                    ? "Compile the Q4 municipal service efficiency briefing with an executive SLA table and Python audit snippet."
                    : "请结合附件中的各区四季报台账，整理《2026年度政务服务“高效办成一件事”重点事项推进情况与督查整改报告》，包含对比表与逾期核查脚本。",
                createdAt: NOW,
                runId: RUN_LONG.id,
              },
              {
                role: "assistant",
                sequence: 2,
                phase: "final_answer",
                text: locale === "en" ? LONG_EN_REPLY : LONG_ZH_REPLY,
                createdAt: NOW,
                runId: RUN_LONG.id,
              },
            ],
          },
        },
      });
    }
    if (path === `/api/v1/threads/${THREAD_RUN.id}/context`) {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            hasMore: false,
            items: [
              {
                role: "user",
                sequence: 1,
                text: "请帮我起草一份正式会议通知，并导出规范排版的 Word（.docx）文件供我下载。发文单位：市人民政府办公室；时间：2026年12月28日上午9:30。",
                createdAt: NOW,
                runId: RUN_ACTIVE.id,
              },
            ],
          },
        },
      });
    }
    if (path === `/api/v1/threads/${THREAD_LONG.id}/runs/${RUN_LONG.id}/artifacts`) {
      return route.fulfill({ status: 200, json: { data: { items: ARTIFACTS } } });
    }
    if (path === `/api/v1/threads/${THREAD_RUN.id}/runs/${RUN_ACTIVE.id}/artifacts`) {
      return route.fulfill({ status: 200, json: { data: { items: [] } } });
    }
    if (path.includes("/artifacts/") && path.endsWith("/content")) {
      const target = ARTIFACTS.find((a) => path.includes(`/${a.id}/`)) ?? ARTIFACTS[0]!;
      return route.fulfill({
        status: 200,
        contentType: target.mediaType,
        headers: { "x-resource-version-id": target.resourceVersionId },
        body: fixtureBytes(target.name),
      });
    }
    if (path.includes("/artifacts/") && (path.endsWith("/preview") || path.endsWith("/download"))) {
      const target = ARTIFACTS.find((a) => path.includes(`/${a.id}/`)) ?? ARTIFACTS[0]!;
      return route.fulfill({
        status: 200,
        json: { data: { url: `/__mock_files__/${target.name}` } },
      });
    }
    if (path === `/api/v1/threads/${THREAD_LONG.id}/runs/${RUN_LONG.id}/events`) {
      return route.fulfill({
        status: 200,
        json: { data: { attemptId: "att_long", items: [], hasMore: false } },
      });
    }
    const activeEvents = [
      {
        eventId: "ev_1",
        kind: "agent_event",
        sequence: 0,
        occurredAt: RUN_ACTIVE.createdAt,
        type: "thinking.started",
        payload: {},
      },
      {
        eventId: "ev_2",
        kind: "agent_event",
        sequence: 1,
        occurredAt: RUN_ACTIVE.createdAt,
        type: "thinking.delta",
        payload: { delta: "先核对 2026 年 12 月 28 日的星期与落款日期顺序。" },
      },
      {
        eventId: "ev_3",
        kind: "agent_event",
        sequence: 2,
        occurredAt: RUN_ACTIVE.createdAt,
        type: "thinking.completed",
        payload: {},
      },
      {
        eventId: "ev_4",
        kind: "agent_event",
        sequence: 3,
        occurredAt: RUN_ACTIVE.createdAt,
        type: "tool.started",
        payload: {
          callId: "c1",
          name: "exec_command",
          presentation: { action: "command", title: "核对两个日期的先后和星期" },
        },
      },
      {
        eventId: "ev_5",
        kind: "agent_event",
        sequence: 4,
        occurredAt: RUN_ACTIVE.createdAt,
        type: "tool.completed",
        payload: { callId: "c1", name: "exec_command", isError: false },
      },
      {
        eventId: "ev_6",
        kind: "agent_event",
        sequence: 5,
        occurredAt: RUN_ACTIVE.createdAt,
        type: "milestone.recorded",
        payload: { id: "m1", text: "日期核对无误：12月28日是星期一，晚于落款日期" },
      },
      {
        eventId: "ev_7",
        kind: "agent_event",
        sequence: 6,
        occurredAt: RUN_ACTIVE.updatedAt,
        type: "activity.preparing",
        payload: { action: "write" },
      },
      {
        eventId: "ev_8",
        kind: "agent_event",
        sequence: 7,
        occurredAt: RUN_ACTIVE.updatedAt,
        type: "tool.arguments.preview",
        payload: { text: "（一）传达学习国办发〔2025〕24号文件有关要求；" },
      },
    ];
    if (path === `/api/v1/threads/${THREAD_RUN.id}/runs/${RUN_ACTIVE.id}/events`) {
      const after = Number(url.searchParams.get("after") ?? -1);
      return route.fulfill({
        status: 200,
        json: {
          data: {
            attemptId: "att_run",
            items: activeEvents.filter((item) => item.sequence > after),
            hasMore: false,
          },
        },
      });
    }
    if (path.endsWith("/events/stream")) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: `event: run-events\ndata: ${JSON.stringify({ run: RUN_ACTIVE, page: { attemptId: "att_run", items: activeEvents, hasMore: false } })}\n\nevent: end\ndata: {"reason":"renew"}\n\n`,
      });
    }
    if (path === "/api/v1/user-app/threads/search" && method === "POST") {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            hasMore: false,
            items: [
              {
                threadId: THREAD_LONG.id,
                space: { kind: "team", teamId: TEAM.id, displayName: TEAM.displayName },
                title: THREAD_LONG.title,
                titleHighlight: { start: 4, end: 11 },
                updatedAt: NOW,
                hasActiveRun: false,
                message: {
                  excerpt:
                    "…整理《2026年度政务服务“高效办成一件事”重点事项推进情况与督查整改报告》…",
                  highlight: { start: 10, end: 14 },
                  anchor: { runId: RUN_LONG.id, sequence: 1 },
                },
              },
              {
                threadId: THREAD_RUN.id,
                space: { kind: "personal" },
                title: THREAD_RUN.title,
                titleHighlight: { start: 6, end: 10 },
                updatedAt: NOW,
                hasActiveRun: true,
              },
            ],
          },
        },
      });
    }
    if (path === "/api/v1/skills") {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            items: [
              {
                canonicalKey: "gov-doc-format",
                displayName: "公文格式排版与校核",
                description: "按党政机关公文版式标准自动排版红头、字号行距与奇偶页码。",
                publisher: "Hoox 官方",
                recommendedVersion: "v2.4.0",
                compatibility: "DOCX / PDF",
                securityStatus: "verified",
                builtIn: true,
              },
              {
                canonicalKey: "policy-diff",
                displayName: "政策文件条款比对",
                description: "逐条对照上级文件与实施细则差异并生成修订说明表。",
                publisher: "政务文稿中心",
                recommendedVersion: "v1.8.2",
                compatibility: "DOCX / PDF",
                securityStatus: "verified",
              },
            ],
          },
        },
      });
    }
    if (path === "/api/v1/me/skills") {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            items: [
              {
                canonicalKey: "policy-diff",
                displayName: "政策文件条款比对",
                publisher: "政务文稿中心",
                description: "逐条对照上级文件与实施细则差异并生成修订说明表。",
                skillVersion: "1.8.2",
                versionLabel: "v1.8.2",
                invocationName: "policy-diff",
                status: "enabled",
                versionToken: 1,
                installedAt: NOW,
                updatedAt: NOW,
              },
            ],
          },
        },
      });
    }
    if (path === "/api/v1/me/history-files") {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            range: {},
            hasMore: false,
            hasOlder: false,
            items: [
              {
                threadId: THREAD_LONG.id,
                name: THREAD_LONG.title,
                createdAt: NOW,
                lastFileAt: NOW,
                fileCount: 2,
                files: [
                  {
                    threadId: THREAD_LONG.id,
                    taskName: THREAD_LONG.title,
                    resourceId: "res_docx",
                    versionId: "version_docx",
                    name: "sample.docx",
                    entryName: "sample.docx",
                    path: "/deliverables/sample.docx",
                    mediaType: ARTIFACTS[0]!.mediaType,
                    sizeBytes: 38_400,
                    attachedAt: NOW,
                  },
                  {
                    threadId: THREAD_LONG.id,
                    taskName: THREAD_LONG.title,
                    resourceId: "res_csv",
                    versionId: "version_csv",
                    name: "sample.csv",
                    entryName: "sample.csv",
                    path: "/deliverables/sample.csv",
                    mediaType: "text/csv",
                    sizeBytes: 1_050,
                    attachedAt: NOW,
                  },
                ],
              },
            ],
          },
        },
      });
    }
    if (path === "/api/v1/automations") {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            items: [
              {
                id: "sched_1",
                tenantId: "personal",
                ownerUserId: ACCOUNT.id,
                sourceThreadId: THREAD_LONG.id,
                targetThreadId: THREAD_LONG.id,
                name: "各区“高效办成一件事”周报汇总",
                instruction: "汇总本周各区新增办件量、平均时限及逾期未办结项并导出简报。",
                timezone: "Asia/Shanghai",
                status: "active",
                overlapPolicy: "coalesce",
                currentRevision: 1,
                nextRunAt: "2026-12-25T08:30:00.000Z",
                rrule: "FREQ=DAILY;INTERVAL=1",
                createdAt: NOW,
                updatedAt: NOW,
              },
            ],
          },
        },
      });
    }
    if (path === "/api/v1/team-invitations/preview" && method === "POST") {
      return route.fulfill({
        status: 200,
        json: {
          data: {
            teamDisplayName: "综合文稿审核组",
            inviterDisplayName: "陈明远",
            role: "member",
            expiresAt: "2026-12-30T06:20:00.000Z",
            status: "can_accept",
          },
        },
      });
    }
    return route.fulfill({ status: 200, json: { data: {} } });
  });
}

test.describe("用户端夜间模式（中性石墨）", () => {
  test("跟随系统首屏无闪白，登录页仅一个合一胶囊且切换可持久化", async ({ page }, info) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await setupWorkspaceMocks(page, { signedIn: false, locale: "zh-CN" });

    await page.goto("/app");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator(".ui-switch-capsule")).toHaveCount(1);
    const themeToggle = page.locator(".ui-theme-toggle");
    await expect(themeToggle).toHaveAttribute("data-preference", "system");

    const darkBg = await page.evaluate(
      () => getComputedStyle(document.documentElement).backgroundColor,
    );
    expect(darkBg).toBe("rgb(22, 24, 27)");
    await saveShot(page, info, "dark-1440-zh-login.png");

    // 跟随系统时系统偏好切回浅色应即时生效，再切回深色
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // 触发一次登录表单校验错误，验证暗底错误提示样式
    await page.locator(".account-access-submit").click();
    await expect(page.locator(".account-access-error")).toBeVisible();
    await saveShot(page, info, "dark-1440-zh-login-error.png");

    // 循环切换：system -> light -> dark，并验证持久化与刷新恢复
    await themeToggle.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(themeToggle).toHaveAttribute("data-preference", "light");
    await page.mouse.move(10, 10);
    await saveShot(page, info, "light-1440-zh-login.png");

    await themeToggle.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(themeToggle).toHaveAttribute("data-preference", "dark");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator(".ui-theme-toggle")).toHaveAttribute("data-preference", "dark");

    // 390px 中文登录页
    await page.setViewportSize({ width: 390, height: 844 });
    await saveShot(page, info, "dark-390-zh-login.png");

    // 英文 1440 / 390 登录页
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator(".ui-language-trigger").click();
    await page.getByRole("menuitemradio", { name: "English", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Welcome back", exact: true })).toBeVisible();
    await saveShot(page, info, "dark-1440-en-login.png");
    await page.setViewportSize({ width: 390, height: 844 });
    await saveShot(page, info, "dark-390-en-login.png");

    expect(errors).toEqual([]);
  });

  test("默认 Logo 切夜间版，自定义品牌色暗底提亮且自定义 Logo 保持原样", async ({ page }, info) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await setupWorkspaceMocks(page, { signedIn: true, locale: "zh-CN", themePref: "dark" });
    await page.goto("/app");
    await expect(page.locator(".brand-logo")).toHaveAttribute(
      "src",
      "/brand/hoox-horizontal-dark.svg",
    );
    await expect(page.locator(".welcome-logo")).toHaveAttribute(
      "src",
      "/brand/hoox-horizontal-dark.svg",
    );
    await saveShot(page, info, "dark-1440-zh-new-chat.png");

    await page.setViewportSize({ width: 390, height: 844 });
    await saveShot(page, info, "dark-390-zh-new-chat.png");

    // 自定义深色品牌色 + 自定义 Logo
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("about:blank");
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await setupWorkspaceMocks(page, {
      signedIn: true,
      locale: "zh-CN",
      themePref: "dark",
      branding: {
        productName: "青禾政务",
        logoDataUrl: CUSTOM_LOGO_DATA_URL,
        primaryColor: "#0b3d2e",
      },
    });
    await page.goto("/app");
    await expect(page.locator(".brand-logo").first()).toHaveAttribute("src", CUSTOM_LOGO_DATA_URL);
    const brandGreen = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--brand-green").trim(),
    );
    expect(brandGreen).not.toBe("#0b3d2e");
    expect(errors).toEqual([]);
  });

  test("工作台全场景（长回复/表格/代码、时间轴、弹窗、账号菜单、邀请页与白纸预览）", async ({
    page,
  }, info) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await setupWorkspaceMocks(page, { signedIn: true, locale: "zh-CN", themePref: "dark" });

    // 1. 长回复与表格 + 交付文件
    await page.goto(`/app/threads/${THREAD_LONG.id}`);
    await expect(page.locator(".assistant-markdown table")).toBeVisible();
    await saveShot(page, info, "dark-1440-zh-long-chat.png");
    await page.locator(".assistant-markdown table").scrollIntoViewIfNeeded();
    await saveShot(page, info, "dark-1440-zh-long-chat-table.png");

    // 账号菜单：核对团队图标居中 & 合一胶囊高度不偏高
    await page.locator(".account-menu-trigger").click();
    await expect(page.locator(".account-menu-popover")).toBeVisible();
    const menuCheck = await page.evaluate(() => {
      const monogram = document.querySelector(".account-menu .team-monogram");
      const capsule = document.querySelector(".account-menu .ui-switch-capsule");
      return {
        monogramAlign: monogram ? getComputedStyle(monogram).alignItems : null,
        monogramJustify: monogram ? getComputedStyle(monogram).justifyContent : null,
        capsuleHeight: capsule ? capsule.getBoundingClientRect().height : 999,
      };
    });
    expect(menuCheck.monogramAlign).toBe("center");
    expect(menuCheck.monogramJustify).toBe("center");
    expect(menuCheck.capsuleHeight).toBeLessThanOrEqual(38);
    await saveShot(page, info, "dark-1440-zh-account-menu.png");

    // 团队设置弹窗
    await page.locator(".account-menu-team-settings-btn").click();
    await expect(page.getByRole("dialog", { name: "团队设置", exact: true })).toBeVisible();
    await saveShot(page, info, "dark-1440-zh-team-settings.png");
    await page.getByRole("button", { name: "关闭团队设置", exact: true }).click();

    // 在账号菜单切换日间拍一张对照图，再切回夜间
    await page.locator(".account-menu-trigger").click();
    await page.locator(".account-menu .ui-theme-toggle").click(); // dark -> system (still dark)
    await page.locator(".account-menu .ui-theme-toggle").click(); // system -> light
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.locator(".account-menu-close").click();
    await saveShot(page, info, "light-1440-zh-long-chat.png");
    await page.locator(".account-menu-trigger").click();
    await page.locator(".account-menu .ui-theme-toggle").click(); // light -> dark
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.locator(".account-menu-close").click();

    // 2. 搜索历史对话
    await page.getByRole("button", { name: "搜索历史对话", exact: true }).click();
    await page.locator(".thread-search-dialog input").fill("政务服务");
    await expect(page.locator(".thread-search-option mark").first()).toBeVisible();
    await saveShot(page, info, "dark-1440-zh-search.png");
    await page.locator(".thread-search-close").click();

    // 3. 个性化弹窗
    await page.getByRole("button", { name: "个性化", exact: true }).click();
    await expect(page.locator(".personalization-dialog textarea")).toBeVisible();
    await saveShot(page, info, "dark-1440-zh-personalization.png");
    await page.getByRole("button", { name: "关闭个性化", exact: true }).click();

    // 4. 技能中心
    await page.getByRole("button", { name: "技能中心", exact: true }).click();
    await expect(page.locator(".skill-card").first()).toBeVisible();
    await saveShot(page, info, "dark-1440-zh-skills.png");
    await page.getByRole("button", { name: "关闭技能中心", exact: true }).click();

    // 5. 云盘
    await page.getByRole("button", { name: "云盘", exact: true }).click();
    await expect(page.locator(".cloud-task").first()).toBeVisible();
    await saveShot(page, info, "dark-1440-zh-cloud-drive.png");
    await page.getByRole("button", { name: "关闭云盘", exact: true }).click();

    // 6. 定时任务
    await page.getByRole("button", { name: "定时任务", exact: true }).click();
    await expect(page.locator(".automation-card").first()).toBeVisible();
    await saveShot(page, info, "dark-1440-zh-automations.png");
    await page.getByRole("button", { name: "关闭定时任务", exact: true }).click();

    // 7. 文件预览：Word、PDF、图片与 CSV 表格全部白纸黑字不反色
    const artifactRows = page.locator(".inline-artifact-list li");
    await artifactRows
      .nth(0)
      .getByRole("button", { name: "预览 sample.docx", exact: true })
      .click();
    const previewPanel = page.locator(".file-preview-panel");
    await expect(previewPanel).toBeVisible();
    const iframe = previewPanel.locator("iframe");
    await expect(iframe).toBeVisible();
    await expect(
      page.frameLocator(".file-preview-panel iframe").locator("section.docx").first(),
    ).toBeVisible({
      timeout: 15_000,
    });
    const docxStyles = await iframe.evaluate((node: HTMLIFrameElement) => {
      const pageEl = node.contentDocument?.getElementById("page");
      if (!pageEl) return null;
      const cs = node.contentWindow!.getComputedStyle(pageEl);
      return { bg: cs.backgroundColor, color: cs.color, filter: cs.filter };
    });
    expect(docxStyles).toEqual({
      bg: "rgb(255, 255, 255)",
      color: "rgb(28, 29, 28)",
      filter: "none",
    });
    await saveShot(page, info, "dark-1440-zh-file-preview-docx.png");

    // CSV 表格白纸黑字
    await artifactRows.nth(1).getByRole("button", { name: "预览 sample.csv", exact: true }).click();
    await expect(previewPanel.locator(".file-table-scroll table")).toBeVisible({ timeout: 30_000 });
    const tableStyles = await previewPanel.locator(".file-table-scroll table").evaluate((table) => {
      const cs = getComputedStyle(table);
      return { bg: cs.backgroundColor, color: cs.color, filter: cs.filter };
    });
    expect(tableStyles).toEqual({
      bg: "rgb(255, 255, 255)",
      color: "rgb(28, 29, 28)",
      filter: "none",
    });
    await saveShot(page, info, "dark-1440-zh-file-preview-table.png");

    // PDF 白纸黑字
    await artifactRows.nth(2).getByRole("button", { name: "预览 sample.pdf", exact: true }).click();
    await expect(iframe).toBeVisible();
    await expect(
      page.frameLocator(".file-preview-panel iframe").locator(".textLayer").first(),
    ).toBeVisible({
      timeout: 15_000,
    });
    const pdfStyles = await iframe.evaluate((node: HTMLIFrameElement) => {
      const pageEl = node.contentDocument?.getElementById("page");
      if (!pageEl) return null;
      const cs = node.contentWindow!.getComputedStyle(pageEl);
      return { bg: cs.backgroundColor, color: cs.color, filter: cs.filter };
    });
    expect(pdfStyles).toEqual({
      bg: "rgb(255, 255, 255)",
      color: "rgb(28, 29, 28)",
      filter: "none",
    });
    await saveShot(page, info, "dark-1440-zh-file-preview-pdf.png");

    // PNG 图片不反色
    await artifactRows.nth(3).getByRole("button", { name: "预览 sample.png", exact: true }).click();
    await expect(iframe).toBeVisible();
    await expect(
      page.frameLocator(".file-preview-panel iframe").locator("img").first(),
    ).toBeVisible({
      timeout: 15_000,
    });
    const imgFilter = await iframe.evaluate((node: HTMLIFrameElement) => {
      const img = node.contentDocument?.querySelector("img");
      return img ? node.contentWindow!.getComputedStyle(img).filter : null;
    });
    expect(imgFilter).toBe("none");
    await saveShot(page, info, "dark-1440-zh-file-preview-image.png");
    await previewPanel.getByRole("button", { name: "关闭文件预览", exact: true }).click();

    // 8. 运行中（方案 A 素笺时间轴 + 滚动行）
    await page.goto(`/app/threads/${THREAD_RUN.id}`);
    await expect(page.locator(".process-timeline")).toBeVisible();
    await page.locator('.pt-row[data-kind="node"] button').first().click();
    await expect(page.locator(".pt-panel")).toBeVisible();
    await saveShot(page, info, "dark-1440-zh-running.png");

    // 9. 邀请落地页（/join）
    await page.goto("/join#invite=sample_token_1");
    await expect(page.locator(".invite-landing-card")).toBeVisible();
    await expect(
      page.locator(".invite-landing-card").getByText("综合文稿审核组", { exact: true }),
    ).toBeVisible();
    await saveShot(page, info, "dark-1440-zh-invite.png");

    // 10. 390px 手机端关键画面
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/app/threads/${THREAD_LONG.id}`);
    await expect(page.locator(".assistant-markdown table")).toBeVisible();
    await saveShot(page, info, "dark-390-zh-long-chat.png");
    await page.locator(".mobile-nav-toggle").click();
    await page.locator(".account-menu-trigger").click();
    await expect(page.locator(".account-menu-popover")).toBeVisible();
    await saveShot(page, info, "dark-390-zh-account-menu.png");

    // 11. 英文 1440 / 390 长回复对话与账号菜单胶囊边界
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("about:blank");
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await setupWorkspaceMocks(page, { signedIn: true, locale: "en", themePref: "dark" });
    await page.goto(`/app/threads/${THREAD_LONG.id}`);
    await expect(page.getByRole("button", { name: "New conversation", exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: `New conversation in ${TEAM.displayName}`, exact: true }),
    ).toBeVisible();
    await expect(page.locator(".assistant-markdown table")).toBeVisible();
    await saveShot(page, info, "dark-1440-en-long-chat.png");

    // 英文 1440 夜间 & 浅色账号菜单：主题语言胶囊完整落于菜单右缘内，不被裁切
    const assertCapsuleInsideMenu = async () => {
      const bounds = await page.evaluate(() => {
        const popover = document.querySelector(".account-menu-popover");
        const capsule = document.querySelector(".account-menu .ui-switch-capsule");
        if (!popover || !capsule) return null;
        return {
          popoverRight: popover.getBoundingClientRect().right,
          capsuleRight: capsule.getBoundingClientRect().right,
          popoverLeft: popover.getBoundingClientRect().left,
          capsuleLeft: capsule.getBoundingClientRect().left,
        };
      });
      expect(bounds).not.toBeNull();
      expect(bounds!.capsuleRight).toBeLessThanOrEqual(bounds!.popoverRight);
      expect(bounds!.capsuleLeft).toBeGreaterThanOrEqual(bounds!.popoverLeft);
    };

    await page.locator(".account-menu-trigger").click();
    await expect(page.locator(".account-menu-popover")).toBeVisible();
    await assertCapsuleInsideMenu();
    await saveShot(page, info, "dark-1440-en-account-menu.png");

    await page.locator(".account-menu .ui-theme-toggle").click(); // dark -> system (still dark)
    await page.locator(".account-menu .ui-theme-toggle").click(); // system -> light
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.mouse.move(10, 10);
    await assertCapsuleInsideMenu();
    await saveShot(page, info, "light-1440-en-account-menu.png");

    await page.locator(".account-menu .ui-theme-toggle").click(); // light -> dark
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.locator(".account-menu-close").click();

    await page.setViewportSize({ width: 390, height: 844 });
    await saveShot(page, info, "dark-390-en-long-chat.png");
    await page.locator(".mobile-nav-toggle").click();
    await page.locator(".account-menu-trigger").click();
    await expect(page.locator(".account-menu-popover")).toBeVisible();
    await assertCapsuleInsideMenu();
    await saveShot(page, info, "dark-390-en-account-menu.png");

    expect(errors).toEqual([]);
  });
});
