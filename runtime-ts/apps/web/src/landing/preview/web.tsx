import { createRoot } from "react-dom/client";
import { useEffect, useMemo, useState } from "react";
import type { ComponentProps } from "react";
import { DEFAULT_BRANDING } from "@hoox/protocol";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { BrandingProvider } from "@hoox/ui-theme/branding";
import { AuthenticatedWorkspace } from "../../main.js";
import type { Artifact, Run, RunEvent, Thread, ThreadContextMessage } from "../../api.js";
import { blockWrite, installGuards, noWrite, demoText, locale } from "@hoox/landing-demo/frame";
import logoDataUrl from "./bike-logo.png?inline";
import csvText from "./rides.csv?raw";
import localizedCsvText from "./rides-en.csv?raw";
import {
  brandColor,
  csvName,
  date,
  deliver,
  docxName,
  docxType,
  input,
  summary,
} from "@hoox/landing-demo/story";
import "./web.css";
import "@hoox/landing-demo/frame.css";

/** 两个画面：任务回放（run）和换好品牌的用户端（branded）。 */
const isRun = new URLSearchParams(location.search).get("surface") === "run";
document.documentElement.dataset.previewSurface = isRun ? "run" : "branded";
const name = demoText("共享单车运营复盘");
const branding = {
  ...DEFAULT_BRANDING,
  productName: demoText("青行运营台"),
  primaryColor: brandColor,
  logoDataUrl,
};

function bytes(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}
const csv = new TextEncoder().encode(locale === "en" ? localizedCsvText : "\uFEFF" + csvText);
let report: Promise<Uint8Array<ArrayBuffer>> | undefined;
let reportUrl: Promise<string> | undefined;
function reportBytes() {
  report ??= (
    locale === "en"
      ? import("./report-en.docx?url&inline")
      : import("./report-zh-CN.docx?url&inline")
  ).then(({ default: data }) => bytes(data.slice(data.indexOf(",") + 1)));
  return report;
}
function reportDownloadUrl() {
  reportUrl ??= reportBytes().then((data) =>
    URL.createObjectURL(new Blob([data], { type: docxType })),
  );
  return reportUrl;
}
const thread: Thread = {
  id: "bike-review",
  title: name,
  status: "active",
  createdAt: date,
  updatedAt: date,
};
const prior: Thread = { ...thread, id: "meeting-outline", title: demoText("周五复盘会议提纲") };
const profile = {
  id: "operations",
  displayName: demoText("林晓"),
  email: "lin.xiao@example.com",
  canAccessAdmin: false,
};
async function reportArtifact(): Promise<Artifact> {
  return {
    id: "ride-report",
    name: docxName,
    mediaType: docxType,
    sizeBytes: (await reportBytes()).length,
    resourceVersionId: demoText("第 {version} 版").replace("{version}", "1"),
    status: "published",
    createdAt: date,
    updatedAt: date,
  };
}
const attachment = {
  resourceId: "ride-csv",
  versionId: demoText("第 {version} 版").replace("{version}", "1"),
  name: csvName,
  mediaType: "text/csv",
  sizeBytes: csv.length,
};
const priorContext: ThreadContextMessage[] = [
  {
    role: "user",
    text: demoText("周五的共享单车复盘会有哪些议题？"),
    sequence: 1,
    createdAt: date,
  },
  {
    role: "assistant",
    text: demoText(
      "建议先看年度租借量和月度峰值，再讨论注册用户的增长贡献，最后定下旺季运力安排。",
    ),
    sequence: 2,
    createdAt: date,
  },
];
const questions = [
  demoText("准备周五复盘会的共享单车报告"),
  demoText("比较两年的月度租借趋势"),
  demoText("拆分注册用户的增长贡献"),
];

async function downloadReport() {
  const anchor = document.createElement("a");
  anchor.href = await reportDownloadUrl();
  anchor.download = docxName;
  anchor.click();
}

const stageOffsetsMs = [0, 2_600, 5_500, 9_200] as const;
const storyStartMs = Date.parse(date);

