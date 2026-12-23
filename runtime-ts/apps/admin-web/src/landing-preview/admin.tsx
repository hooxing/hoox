import "antd/dist/reset.css";
import "../styles.css";
import "./admin.css";
import "@hoox/landing-demo/frame.css";
import { App as AntApp, ConfigProvider, type ConfigProviderProps } from "antd";
import zhCN from "antd/es/locale/zh_CN.js";
import enUS from "antd/es/locale/en_US.js";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { AgentDefinitionsPage } from "../agent-definitions.js";
import { ModelConfigWorkspace } from "../model-config-workspace.js";
import { applyAdminThemeMode, buildAntdThemeConfig } from "../admin-theme.js";
import { buildPinnedModelCatalog } from "../model-config-helpers.js";
import { EvaluationExecutionNotice } from "../agent-evaluations.js";
import { BrandingSettings } from "../branding-settings.js";
import { EvaluationCasesPanel } from "../evaluation-cases-panel.js";
import { EvaluationMatrixPanel } from "../evaluation-matrix-panel.js";
import type { EvaluationRedesignApiContract } from "../evaluation-redesign-api.js";
import { RunScreeningDetailPage } from "../run-screening-pages.js";
import { type AdminTranslate, zh } from "../i18n/copy.js";
import {
  agentApi,
  agentId,
  evaluationApi,
  exampleCases,
  modelApi,
  modelName,
  modelRevisions,
  overview,
  playgroundRunApi,
  providers,
  userAppSettings,
} from "./admin-data.js";
import { installGuards, noWrite, demoText, locale } from "@hoox/landing-demo/frame";
import { DEFAULT_BRANDING, type EvaluationSuiteDetail } from "@hoox/protocol";
import { BrandingProvider } from "@hoox/ui-theme/branding";
import { type ReactNode, useEffect, useState } from "react";
import { brandColor } from "@hoox/landing-demo/story";
import logoDataUrl from "../../../web/src/landing/preview/bike-logo.png?inline";
import { screeningApi, screeningBatchId } from "./screening-data.js";

const adminTheme = buildAntdThemeConfig("light");
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, networkMode: "always" } },
});
applyAdminThemeMode("light");
installGuards();

const modelPreviewCopy: AdminTranslate = (key, ...args) =>
  zh(key, ...args).replaceAll("测试", "验证");

/** 首页要直接看到指令原文和版本列名，打开对应折叠。 */
function useOpenDetails(selector: string) {
  useEffect(() => {
    const open = () => {
      const all = document.querySelectorAll<HTMLDetailsElement>(selector);
      for (const details of all) details.open = true;
      return all.length > 0;
    };
    if (open()) return;
    const observer = new MutationObserver(() => open() && observer.disconnect());
    observer.observe(document.getElementById("root")!, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [selector]);
}
function AgentPane() {
  useOpenDetails(".agent-summary-instructions");
  return (
    <EvaluationExecutionNotice.Provider
      value={demoText("离线展示，可查看用例、筛选历史批次并展开结果。")}
    >
      <AgentDefinitionsPage
        api={agentApi}
        evaluationRedesignApi={evaluationApi}
        destination={{ kind: "detail", id: agentId }}
        loadPlatformDefaults={async () => ({
          modelSummary: modelName,
          memoryEnabled: overview.activeMemory?.configuration.enabled ?? false,
        })}
        loadPinnedModelCatalog={async () => buildPinnedModelCatalog(modelRevisions)}
        userAppSettings={userAppSettings}
        playgroundRunApi={playgroundRunApi}
        playgroundStartRun={noWrite}
        apiExample={{
          baseUrl: "https://admin.rideops.example/api",
          title: demoText("月度复盘"),
        }}
        onOpen={() => {}}
        onBack={() => {}}
      />
    </EvaluationExecutionNotice.Provider>
  );
}
function ModelPane() {
  return (
    <ModelConfigWorkspace
      api={modelApi}
      {...(locale === "zh-CN" ? { translate: modelPreviewCopy } : {})}
      revisions={modelRevisions}
      revisionsLoaded
      overview={overview}
      catalogProviders={providers}
      controlUnavailable={false}
      onDismissQueryError={() => {}}
      onRefresh={async () => ({ overview, modelProviders: modelRevisions })}
      onSaveProvider={noWrite}
      onProbeProvider={noWrite}
      onActivateProvider={noWrite}
    />
  );
}
const redesignApi = {
  ...evaluationApi,
  listCases: async () => ({
    contentAccess: true,
    contentVersion: 2,
    items: exampleCases,
  }),
  getImportSourceAccess: async () => ({ contentAccess: true }),
} as unknown as EvaluationRedesignApiContract;
function EvaluatePane() {
  useOpenDetails(".eval-column-details");
  const [suite, setSuite] = useState<EvaluationSuiteDetail>();
  useEffect(() => {
    void redesignApi.getSuite("").then((detail) =>
      // 放开编辑权限才能展示用例编辑界面，保存仍由 noWrite 拦截。
      setSuite({
        ...detail,
        permissions: { ...detail.permissions, canWrite: true },
      } as EvaluationSuiteDetail),
    );
  }, []);
  if (!suite) return null;
  const shared = {
    api: redesignApi,
    session: "preview",
    sessionToken: undefined,
    suite,
    hadContentAccess: true,
    onAccessRevoked: () => {},
  };
  return (
    <>
      <h3 className="preview-suite-name">{suite.name}</h3>
      <EvaluationCasesPanel {...shared} onSuiteMutated={async () => {}} />
      <EvaluationMatrixPanel
        {...shared}
        agents={agentApi}
        agentNameById={new Map([[agentId, demoText("运营复盘助理")]])}
        onOpenLaunch={() => {}}
      />
    </>
  );
}
function ScreeningPane() {
  return (
    <RunScreeningDetailPage
      tenantId="team_ops"
      batchId={screeningBatchId}
      screeningApi={screeningApi}
      runApi={playgroundRunApi}
      agentApi={agentApi}
      evaluationApi={redesignApi}
      onBack={() => {}}
      onOpenRun={() => {}}
      onOpenAgent={() => {}}
      onOpenSuites={() => {}}
    />
  );
}
const brandingApi = {
  getBranding: async () => ({
    generation: 1,
    configuration: {
      ...DEFAULT_BRANDING,
      productName: demoText("青行运营台"),
      primaryColor: brandColor,
      logoDataUrl,
    },
  }),
  saveBranding: noWrite,
};
function BrandPane() {
  return (
    <BrandingProvider load={false}>
      <BrandingSettings api={brandingApi} />
    </BrandingProvider>
  );
}
const panes: Record<string, () => ReactNode> = {
  model: ModelPane,
  agent: AgentPane,
  evaluate: EvaluatePane,
  screening: ScreeningPane,
  branding: BrandPane,
};
const surface = new URLSearchParams(location.search).get("surface") ?? "agent";
const Pane = panes[surface] ?? AgentPane;
document.documentElement.dataset.previewSurface = surface;
createRoot(document.getElementById("root")!).render(
  <UiLocaleProvider initialLocale={locale}>
    <QueryClientProvider client={queryClient}>
      <ConfigProvider
        theme={adminTheme}
        locale={
          (locale === "en" ? enUS : zhCN) as unknown as NonNullable<ConfigProviderProps["locale"]>
        }
      >
        <AntApp>
          <div className="preview-admin">
            <Pane />
          </div>
        </AntApp>
      </ConfigProvider>
    </QueryClientProvider>
  </UiLocaleProvider>,
);