function apiForReplay(
  startedAt: number,
): ComponentProps<typeof AuthenticatedWorkspace>["apiClient"] {
  const runStart: number | undefined = Number.isFinite(startedAt) ? startedAt : undefined;
  // 回放以本次开始时刻为起点，静态终态沿用示例故事日期，避免事件时间落后于系统时钟。
  const origin = runStart ?? storyStartMs;
  const at = (offsetMs: number) => new Date(origin + offsetMs).toISOString();
  function phase(): 0 | 1 | 2 | 3 {
    if (runStart === undefined) return 3;
    const elapsed = Date.now() - runStart;
    return elapsed < stageOffsetsMs[1]
      ? 0
      : elapsed < stageOffsetsMs[2]
        ? 1
        : elapsed < stageOffsetsMs[3]
          ? 2
          : 3;
  }
  function run(): Run {
    const current = phase();
    return {
      id: "ride-replay",
      threadId: thread.id,
      status: current < 3 ? "running" : "succeeded",
      createdAt: at(0),
      updatedAt: at(stageOffsetsMs[current]),
    };
  }
  function events(): readonly RunEvent[] {
    const current = phase();
    const steps = [
      demoText("读取上传的月度数据"),
      demoText("比较两年的趋势与用户构成"),
      demoText("生成带图的 Word 报告"),
    ];
    const list: RunEvent[] = [];
    for (let stage = 0; stage <= current; stage++) {
      const occurredAt = at(stageOffsetsMs[stage] ?? stageOffsetsMs[3]);
      const append = (type: string, payload: object) => {
        const sequence = list.length + 1;
        list.push({
          sequence,
          eventId: `bike-step-${sequence}`,
          type,
          payload,
          occurredAt,
          kind: "agent_event",
        });
      };
      append("todo.updated", {
        snapshot: {
          schemaVersion: 1,
          version: stage + 1,
          todos: steps.map((content, index) => ({
            id: `stage_${index}`,
            content,
            status: index < stage ? "completed" : index === stage ? "in_progress" : "pending",
          })),
        },
      });
      if (stage === 0) {
        append("message.delta", {
          delta: demoText("已收到月度数据。我会先核对年度总量，再画出两年的月度趋势图。"),
        });
        append("message.completed", {});
        append("tool.started", {
          name: "read",
          callId: "read-csv",
          presentation: { action: "read", title: csvName },
        });
      } else if (stage === 1) {
        append("tool.completed", { name: "read", callId: "read-csv" });
        append("tool.started", {
          name: "exec_command",
          callId: "analyze",
          presentation: { action: "command", title: demoText("汇总租借次数与同比数据") },
        });
      } else if (stage === 2) {
        append("tool.completed", { name: "exec_command", callId: "analyze" });
        append("tool.started", {
          name: "exec_command",
          callId: "chart",
          presentation: { action: "command", title: demoText("绘制月度趋势图，整理 Word 报告") },
        });
      } else {
        append("tool.completed", { name: "exec_command", callId: "chart" });
        append("tool.started", {
          name: "deliver_file",
          callId: "deliver",
          presentation: { action: "write", title: docxName },
        });
        append("tool.completed", { name: "deliver_file", callId: "deliver" });
        append("finalization.started", { callId: "ride-replay/closing-answer" });
        append("message.delta", { delta: summary + "\n\n" + deliver });
        append("message.completed", {});
        append("final_answer.committed", {
          callId: "ride-replay/closing-answer",
          text: summary + "\n\n" + deliver,
        });
      }
    }
    return list;
  }
  return {
    // 品牌一节打开另一段对话，避免和末节的任务回放重复。
    listThreads: async () => (isRun ? [thread, prior] : [prior, thread]),
    listLatestRuns: async (id) => (id === thread.id ? [run()] : []),
    getRun: async () => run(),
    listArtifacts: async (id) =>
      id === thread.id && phase() === 3 ? [await reportArtifact()] : [],
    listEvents: async (_threadId, _runId, after) => ({
      attemptId: "bike-replay",
      items: events().filter(({ sequence }) => sequence > (after ?? 0)),
      hasMore: false,
    }),
    listThreadContext: async (id) => {
      if (id !== thread.id) return priorContext;
      const messages: ThreadContextMessage[] = [
        {
          role: "user",
          runId: run().id,
          sequence: 1,
          text: input,
          attachments: [attachment],
          createdAt: at(0),
        },
      ];
      if (phase() === 3)
        messages.push({
          role: "assistant",
          phase: "final_answer",
          runId: run().id,
          sequence: 2,
          text: summary + "\n\n" + deliver,
          createdAt: at(stageOffsetsMs[3]),
        });
      return messages;
    },
    getPublicUserApp: async () => ({
      status: "enabled",
      agent: {
        id: "workspace-default",
        displayName: "",
        description: "",
        suggestedQuestions: questions,
      },
    }),
    readArtifactContent: async (source) =>
      source.name === csvName ? csv.buffer : (await reportBytes()).buffer,
    downloadArtifact: reportDownloadUrl,
    previewArtifact: async () => ({ kind: "url", url: await reportDownloadUrl() }),
    archiveThread: noWrite,
    cancelRun: noWrite,
    createThread: noWrite,
    uploadResource: noWrite,
    getThreadInputReceipt: noWrite,
    submitThreadInput: noWrite,
  };
}

function Workbench() {
  const [replay, setReplay] = useState(0);
  const [started, setStarted] = useState(Number.NaN);
  const client = useMemo(() => apiForReplay(started), [started]);
  useEffect(() => {
    const play = () => {
      setStarted(Date.now());
      setReplay((count) => count + 1);
    };
    window.addEventListener("preview-replay", play);
    document.documentElement.dataset.replayReady = "";
    window.dispatchEvent(new Event("preview-ready"));
    return () => window.removeEventListener("preview-replay", play);
  }, []);
  return (
    <BrandingProvider initial={branding} load={false}>
      <div className={isRun ? "preview-run" : "preview-branded"}>
        <AuthenticatedWorkspace
          key={replay}
          apiClient={client}
          accountProfile={profile}
          initialThreadId={isRun ? thread.id : prior.id}
          onSignOut={blockWrite}
        />
        {isRun && (
          <div className="preview-replay">
            <button
              className="quiet-button"
              type="button"
              onClick={() => window.dispatchEvent(new Event("preview-replay"))}
            >
              {demoText("重放处理过程")}
            </button>
          </div>
        )}
      </div>
    </BrandingProvider>
  );
}

installGuards();
document.addEventListener(
  "click",
  (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    if (!button || !button.closest(".inline-artifact-delivery, .file-preview-panel")) return;
    const label = [button.textContent, button.title, button.getAttribute("aria-label")].join(" ");
    if (/下载|download/i.test(label)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      void downloadReport();
    }
  },
  true,
);

createRoot(document.getElementById("root")!).render(
  <UiLocaleProvider initialLocale={locale}>
    <Workbench />
  </UiLocaleProvider>,
);
